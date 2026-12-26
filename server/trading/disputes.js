import { randomUUID } from 'node:crypto';

import { fields, readBody, text } from '../catalog.js';
import { currentFulfillment, expectedSettlementKg } from './fulfillment.js';
import { TradingError, appendOrderEvent, assertTransition, writeTransaction } from './helpers.js';
import { derivedFlags, findOrderForParty, orderView } from './orders.js';

// 任务 07 争议模块（add-dispute-module）：
//   POST /api/orders/:id/dispute           买家一次异议（PENDING_BUYER_CONFIRM → DISPUTED）
//   POST /api/orders/:id/dispute-evidence  买家/卖家补证追加（DISPUTED 状态不变）；
//                                          裁决后买家二次不服仅记录意见（不阻断流程）
//   POST /api/orders/:id/resolve           运营终局裁决（DISPUTED 唯一出口 → PENDING_BUYER_CONFIRM）
//   GET  /api/orders/:id/dispute           争议详情（证据双方互见、裁决理由买卖双方可见）
// 横切（READ_ONLY 403 / 401）由 router 统一完成；本模块只管角色 403、归属 404、
// 状态 409、业务 422。重量一律整数 kg；全程不动账户与流水（货款继续冻结）。
//
// 业务口径（FR-07 / R8.6 / S3）：
//   - 异议仅一次：disputes.order_id UNIQUE；重复异议 409 DISPUTE_ALREADY_OPEN、
//     裁决后再异议 409 DISPUTE_FINAL。
//   - 裁决默认维持合同口径量；ADJUST 复核量必须落在 [min(实装,实收), max(实装,实收)]，
//     越界 422 RESOLUTION_OUT_OF_RANGE；偏离默认必须选理由类别并附凭证引用；
//     裁决必须引用履约记录版本号；裁决后 orders.settlement_source=ADJUDICATED、
//     settlement_kg=复核量，买家确认由结算模块按复核量重算授权（联测）。
//   - 自提不开放重量异议（422 VALIDATION_FAILED）；凭证/铅封异常可异议一次，
//     裁决仅 KEEP，任何 ADJUST 值 422 RESOLUTION_OUT_OF_RANGE（R8.6）。
//   - over_tolerance 为原始磅单差值派生只读（orders.derivedFlags），裁决不消除。

const disputePath = /^\/api\/orders\/([a-zA-Z0-9_-]+)\/dispute$/;
const evidencePath = /^\/api\/orders\/([a-zA-Z0-9_-]+)\/dispute-evidence$/;
const resolvePath = /^\/api\/orders\/([a-zA-Z0-9_-]+)\/resolve$/;

export function owns(path, method) {
  if (method === 'POST')
    return disputePath.test(path) || evidencePath.test(path) || resolvePath.test(path);
  return method === 'GET' && disputePath.test(path);
}

export async function handle(context) {
  const { path, request } = context;
  const dispute = disputePath.exec(path);
  if (dispute) {
    if (request.method === 'POST') return raiseDispute(context, dispute[1]);
    if (request.method === 'GET') return readDispute(context, dispute[1]);
    return null;
  }
  const evidence = evidencePath.exec(path);
  if (evidence && request.method === 'POST') return addEvidence(context, evidence[1]);
  const resolve = resolvePath.exec(path);
  if (resolve && request.method === 'POST') return resolveDispute(context, resolve[1]);
  return null;
}

// ---------- 通用校验与视图 ----------

function requireRole(identity, role, message) {
  if (identity.role !== role) throw new TradingError(403, 'FORBIDDEN', message);
}

// 业务必填文本：缺失/空白 422 VALIDATION_FAILED（区别于底座格式类 400）。
function requiredText(value, label, limit) {
  if (typeof value !== 'string' || !value.trim())
    throw new TradingError(422, 'VALIDATION_FAILED', label + '必填，请补充后重新提交。');
  return text(value, label, limit);
}

function optionalText(value, label, limit) {
  return value == null ? null : text(value, label, limit);
}

function positiveInteger(value, label) {
  if (!Number.isSafeInteger(value) || value <= 0)
    throw new TradingError(422, 'VALIDATION_FAILED', label + '必须为大于 0 的安全整数。');
  return value;
}

function camelRow(row) {
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) => [
      key.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase()),
      value,
    ]),
  );
}

function disputeRow(db, orderId) {
  return db.prepare('SELECT * FROM disputes WHERE order_id = ?').get(orderId) ?? null;
}

// 异议类别（发起时）：重量计量 / 装货凭证真实性 / 铅封异常。
// 自提仅后两类可异议（R8.6）；类别随 DISPUTE 事件 detail 留痕。
const disputeCategories = ['WEIGHT', 'TICKET_AUTHENTICITY', 'SEAL_ABNORMAL'];
// 裁决理由类别（偏离默认必选）：磅单差错 / 封签异常 / 偷液证据。
const reasonCategories = ['TICKET_ERROR', 'SEAL_ABNORMAL', 'THEFT_EVIDENCE'];

function disputeCategoryOf(db, orderId) {
  const event = db
    .prepare("SELECT detail_json FROM order_events WHERE order_id = ? AND action = 'DISPUTE'")
    .get(orderId);
  return event?.detail_json ? (JSON.parse(event.detail_json).category ?? null) : null;
}

// 争议详情视图：争议 + 全部证据（追加序）+ 订单与派生标记，双方互见。
function disputeReply(db, orderId) {
  const row = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
  const dispute = disputeRow(db, orderId);
  const evidence = db
    .prepare('SELECT * FROM dispute_evidence WHERE dispute_id = ? ORDER BY created_at, rowid')
    .all(dispute.id)
    .map(camelRow);
  return {
    order: orderView(row),
    dispute: { ...camelRow(dispute), category: disputeCategoryOf(db, orderId) },
    evidence,
    flags: derivedFlags(db, row),
  };
}

function insertEvidence(db, { disputeId, partyRole, kind, ref = null, note = null }, now) {
  const id = randomUUID();
  db.prepare(
    `INSERT INTO dispute_evidence (id, dispute_id, party_role, kind, ref, note, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, disputeId, partyRole, kind, ref, note, now);
  return id;
}

// ---------- 1.1 买家一次异议 ----------

async function raiseDispute({ db, request, identity, sendJson }, orderId) {
  const data = await readBody(request);
  fields(data, ['category', 'reason', 'evidenceKind', 'evidenceRef', 'evidenceNote']);
  if (!disputeCategories.includes(data.category))
    throw new TradingError(
      422,
      'VALIDATION_FAILED',
      '异议类别须为 WEIGHT / TICKET_AUTHENTICITY / SEAL_ABNORMAL。',
    );
  const category = data.category;
  const reason = requiredText(data.reason, '异议理由', 200);
  const evidenceKind = requiredText(data.evidenceKind, '证据类型', 40);
  const evidenceRef = requiredText(data.evidenceRef, '证据引用', 120);
  const evidenceNote = optionalText(data.evidenceNote, '证据说明', 200);

  const body = writeTransaction(db, () => {
    const order = findOrderForParty(db, orderId, identity);
    requireRole(identity, 'buyer', '仅买家可发起异议。');
    // 异议仅一次：OPEN → 409 DISPUTE_ALREADY_OPEN；RESOLVED → 409 DISPUTE_FINAL。
    const existing = disputeRow(db, orderId);
    if (existing)
      throw new TradingError(
        409,
        existing.status === 'OPEN' ? 'DISPUTE_ALREADY_OPEN' : 'DISPUTE_FINAL',
        existing.status === 'OPEN'
          ? '该订单已有进行中的异议，请等待运营裁决或补充证据。'
          : '该订单争议已终局裁决，不能再发起异议；如有意见可记录留痕。',
      );
    const transition = assertTransition(order, 'dispute', identity.role);
    // 自提不开放重量异议（R8.6）：仅凭证真实性/铅封异常可异议一次。
    if (order.pickup_mode === 'SELF_PICKUP' && category === 'WEIGHT')
      throw new TradingError(
        422,
        'VALIDATION_FAILED',
        '自提订单不开放重量异议，仅可对装货凭证真实性或铅封异常发起异议。',
      );

    const now = new Date().toISOString();
    const disputeId = randomUUID();
    db.prepare(
      `INSERT INTO disputes (id, order_id, raised_by, reason, status, created_at)
       VALUES (?, ?, ?, ?, 'OPEN', ?)`,
    ).run(disputeId, orderId, identity.id, reason, now);
    const evidenceId = insertEvidence(
      db,
      { disputeId, partyRole: 'buyer', kind: evidenceKind, ref: evidenceRef, note: evidenceNote },
      now,
    );
    // 冻结不变、无额外资金流水：只改状态并关联争议。
    db.prepare('UPDATE orders SET status = ?, dispute_id = ?, updated_at = ? WHERE id = ?').run(
      transition.toStatus,
      disputeId,
      now,
      orderId,
    );
    appendOrderEvent(db, {
      orderId,
      actorId: identity.id,
      actorRole: identity.role,
      action: transition.event,
      fromStatus: transition.fromStatus,
      toStatus: transition.toStatus,
      detail: { disputeId, category, evidenceId },
    });
    return disputeReply(db, orderId);
  });
  sendJson(201, body);
  return true;
}

// ---------- 1.2 补证追加 / 2.2 裁决后意见留痕 ----------

async function addEvidence({ db, request, identity, sendJson }, orderId) {
  const data = await readBody(request);
  fields(data, ['kind', 'ref', 'note']);
  const ref = optionalText(data.ref, '凭证引用', 120);
  const note = optionalText(data.note, '证据说明', 200);

  const body = writeTransaction(db, () => {
    const order = findOrderForParty(db, orderId, identity);
    if (!['buyer', 'seller'].includes(identity.role))
      throw new TradingError(403, 'FORBIDDEN', '仅买卖双方可补充争议证据。');
    const dispute = disputeRow(db, orderId);

    // 裁决后二次不服（R7.6）：买家仅可记录意见（note 必填），不改状态、不阻断流程。
    if (dispute?.status === 'RESOLVED' && order.status !== 'DISPUTED') {
      requireRole(identity, 'buyer', '裁决后仅买家可记录二次不服意见。');
      if (note == null)
        throw new TradingError(422, 'VALIDATION_FAILED', '二次不服意见须填写说明内容。');
      const kind = data.kind == null ? 'OPINION' : text(data.kind, '证据类型', 40);
      const now = new Date().toISOString();
      const evidenceId = insertEvidence(
        db,
        { disputeId: dispute.id, partyRole: 'buyer', kind, ref, note },
        now,
      );
      appendOrderEvent(db, {
        orderId,
        actorId: identity.id,
        actorRole: identity.role,
        action: 'ADD_EVIDENCE',
        fromStatus: order.status,
        toStatus: order.status,
        detail: { disputeId: dispute.id, evidenceId, postResolution: true },
      });
      return disputeReply(db, orderId);
    }

    // 争议期间补证：仅追加证据，DISPUTED 状态不变（唯一出口为运营裁决）。
    const transition = assertTransition(order, 'add-evidence', identity.role);
    if (!dispute)
      throw new TradingError(409, 'INVALID_STATE', '该订单没有进行中的争议，无法补充证据。');
    const kind = requiredText(data.kind, '证据类型', 40);
    if (ref == null && note == null)
      throw new TradingError(422, 'VALIDATION_FAILED', '凭证引用与说明至少填写一项。');
    const now = new Date().toISOString();
    const evidenceId = insertEvidence(
      db,
      { disputeId: dispute.id, partyRole: identity.role, kind, ref, note },
      now,
    );
    appendOrderEvent(db, {
      orderId,
      actorId: identity.id,
      actorRole: identity.role,
      action: transition.event,
      fromStatus: transition.fromStatus,
      toStatus: transition.toStatus,
      detail: { disputeId: dispute.id, evidenceId },
    });
    return disputeReply(db, orderId);
  });
  sendJson(200, body);
  return true;
}

// ---------- 2.1 运营终局裁决（DISPUTED 唯一出口） ----------

async function resolveDispute({ db, request, identity, sendJson }, orderId) {
  const data = await readBody(request);
  fields(data, [
    'resolution',
    'resolvedSettlementKg',
    'reasonCategory',
    'evidenceRef',
    'fulfillmentVersion',
    'resolutionNote',
  ]);
  if (!['KEEP', 'ADJUST'].includes(data.resolution))
    throw new TradingError(422, 'VALIDATION_FAILED', '裁决结果须为 KEEP / ADJUST。');
  const resolution = data.resolution;
  const fulfillmentVersion = positiveInteger(data.fulfillmentVersion, '履约记录版本号');
  const resolvedSettlementKg =
    data.resolvedSettlementKg == null
      ? null
      : positiveInteger(data.resolvedSettlementKg, '复核结算量（kg）');
  if (data.reasonCategory != null && !reasonCategories.includes(data.reasonCategory))
    throw new TradingError(
      422,
      'VALIDATION_FAILED',
      '理由类别须为 TICKET_ERROR（磅单差错）/ SEAL_ABNORMAL（封签异常）/ THEFT_EVIDENCE（偷液证据）。',
    );
  const reasonCategory = data.reasonCategory ?? null;
  const evidenceRef = optionalText(data.evidenceRef, '凭证引用', 120);
  const resolutionNote = optionalText(data.resolutionNote, '裁决说明', 200);

  const body = writeTransaction(db, () => {
    const order = findOrderForParty(db, orderId, identity);
    requireRole(identity, 'ops', '仅运营可终局裁决。');
    const transition = assertTransition(order, 'resolve', identity.role);
    const dispute = disputeRow(db, orderId);
    if (!dispute || dispute.status !== 'OPEN')
      throw new TradingError(409, 'INVALID_STATE', '该订单没有待裁决的争议，请刷新后核对。');

    // 裁决必须引用真实存在的履约记录版本号。
    const referenced = db
      .prepare('SELECT 1 FROM fulfillments WHERE order_id = ? AND version = ?')
      .get(orderId, fulfillmentVersion);
    if (!referenced)
      throw new TradingError(
        422,
        'VALIDATION_FAILED',
        '引用的履约记录版本号不存在，请核对后重试。',
      );

    // 默认值 = 合同口径量（首次裁决时 settlement_source 仍为 CONTRACT）。
    const defaultKg = expectedSettlementKg(db, order);
    if (defaultKg == null)
      throw new TradingError(409, 'INVALID_STATE', '缺少磅单净重数据，无法确定合同口径量。');
    const resolvedKg = resolvedSettlementKg ?? defaultKg;

    // 自提裁决仅可 KEEP（R8.6）：任何 ADJUST 值一律 422 RESOLUTION_OUT_OF_RANGE。
    if (order.pickup_mode === 'SELF_PICKUP' && resolution === 'ADJUST')
      throw new TradingError(
        422,
        'RESOLUTION_OUT_OF_RANGE',
        '自提订单裁决仅可 KEEP（维持装货净重），不支持调整结算量。',
      );
    if (resolution === 'KEEP' && resolvedKg !== defaultKg)
      throw new TradingError(
        422,
        'RESOLUTION_OUT_OF_RANGE',
        'KEEP 须维持合同口径量 ' + defaultKg + ' kg，调整请改用 ADJUST。',
      );
    if (resolution === 'ADJUST') {
      // 复核量必须落在 [min(实装,实收), max(实装,实收)]（R7.5）。
      const current = currentFulfillment(db, orderId);
      const loadedKg = current?.loadedKg;
      const unloadedKg = current?.unloadedKg;
      if (loadedKg == null || unloadedKg == null)
        throw new TradingError(409, 'INVALID_STATE', '缺少装卸净重数据，无法校验复核量区间。');
      if (
        resolvedKg < Math.min(loadedKg, unloadedKg) ||
        resolvedKg > Math.max(loadedKg, unloadedKg)
      )
        throw new TradingError(
          422,
          'RESOLUTION_OUT_OF_RANGE',
          '复核结算量须落在 [' +
            Math.min(loadedKg, unloadedKg) +
            ', ' +
            Math.max(loadedKg, unloadedKg) +
            '] kg 区间内。',
        );
    }
    // 偏离默认量必须另选理由类别并附凭证引用（R7.5）。
    if (resolvedKg !== defaultKg && (reasonCategory == null || evidenceRef == null))
      throw new TradingError(
        422,
        'VALIDATION_FAILED',
        '偏离合同口径量必须选择理由类别并附凭证引用。',
      );

    const now = new Date().toISOString();
    db.prepare(
      `UPDATE disputes
          SET status = 'RESOLVED', resolver_id = ?, resolution = ?, reason_category = ?,
              resolved_settlement_kg = ?, fulfillment_version = ?, resolution_note = ?, resolved_at = ?
        WHERE id = ?`,
    ).run(
      identity.id,
      resolution,
      reasonCategory,
      resolvedKg,
      fulfillmentVersion,
      resolutionNote,
      now,
      dispute.id,
    );
    // 裁决不动账户与流水：订单回待买家确认，结算口径切 ADJUDICATED、结算量=复核量。
    db.prepare(
      `UPDATE orders
          SET status = ?, settlement_source = 'ADJUDICATED', dispute_id = ?, settlement_kg = ?,
              updated_at = ?
        WHERE id = ?`,
    ).run(transition.toStatus, dispute.id, resolvedKg, now, orderId);
    appendOrderEvent(db, {
      orderId,
      actorId: identity.id,
      actorRole: identity.role,
      action: transition.event,
      fromStatus: transition.fromStatus,
      toStatus: transition.toStatus,
      detail: {
        disputeId: dispute.id,
        resolution,
        defaultSettlementKg: defaultKg,
        resolvedSettlementKg: resolvedKg,
        reasonCategory,
        evidenceRef,
        fulfillmentVersion,
      },
    });
    return disputeReply(db, orderId);
  });
  sendJson(200, body);
  return true;
}

// ---------- 争议详情（证据双方互见、裁决理由买卖双方可见） ----------

function readDispute({ db, identity, sendJson }, orderId) {
  const row = findOrderForParty(db, orderId, identity);
  const dispute = disputeRow(db, row.id);
  if (!dispute) throw new TradingError(404, 'NOT_FOUND', '该订单尚无争议记录。请刷新后重试。');
  sendJson(200, disputeReply(db, row.id));
  return true;
}
