import { fields, readBody, text } from '../catalog.js';
import {
  TradingError,
  appendOrderEvent,
  assertTransition,
  transitionOrReplay,
  withinLoadCap,
  writeTransaction,
} from './helpers.js';
import { derivedFlags, findOrderForParty, orderView } from './orders.js';

// 任务 04 履约模块（add-fulfillment-module）：
//   POST/PUT /api/orders/:id/vehicle   派车报备/修改（配送=卖家、自提=买家；ACCEPTED 且未开始履约）
//   POST /api/orders/:id/dispatch      开始配送/提货（ACCEPTED 且已报备 → FULFILLING）
//   POST /api/orders/:id/load          卖家装货登记（FULFILLING；U4 上限校验；生成新版本）
//   POST /api/orders/:id/unload        买家卸货与验封登记（配送 FULFILLING 且已装货；生成新版本）
//   POST /api/orders/:id/fulfillment   卖家提交结算量（?resubmit=1 撤回重提，仅一次）
// 横切（READ_ONLY 403 / 401）由 router 统一完成；本模块只管角色 403、归属 404、
// 状态 409、业务 422。重量一律整数 kg；净重与封号比对由服务端计算，前端只读。
// 本模块不动资金：全程只写 fulfillments / order_events / orders 状态与结算量。
//
// 版本化（R4.4）：fulfillments 按 (order_id, version) 追加不覆盖；
// 装货、买家卸货、撤回重提各生成新版本（复制上一版全部字段再覆盖本次字段），
// 旧版本可回查，当前版本 = max(version)。报备/修改与首次提交在当前版本上就地更新，
// 历史通过 order_events（含 fulfillmentVersion 引用）留痕。
//
// 供下游模块（结算/争议/对账）复用的导出助手：
//   currentFulfillment(db, orderId)    当前履约版本（camelCase 字段）+ 派生 sealNoMatch
//                                      （装卸封号服务端比对；缺任一封号为 null）；无记录返回 null
//   fulfillmentVersions(db, orderId)   全部履约版本数组（version 升序、camelCase，旧版本可回查）
//   expectedSettlementKg(db, orderRow) 应提结算量（kg）：settlement_source=CONTRACT 按
//                                      settlement_basis 取当前版本磅单净重（按装=loaded_kg、
//                                      按卸=unloaded_kg）；ADJUDICATED 取争议复核量
//                                      resolved_settlement_kg；数据缺失返回 null

const actionPath = /^\/api\/orders\/([a-zA-Z0-9_-]+)\/(vehicle|dispatch|load|unload|fulfillment)$/;

export function owns(path, method) {
  const match = actionPath.exec(path);
  if (!match) return false;
  return match[2] === 'vehicle' ? method === 'POST' || method === 'PUT' : method === 'POST';
}

export async function handle(context) {
  const match = actionPath.exec(context.path);
  if (!match) return null;
  const orderId = match[1];
  const action = match[2];
  if (action === 'vehicle')
    return context.request.method === 'POST' || context.request.method === 'PUT'
      ? saveVehicle(context, orderId, context.request.method === 'PUT')
      : null;
  if (context.request.method !== 'POST') return null;
  if (action === 'dispatch') return dispatch(context, orderId);
  if (action === 'load') return recordLoad(context, orderId);
  if (action === 'unload') return recordUnload(context, orderId);
  return submitFulfillment(context, orderId);
}

// ---------- 通用校验与读取 ----------

function requireRole(identity, role, message) {
  if (identity.role !== role) throw new TradingError(403, 'FORBIDDEN', message);
}

function nonNegativeKg(value, label) {
  if (!Number.isSafeInteger(value) || value < 0)
    throw new TradingError(422, 'INVALID_INPUT', label + '必须为非负安全整数千克。');
  return value;
}

function positiveKg(value, label) {
  if (!Number.isSafeInteger(value) || value <= 0)
    throw new TradingError(422, 'INVALID_INPUT', label + '必须为正的安全整数千克。');
  return value;
}

// ISO 时刻校验：可解析即规范化为 UTC ISO（与报价/订单模块同式）。
function isoInstant(value, label) {
  if (typeof value !== 'string' || Number.isNaN(Date.parse(value)))
    throw new TradingError(422, 'INVALID_INPUT', label + '须为有效的 ISO 时刻。');
  return new Date(value).toISOString();
}

function optionalText(value, label, limit) {
  return value == null ? null : text(value, label, limit);
}

// 净重磅差：服务端算差，净重须为正（装货=装后−装前；卸货=卸前−卸后）。
function positiveNet(netKg, message) {
  if (netKg <= 0) throw new TradingError(422, 'INVALID_INPUT', message);
  return netKg;
}

function latestVersion(db, orderId) {
  return (
    db
      .prepare('SELECT * FROM fulfillments WHERE order_id = ? ORDER BY version DESC LIMIT 1')
      .get(orderId) ?? null
  );
}

function camelRow(row) {
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) => [
      key.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase()),
      value,
    ]),
  );
}

// 当前履约版本对外视图：camelCase 全字段 + 派生 sealNoMatch（R4.2 服务端比对）。
export function currentFulfillment(db, orderId) {
  const row = latestVersion(db, orderId);
  if (!row) return null;
  return { ...camelRow(row), sealNoMatch: sealNoMatchOf(row) };
}

// 全部履约版本（升序）：旧版本可回查，供争议质证与结算复核。
export function fulfillmentVersions(db, orderId) {
  return db
    .prepare('SELECT * FROM fulfillments WHERE order_id = ? ORDER BY version')
    .all(orderId)
    .map((row) => ({ ...camelRow(row), sealNoMatch: sealNoMatchOf(row) }));
}

function sealNoMatchOf(row) {
  if (row.seal_no == null || row.unload_seal_no == null) return null;
  return row.unload_seal_no === row.seal_no;
}

// 应提结算量：合同口径磅单净重；ADJUDICATED 例外取复核结算量（FR-07，联测口径）。
export function expectedSettlementKg(db, orderRow) {
  if (orderRow.settlement_source === 'ADJUDICATED') {
    const dispute = db
      .prepare(
        "SELECT resolved_settlement_kg FROM disputes WHERE order_id = ? AND status = 'RESOLVED'",
      )
      .get(orderRow.id);
    return dispute?.resolved_settlement_kg ?? null;
  }
  const current = latestVersion(db, orderRow.id);
  if (!current) return null;
  return orderRow.settlement_basis === 'LOADED_WEIGHT' ? current.loaded_kg : current.unloaded_kg;
}

// 版本复制列（order_id/version/created_at 由 insertVersion 统一写入）。
const versionColumns = [
  'vehicle_plate',
  'driver_name',
  'driver_phone',
  'registered_by',
  'registered_at',
  'load_before_kg',
  'load_after_kg',
  'loaded_kg',
  'load_ticket_no',
  'load_ticket_photo_ref',
  'loaded_at',
  'seal_no',
  'seal_photo_ref',
  'unload_before_kg',
  'unload_after_kg',
  'unloaded_kg',
  'unload_ticket_no',
  'unload_ticket_photo_ref',
  'unloaded_at',
  'unload_seal_no',
  'seal_check',
  'seal_check_photo_ref',
  'seal_check_note',
  'unload_recorded_by',
  'submitted_by',
];

// 追加新版本：复制上一版全部字段，再覆盖本次写入字段；返回新版本号。
// 必须在调用方 BEGIN IMMEDIATE 事务内执行。
function insertVersion(db, orderId, base, overrides, now) {
  const { v } = db
    .prepare('SELECT COALESCE(MAX(version), 0) AS v FROM fulfillments WHERE order_id = ?')
    .get(orderId);
  const version = v + 1;
  const values = versionColumns.map((column) =>
    column in overrides ? overrides[column] : (base?.[column] ?? null),
  );
  db.prepare(
    'INSERT INTO fulfillments (order_id, version, ' +
      versionColumns.join(', ') +
      ', created_at) VALUES (?, ?, ' +
      versionColumns.map(() => '?').join(', ') +
      ', ?)',
  ).run(orderId, version, ...values, now);
  return version;
}

// 统一响应：订单视图 + 当前履约版本 + 派生标记（超差/验封异常/超时等只读派生）。
function fulfillmentReply(db, orderId) {
  const row = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
  return {
    order: orderView(row),
    fulfillment: currentFulfillment(db, orderId),
    flags: derivedFlags(db, row),
  };
}

// ---------- 1.1 派车报备/修改与开始履约 ----------

async function saveVehicle({ db, request, identity, sendJson }, orderId, modify) {
  const data = await readBody(request);
  fields(data, ['vehiclePlate', 'driverName', 'driverPhone']);
  const vehiclePlate = text(data.vehiclePlate, '车牌号', 20);
  const driverName = text(data.driverName, '司机姓名', 40);
  const driverPhone = text(data.driverPhone, '司机手机号', 30);
  // 格式校验：车牌归一化（去间隔点/空格、转大写）后验「省份简称+字母+5~6位」，存储保留原样；手机号须 11 位。
  const plateCore = vehiclePlate.replace(/[\s·•.-]/g, '').toUpperCase();
  if (
    !/^[京津沪渝冀豫云辽黑湘皖鲁新苏浙赣鄂桂甘晋蒙陕吉闽贵粤青藏川宁琼使领][A-HJ-NP-Z][A-HJ-NP-Z0-9]{4,5}[A-HJ-NP-Z0-9挂学警港澳]$/.test(
      plateCore,
    )
  )
    throw new TradingError(
      422,
      'VALIDATION_FAILED',
      '车牌号格式应为「省份简称 + 字母 + 5~6 位」，如 苏E12345。',
    );
  if (!/^1[3-9]\d{9}$/.test(driverPhone.replace(/\s/g, '')))
    throw new TradingError(
      422,
      'VALIDATION_FAILED',
      '司机手机号应为 11 位有效手机号，如 13812345678。',
    );

  const { status, body } = writeTransaction(db, () => {
    const order = findOrderForParty(db, orderId, identity);
    // 配送=卖家、自提=买家（R8.3）；角色错误 403，先于状态校验。
    const party = order.pickup_mode === 'SELF_PICKUP' ? 'buyer' : 'seller';
    if (identity.role !== party)
      throw new TradingError(
        403,
        'FORBIDDEN',
        party === 'buyer' ? '自提单由买家报备车辆。' : '配送单由卖家报备车辆。',
      );
    // 仅 ACCEPTED（开始配送前）可报备/修改；开始履约后 409 INVALID_STATE。
    const transition = assertTransition(
      order,
      modify ? 'modify-vehicle' : 'register-vehicle',
      identity.role,
    );
    const current = latestVersion(db, orderId);
    const registered = current?.vehicle_plate != null;
    if (modify && !registered)
      throw new TradingError(409, 'NOT_REGISTERED', '尚未报备车辆，请先报备后再修改。');
    if (!modify && registered)
      throw new TradingError(409, 'ALREADY_REGISTERED', '已报备车辆，如需变更请使用修改（PUT）。');

    const now = new Date().toISOString();
    let version;
    if (current) {
      // 报备修改不追加版本：对单取最新，历史写 VEHICLE_CHANGED 事件留痕。
      db.prepare(
        'UPDATE fulfillments SET vehicle_plate = ?, driver_name = ?, driver_phone = ?, registered_by = ?, registered_at = ? WHERE order_id = ? AND version = ?',
      ).run(vehiclePlate, driverName, driverPhone, identity.id, now, orderId, current.version);
      version = current.version;
    } else {
      version = insertVersion(
        db,
        orderId,
        null,
        {
          vehicle_plate: vehiclePlate,
          driver_name: driverName,
          driver_phone: driverPhone,
          registered_by: identity.id,
          registered_at: now,
        },
        now,
      );
    }
    appendOrderEvent(db, {
      orderId,
      actorId: identity.id,
      actorRole: identity.role,
      action: transition.event,
      fromStatus: transition.fromStatus,
      toStatus: transition.toStatus,
      detail: {
        fulfillmentVersion: version,
        vehiclePlate,
        driverName,
        driverPhone,
        ...(modify
          ? {
              previous: {
                vehiclePlate: current.vehicle_plate,
                driverName: current.driver_name,
                driverPhone: current.driver_phone,
              },
            }
          : {}),
      },
    });
    return { status: modify ? 200 : 201, body: fulfillmentReply(db, orderId) };
  });
  sendJson(status, body);
  return true;
}

function dispatch({ db, identity, sendJson }, orderId) {
  const body = writeTransaction(db, () => {
    const order = findOrderForParty(db, orderId, identity);
    requireRole(identity, 'seller', '仅卖家可开始配送/提货。');
    // 已开始履约的重放返回 200 当前订单，不重复写事件。
    const transition = transitionOrReplay(order, 'dispatch', identity.role);
    if (transition.replay) return fulfillmentReply(db, orderId);
    const current = latestVersion(db, orderId);
    if (current?.vehicle_plate == null)
      throw new TradingError(409, 'NOT_REGISTERED', '尚未报备车辆，不能开始配送/提货。');
    const now = new Date().toISOString();
    db.prepare('UPDATE orders SET status = ?, updated_at = ? WHERE id = ?').run(
      transition.toStatus,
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
      detail: { fulfillmentVersion: current.version },
    });
    return fulfillmentReply(db, orderId);
  });
  sendJson(200, body);
  return true;
}

// ---------- 2.1 装货登记（卖家） ----------

async function recordLoad({ db, request, identity, sendJson }, orderId) {
  const data = await readBody(request);
  fields(data, [
    'loadBeforeKg',
    'loadAfterKg',
    'loadTicketNo',
    'loadTicketPhotoRef',
    'loadedAt',
    'sealNo',
    'sealPhotoRef',
  ]);
  const loadBeforeKg = nonNegativeKg(data.loadBeforeKg, '装前车重');
  const loadAfterKg = nonNegativeKg(data.loadAfterKg, '装后车重');
  const loadTicketNo = text(data.loadTicketNo, '装货磅单号', 60);
  const loadTicketPhotoRef = text(data.loadTicketPhotoRef, '装货磅单照片引用', 200);
  const loadedAt = isoInstant(data.loadedAt, '装货时间');
  const sealNo = text(data.sealNo, '铅封号', 60);
  const sealPhotoRef = text(data.sealPhotoRef, '封签照片引用', 200);
  const loadedKg = positiveNet(
    loadAfterKg - loadBeforeKg,
    '装后车重须大于装前车重，实装量由服务端算差。',
  );

  const body = writeTransaction(db, () => {
    const order = findOrderForParty(db, orderId, identity);
    requireRole(identity, 'seller', '仅卖家可登记装货。');
    const transition = assertTransition(order, 'load', identity.role);
    const current = latestVersion(db, orderId);
    if (current?.vehicle_plate == null)
      throw new TradingError(409, 'NOT_REGISTERED', '尚未报备车辆，不能登记装货。');
    if (current.loaded_kg != null)
      throw new TradingError(409, 'LOAD_ALREADY_RECORDED', '装货已登记，不能重复登记。');
    // U4 装货上限：实装 × 10000 ≤ 采购量 × (10000 + tolerance_bp)，恰好等于上限放行。
    if (!withinLoadCap(loadedKg, order.quantity_kg, order.tolerance_bp))
      throw new TradingError(
        422,
        'LOAD_EXCEEDS_CAP',
        '实装 ' +
          loadedKg +
          ' kg 超过装货上限（采购 ' +
          order.quantity_kg +
          ' kg、允差 ' +
          order.tolerance_bp +
          ' bp），请核对磅单。',
      );
    const now = new Date().toISOString();
    // 装货生成新版本：复制报备字段，写入装货磅单与铅封凭证。
    const version = insertVersion(
      db,
      orderId,
      current,
      {
        load_before_kg: loadBeforeKg,
        load_after_kg: loadAfterKg,
        loaded_kg: loadedKg,
        load_ticket_no: loadTicketNo,
        load_ticket_photo_ref: loadTicketPhotoRef,
        loaded_at: loadedAt,
        seal_no: sealNo,
        seal_photo_ref: sealPhotoRef,
      },
      now,
    );
    appendOrderEvent(db, {
      orderId,
      actorId: identity.id,
      actorRole: identity.role,
      action: transition.event,
      fromStatus: transition.fromStatus,
      toStatus: transition.toStatus,
      detail: { fulfillmentVersion: version, loadedKg, loadTicketNo, sealNo, loadedAt },
    });
    return fulfillmentReply(db, orderId);
  });
  sendJson(200, body);
  return true;
}

// ---------- 2.2 卸货与验封登记（买家，配送模式） ----------

async function recordUnload({ db, request, identity, sendJson }, orderId) {
  const data = await readBody(request);
  fields(data, [
    'unloadBeforeKg',
    'unloadAfterKg',
    'unloadTicketNo',
    'unloadTicketPhotoRef',
    'unloadedAt',
    'unloadSealNo',
    'sealCheck',
    'sealCheckPhotoRef',
    'sealCheckNote',
  ]);
  const unloadBeforeKg = nonNegativeKg(data.unloadBeforeKg, '卸前车重');
  const unloadAfterKg = nonNegativeKg(data.unloadAfterKg, '卸后车重');
  const unloadTicketNo = text(data.unloadTicketNo, '卸货磅单号', 60);
  const unloadTicketPhotoRef = text(data.unloadTicketPhotoRef, '卸货磅单照片引用', 200);
  const unloadedAt = isoInstant(data.unloadedAt, '卸货时间');
  const unloadSealNo = text(data.unloadSealNo, '卸货现场封号', 60);
  if (!['OK', 'ABNORMAL'].includes(data.sealCheck))
    throw new TradingError(422, 'INVALID_INPUT', '验封结果须为 OK / ABNORMAL。');
  const sealCheck = data.sealCheck;
  // 验封异常必须留证（照片 + 异常说明）；完好时可选。
  const sealCheckPhotoRef =
    sealCheck === 'ABNORMAL'
      ? text(data.sealCheckPhotoRef, '验封异常照片引用', 200)
      : optionalText(data.sealCheckPhotoRef, '验封照片引用', 200);
  const sealCheckNote =
    sealCheck === 'ABNORMAL'
      ? text(data.sealCheckNote, '验封异常说明', 500)
      : optionalText(data.sealCheckNote, '验封说明', 500);
  // 卸货净重 = 卸前车重 − 卸后车重（重车到站、空车离站）。
  const unloadedKg = positiveNet(
    unloadBeforeKg - unloadAfterKg,
    '卸前车重须大于卸后车重，实收量由服务端算差。',
  );

  const body = writeTransaction(db, () => {
    const order = findOrderForParty(db, orderId, identity);
    requireRole(identity, 'buyer', '仅买家可登记卸货与验封。');
    // 配送限定 + FULFILLING：自提单无卸货字段（deliveryOnly → 409）。
    const transition = assertTransition(order, 'unload', identity.role);
    const current = latestVersion(db, orderId);
    if (current?.loaded_kg == null)
      throw new TradingError(409, 'LOAD_NOT_RECORDED', '卖家尚未登记装货，暂不能登记卸货。');
    if (current.unloaded_kg != null)
      throw new TradingError(409, 'UNLOAD_ALREADY_RECORDED', '卸货已登记，不能重复登记。');
    const now = new Date().toISOString();
    // 买家卸货生成新版本：复制装货凭证，写入卸货磅单与验封证据。
    const version = insertVersion(
      db,
      orderId,
      current,
      {
        unload_before_kg: unloadBeforeKg,
        unload_after_kg: unloadAfterKg,
        unloaded_kg: unloadedKg,
        unload_ticket_no: unloadTicketNo,
        unload_ticket_photo_ref: unloadTicketPhotoRef,
        unloaded_at: unloadedAt,
        unload_seal_no: unloadSealNo,
        seal_check: sealCheck,
        seal_check_photo_ref: sealCheckPhotoRef,
        seal_check_note: sealCheckNote,
        unload_recorded_by: identity.id,
      },
      now,
    );
    // 封号比对服务端计算；ABNORMAL 留证不阻断流程（R4.3）。
    const sealNoMatch = unloadSealNo === current.seal_no;
    appendOrderEvent(db, {
      orderId,
      actorId: identity.id,
      actorRole: identity.role,
      action: transition.event,
      fromStatus: transition.fromStatus,
      toStatus: transition.toStatus,
      detail: { fulfillmentVersion: version, unloadedKg, sealCheck, sealNoMatch, unloadedAt },
    });
    return fulfillmentReply(db, orderId);
  });
  sendJson(200, body);
  return true;
}

// ---------- 3.1/3.2 提交结算量与撤回重提（卖家） ----------

async function submitFulfillment({ db, request, identity, query, sendJson }, orderId) {
  const resubmit = query.get('resubmit') === '1';
  const data = await readBody(request);
  fields(data, ['settlementKg']);
  const settlementKg = positiveKg(data.settlementKg, '结算量（kg）');

  const body = writeTransaction(db, () => {
    const order = findOrderForParty(db, orderId, identity);
    requireRole(identity, 'seller', '仅卖家可提交结算量。');
    const transition = resubmit
      ? assertTransition(order, 'resubmit', identity.role)
      : transitionOrReplay(order, 'submit-fulfillment', identity.role);
    // 重复提交重放：已待买家确认时返回 200 当前结果，不重复生效。
    if (transition.replay) return fulfillmentReply(db, orderId);

    const current = latestVersion(db, orderId);
    if (current?.loaded_kg == null)
      throw new TradingError(409, 'LOAD_NOT_RECORDED', '尚未登记装货，不能提交结算量。');
    // D4：配送模式提交前必须已有买家卸货登记；自提仅装货凭证（R8.4）。
    if (order.pickup_mode === 'DELIVERY' && current.unloaded_kg == null)
      throw new TradingError(
        409,
        'UNLOAD_NOT_RECORDED',
        '配送模式须先由买家登记卸货与验封，再提交结算量。',
      );
    // R4.4 撤回重提仅一次：以 FULFILLMENT_RESUBMIT 事件为准。
    if (resubmit) {
      const used = db
        .prepare(
          "SELECT 1 FROM order_events WHERE order_id = ? AND action = 'FULFILLMENT_RESUBMIT'",
        )
        .get(orderId);
      if (used)
        throw new TradingError(409, 'RESUBMIT_USED', '撤回重提仅限一次，如需再调整请走异议流程。');
    }
    // R4.1 口径校验：结算量 = 合同口径磅单净重；ADJUDICATED 例外取复核量（FR-07）。
    const expectedKg = expectedSettlementKg(db, order);
    if (order.settlement_source === 'ADJUDICATED' && expectedKg == null)
      throw new TradingError(409, 'RESOLUTION_NOT_FOUND', '未找到复核结算量，请联系运营完成裁决。');
    if (settlementKg !== expectedKg)
      throw new TradingError(
        422,
        'SETTLEMENT_BASIS_MISMATCH',
        '结算量须等于' +
          (order.settlement_source === 'ADJUDICATED'
            ? '复核结算量 '
            : (order.settlement_basis === 'LOADED_WEIGHT' ? '装货' : '卸货') + '磅单净重 ') +
          expectedKg +
          ' kg，请核对后重新提交。',
      );

    const now = new Date().toISOString();
    let version;
    if (resubmit) {
      // 撤回重提生成新版本，旧版本（含旧结算量事件）留痕可回查。
      version = insertVersion(db, orderId, current, { submitted_by: identity.id }, now);
    } else {
      version = current.version;
      db.prepare('UPDATE fulfillments SET submitted_by = ? WHERE order_id = ? AND version = ?').run(
        identity.id,
        orderId,
        version,
      );
    }
    // 验封异常/超差不阻断：仍到 PENDING_BUYER_CONFIRM，标记由 derivedFlags 只读派生。
    db.prepare('UPDATE orders SET status = ?, settlement_kg = ?, updated_at = ? WHERE id = ?').run(
      transition.toStatus,
      settlementKg,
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
      detail: {
        fulfillmentVersion: version,
        settlementKg,
        settlementBasis: order.settlement_basis,
        settlementSource: order.settlement_source,
        ...(resubmit
          ? { previousVersion: current.version, previousSettlementKg: order.settlement_kg }
          : {}),
      },
    });
    return fulfillmentReply(db, orderId);
  });
  sendJson(200, body);
  return true;
}
