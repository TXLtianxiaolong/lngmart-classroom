import { randomUUID } from 'node:crypto';

import { truckCapacityKg } from '../bootstrap.js';
import { fields, readBody, text } from '../catalog.js';
import { accountQuery, appendLedger } from './funds.js';
import { deductSupply, restoreSupply } from './quotes.js';
import {
  TradingError,
  appendOrderEvent,
  assertTransition,
  idempotentReply,
  moneyFen,
  overTolerance,
  transitionOrReplay,
  writeTransaction,
} from './helpers.js';

// 任务 03 订单模块（add-order-module）：
//   POST /api/orders               买家下单（单事务：校验→快照→冻结→扣供→FREEZE+事件）
//   POST /api/orders/:id/cancel    买家待接单撤单（RELEASE + 回补可供量）
//   POST /api/orders/:id/accept    卖家接单（接单即承诺要求到站时间）
//   POST /api/orders/:id/reject    卖家拒单（复用撤单逆事务）
//   GET  /api/orders               本主体订单列表（运营可见全部）
//   GET  /api/orders/:id           详情（事件、履约版本、流水、结算与派生标记）
// 横切（READ_ONLY 403 / 401）由 router 统一完成；本模块只管角色 403、归属 404、
// 状态 409、业务 422。金额一律整数分、重量一律整数 kg。
//
// 供下游模块（履约/结算/争议/对账）复用的导出助手：
//   orderStatuses                      九态枚举（列表筛选与状态校验共用）
//   orderView(row)                     订单行 → 对外视图（字段单位在名称中明确）
//   findOrderForParty(db, id, identity) 按身份取订单行：买卖家仅限本主体、运营全量，
//                                      缺失/越权统一 404
//   derivedFlags(db, row)              派生只读标记：over_tolerance / seal_abnormal /
//                                      arrival_overdue / 待补款（不落冗余列）
//   orderDetail(db, row)               详情聚合（订单+双方与站点+报价时效+事件+履约
//                                      版本+订单流水+结算信息+派生标记）

export const orderStatuses = [
  'PENDING_ACCEPT',
  'ACCEPTED',
  'FULFILLING',
  'PENDING_BUYER_CONFIRM',
  'PENDING_SELLER_CONFIRM',
  'DISPUTED',
  'COMPLETED',
  'REJECTED',
  'CANCELLED',
];

const orderPath = /^\/api\/orders\/([a-zA-Z0-9_-]+)$/;
const actionPath = /^\/api\/orders\/([a-zA-Z0-9_-]+)\/(cancel|accept|reject)$/;

export function owns(path, method) {
  if (path === '/api/orders') return method === 'GET' || method === 'POST';
  if (method === 'GET') return orderPath.test(path);
  return method === 'POST' && actionPath.test(path);
}

export async function handle(context) {
  const { request, path } = context;
  try {
    if (path === '/api/orders' && request.method === 'POST') return await createOrder(context);
    if (path === '/api/orders' && request.method === 'GET') return listOrders(context);
    const action = actionPath.exec(path);
    if (action && request.method === 'POST') return orderAction(context, action[1], action[2]);
    const detail = orderPath.exec(path);
    if (detail && request.method === 'GET') return readOrder(context, detail[1]);
    return null;
  } catch (error) {
    // 带补充数据的业务错误（如余额不足附可用/缺口/补款指引）：
    // 保持 { error: { code, message } } 基本格式，附加字段便于页面直接展示。
    if (error instanceof TradingError && error.details) {
      context.sendJson(error.status, {
        error: { code: error.code, message: error.message, ...error.details },
      });
      return true;
    }
    throw error;
  }
}

function requireRole(identity, role, message) {
  if (identity.role !== role) throw new TradingError(403, 'FORBIDDEN', message);
}

function positiveInteger(value, label) {
  if (!Number.isSafeInteger(value) || value <= 0)
    throw new TradingError(422, 'VALIDATION_FAILED', label + '必须为大于 0 的安全整数。');
  return value;
}

// 要求到站时间：可解析 ISO 且晚于当前；规范化为 UTC ISO 保证幂等载荷比较口径一致。
function futureInstant(value) {
  if (typeof value !== 'string' || Number.isNaN(Date.parse(value)))
    throw new TradingError(422, 'VALIDATION_FAILED', '要求到站时间须为有效的 ISO 时刻。');
  const iso = new Date(value).toISOString();
  if (Date.parse(iso) <= Date.now())
    throw new TradingError(422, 'VALIDATION_FAILED', '要求到站时间必须晚于当前时间。');
  return iso;
}

// 金额分 → 元文案（整数运算，避免浮点误差），用于缺口提示。
function yuanText(amountFen) {
  const yuan = Math.trunc(amountFen / 100);
  const cents = amountFen % 100;
  return cents === 0 ? String(yuan) : yuan + '.' + String(cents).padStart(2, '0');
}

// 合同当前状态与 bootstrap currentContracts 同式派生（禁止直读 status 列）。
// 下单校验须在 BEGIN IMMEDIATE 事务内完成，readBootstrap 内部的 BEGIN 无法嵌套，
// 故此处内联完全相同的派生 SQL（到期日按北京时间包含当天）。
function derivedContract(db, buyerId) {
  const beijingDay = new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
  return db
    .prepare(
      `
      SELECT id, seller_id, settlement_basis, tolerance_bp,
             CASE
               WHEN status <> 'ACTIVE' THEN status
               WHEN expires_at IS NULL OR date(expires_at, '+0 days') IS NOT expires_at THEN 'INVALID'
               WHEN expires_at < ? THEN 'EXPIRED'
               ELSE 'ACTIVE'
             END AS current_status
        FROM contracts WHERE buyer_id = ?
    `,
    )
    .get(beijingDay, buyerId);
}

// 数据库行 → 对外订单视图（价格三字段/口径/允差/单车载量均为下单快照，R3.6）。
export function orderView(row) {
  return {
    id: row.id,
    orderNo: row.order_no,
    buyerId: row.buyer_id,
    sellerId: row.seller_id,
    quoteId: row.quote_id,
    contractId: row.contract_id,
    requestId: row.request_id,
    sourceSiteId: row.source_site_id,
    deliveryAddressId: row.delivery_address_id,
    pickupMode: row.pickup_mode,
    quantityKg: row.quantity_kg,
    requiredArrivalAt: row.required_arrival_at,
    exWorksFenPerTon: row.ex_works_fen_per_ton,
    freightFenPerTon: row.freight_fen_per_ton,
    unitPriceFenPerTon: row.unit_price_fen_per_ton,
    truckCapacityKg: row.truck_capacity_kg,
    estimatedFen: row.estimated_fen,
    frozenFen: row.frozen_fen,
    settlementBasis: row.settlement_basis,
    toleranceBp: row.tolerance_bp,
    settlementSource: row.settlement_source,
    disputeId: row.dispute_id ?? null,
    settlementKg: row.settlement_kg ?? null,
    settledFen: row.settled_fen ?? null,
    waivedFen: row.waived_fen,
    topUpAuthorizedFen: row.top_up_authorized_fen ?? null,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// 首次创建时刻的订单快照：幂等重放返回首次结果，不随后续状态/结算漂移。
function createdOrderView(row) {
  return {
    ...orderView(row),
    status: 'PENDING_ACCEPT',
    settlementSource: 'CONTRACT',
    disputeId: null,
    settlementKg: null,
    settledFen: null,
    waivedFen: 0,
    topUpAuthorizedFen: null,
    updatedAt: row.created_at,
  };
}

// 幂等载荷 = 下单关键业务字段（requestId 本身是键，不参与比较）。
function orderPayload(row) {
  return {
    quoteId: row.quote_id,
    deliveryAddressId: row.delivery_address_id,
    quantityKg: row.quantity_kg,
    requiredArrivalAt: row.required_arrival_at,
    pickupMode: row.pickup_mode,
  };
}

// 订单号 LNG-yyyymmdd-序号（北京时间日；BEGIN IMMEDIATE 内计数递增，UNIQUE 兜底）。
function nextOrderNo(db, nowIso) {
  const day = new Date(Date.parse(nowIso) + 8 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10)
    .replaceAll('-', '');
  const prefix = 'LNG-' + day + '-';
  const { n } = db
    .prepare('SELECT COUNT(*) AS n FROM orders WHERE order_no LIKE ?')
    .get(prefix + '%');
  return prefix + String(n + 1).padStart(2, '0');
}

// ---------- 下单（任务 1.1–1.3） ----------

async function createOrder({ db, request, identity, sendJson }) {
  requireRole(identity, 'buyer', '仅买家可下单。');
  const data = await readBody(request);
  fields(data, [
    'requestId',
    'quoteId',
    'deliveryAddressId',
    'quantityKg',
    'requiredArrivalAt',
    'pickupMode',
  ]);
  const requestId = text(data.requestId, 'requestId', 80);
  const quoteId = text(data.quoteId, '报价', 80);
  const deliveryAddressId = text(data.deliveryAddressId, '收货站', 80);
  const quantityKg = positiveInteger(data.quantityKg, '采购量（kg）');
  const requiredArrivalAt = futureInstant(data.requiredArrivalAt);
  if (!['DELIVERY', 'SELF_PICKUP'].includes(data.pickupMode))
    throw new TradingError(422, 'VALIDATION_FAILED', '提货方式须为 DELIVERY / SELF_PICKUP。');
  const pickupMode = data.pickupMode;
  const payload = { quoteId, deliveryAddressId, quantityKg, requiredArrivalAt, pickupMode };

  const { status, body } = writeTransaction(db, () => {
    // 幂等：requestId 全局查键。命中他人键 404、同键异载荷 409、一致 200 首次结果。
    const existing = db.prepare('SELECT * FROM orders WHERE request_id = ?').get(requestId);
    const replay = idempotentReply(
      existing && {
        payload: orderPayload(existing),
        result: { order: createdOrderView(existing) },
      },
      payload,
      existing?.buyer_id === identity.subjectId,
    );
    if (replay) return replay;

    const buyer = db.prepare('SELECT id, status FROM buyers WHERE id = ?').get(identity.subjectId);
    if (!buyer || buyer.status !== 'APPROVED')
      throw new TradingError(403, 'FORBIDDEN', '买家尚未通过审核，暂不能下单。');

    const quote = db
      .prepare(
        `SELECT q.*, s.status AS source_status
           FROM quotes q JOIN source_sites s ON s.id = q.source_site_id
          WHERE q.id = ?`,
      )
      .get(quoteId);
    if (!quote) throw new TradingError(404, 'NOT_FOUND', '报价不存在。请刷新后重试。');
    if (quote.status === 'VOIDED')
      throw new TradingError(409, 'QUOTE_VOIDED', '报价已作废，卖家可能已重发新价。');
    if (quote.source_status !== 'ENABLED')
      throw new TradingError(409, 'SOURCE_DISABLED', '货源地已停用，暂不可下单。');

    const address = db
      .prepare(
        "SELECT id, name FROM delivery_addresses WHERE id = ? AND buyer_id = ? AND status = 'APPROVED'",
      )
      .get(deliveryAddressId, identity.subjectId);
    if (!address)
      throw new TradingError(404, 'NOT_FOUND', '收货站不存在或不属于本买家。请刷新后重试。');

    if (quote.pickup_modes !== 'BOTH' && quote.pickup_modes !== pickupMode)
      throw new TradingError(422, 'VALIDATION_FAILED', '该报价不支持所选提货方式，请重新选择。');

    // 配送需可用线路核价；自提运价恒 0、收货站仅作目的地记录（R8.2）。
    let freightFenPerTon = 0;
    if (pickupMode === 'DELIVERY') {
      const route = db
        .prepare(
          "SELECT freight_fen_per_ton FROM routes WHERE source_site_id = ? AND delivery_address_id = ? AND status = 'ENABLED'",
        )
        .get(quote.source_site_id, deliveryAddressId);
      if (!route)
        throw new TradingError(409, 'ROUTE_UNAVAILABLE', '该货源地到所选收货站暂无可用线路。');
      freightFenPerTon = route.freight_fen_per_ton;
    }
    if (Date.parse(quote.expires_at) <= Date.now())
      throw new TradingError(409, 'QUOTE_EXPIRED', '报价已过有效期，不能再下新单。');

    const contract = derivedContract(db, identity.subjectId);
    if (!contract || contract.current_status !== 'ACTIVE' || contract.seller_id !== quote.seller_id)
      throw new TradingError(
        409,
        'CONTRACT_INACTIVE',
        '合同未生效或与报价卖家不一致，请联系运营核实后再下单。',
      );
    if (contract.settlement_basis == null || contract.tolerance_bp == null)
      throw new TradingError(
        409,
        'CONTRACT_INACTIVE',
        '合同缺少结算口径或允差条款，请联系运营补齐。',
      );

    const account = db
      .prepare('SELECT id, status FROM accounts WHERE buyer_id = ?')
      .get(identity.subjectId);
    if (!account) throw new TradingError(404, 'NOT_FOUND', '该企业未开立资金账户，请联系运营。');
    if (account.status !== 'ACTIVE')
      throw new TradingError(409, 'ACCOUNT_DISABLED', '账户已停用，暂不能下单。');

    if (quantityKg > truckCapacityKg)
      throw new TradingError(
        422,
        'TRUCK_CAPACITY_EXCEEDED',
        '采购量 ' + quantityKg + ' kg 超过单车额定载量 ' + truckCapacityKg + ' kg，请拆分为多单。',
      );

    const unitPriceFenPerTon = quote.ex_works_fen_per_ton + freightFenPerTon;
    const estimatedFen = moneyFen(unitPriceFenPerTon, quantityKg);
    if (estimatedFen <= 0)
      throw new TradingError(422, 'VALIDATION_FAILED', '采购金额过小，预计货款不足 1 分。');

    // R3.3 余额前置校验：不足附可用/缺口/补款指引，事务回滚后三值与可供量不变。
    const funds = accountQuery(db, account.id);
    if (funds.availableFen < estimatedFen) {
      const shortfallFen = estimatedFen - funds.availableFen;
      const error = new TradingError(
        422,
        'INSUFFICIENT_BALANCE',
        '可用余额 ' +
          yuanText(funds.availableFen) +
          ' 元，预计货款 ' +
          yuanText(estimatedFen) +
          ' 元，缺口 ' +
          yuanText(shortfallFen) +
          ' 元。请联系运营登记到账后再下单。',
      );
      error.details = {
        availableFen: funds.availableFen,
        estimatedFen,
        shortfallFen,
        guidance: '请联系运营登记到账，补足缺口后重新提交订单。',
      };
      throw error;
    }

    // R3.1 可供量扣减（不足 409 SUPPLY_NOT_ENOUGH，允许恰好买断到 0）。
    deductSupply(db, quoteId, quantityKg);

    const transition = assertTransition(null, 'create', identity.role);
    const id = 'order-' + randomUUID();
    const now = new Date().toISOString();
    const orderNo = nextOrderNo(db, now);
    // 自提强制按装结算（R8.5），忽略合同按卸口径；其余取合同口径快照。
    const settlementBasis =
      pickupMode === 'SELF_PICKUP' ? 'LOADED_WEIGHT' : contract.settlement_basis;
    db.prepare(
      `
      INSERT INTO orders
        (id, order_no, buyer_id, seller_id, quote_id, contract_id, request_id,
         source_site_id, delivery_address_id, pickup_mode, quantity_kg, required_arrival_at,
         ex_works_fen_per_ton, freight_fen_per_ton, unit_price_fen_per_ton, truck_capacity_kg,
         estimated_fen, frozen_fen, settlement_basis, tolerance_bp, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
    ).run(
      id,
      orderNo,
      identity.subjectId,
      quote.seller_id,
      quoteId,
      contract.id,
      requestId,
      quote.source_site_id,
      deliveryAddressId,
      pickupMode,
      quantityKg,
      requiredArrivalAt,
      quote.ex_works_fen_per_ton,
      freightFenPerTon,
      unitPriceFenPerTon,
      truckCapacityKg,
      estimatedFen,
      estimatedFen,
      settlementBasis,
      contract.tolerance_bp,
      transition.toStatus,
      now,
      now,
    );
    // R3.4 冻结：reserved += 预计货款（U3），总余额不变；恰好一条 FREEZE。
    appendLedger(db, {
      accountId: account.id,
      type: 'FREEZE',
      amountFen: estimatedFen,
      operatorId: identity.id,
      orderId: id,
      unitPriceFenPerTon,
      note: '下单冻结：' + orderNo,
    });
    appendOrderEvent(db, {
      orderId: id,
      actorId: identity.id,
      actorRole: identity.role,
      action: transition.event,
      fromStatus: transition.fromStatus,
      toStatus: transition.toStatus,
      detail: { orderNo, quantityKg, estimatedFen, pickupMode },
    });
    const row = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
    return { status: 201, body: { order: orderView(row) } };
  });
  sendJson(status, body);
  return true;
}

// ---------- 撤单 / 接单 / 拒单（任务 2.1–2.2） ----------

function orderAction({ db, identity, sendJson }, orderId, action) {
  const role = action === 'cancel' ? 'buyer' : 'seller';
  requireRole(identity, role, action === 'cancel' ? '仅买家可撤单。' : '仅卖家可接单或拒单。');
  const body = writeTransaction(db, () => {
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
    const owned =
      order &&
      (role === 'buyer'
        ? order.buyer_id === identity.subjectId
        : order.seller_id === identity.subjectId);
    if (!owned)
      throw new TradingError(404, 'NOT_FOUND', '订单不存在或当前身份无权访问。请刷新后重试。');
    // 目标状态重放：重复撤单/接单/拒单返回 200 当前订单，不重复生效。
    const transition = transitionOrReplay(order, action, identity.role);
    if (transition.replay) return { order: orderView(order) };

    const now = new Date().toISOString();
    db.prepare('UPDATE orders SET status = ?, updated_at = ? WHERE id = ?').run(
      transition.toStatus,
      now,
      orderId,
    );
    if (action !== 'accept') {
      // 退出逆事务：释放本单冻结（RELEASE）+ 回补报价可供量，总余额不变。
      const account = db.prepare('SELECT id FROM accounts WHERE buyer_id = ?').get(order.buyer_id);
      if (!account) throw new TradingError(404, 'NOT_FOUND', '买家资金账户不存在，请联系运营。');
      appendLedger(db, {
        accountId: account.id,
        type: 'RELEASE',
        amountFen: order.frozen_fen,
        operatorId: identity.id,
        orderId,
        note: action === 'cancel' ? '撤单释放：' + order.order_no : '拒单释放：' + order.order_no,
      });
      restoreSupply(db, order.quote_id, order.quantity_kg);
    }
    appendOrderEvent(db, {
      orderId,
      actorId: identity.id,
      actorRole: identity.role,
      action: transition.event,
      fromStatus: transition.fromStatus,
      toStatus: transition.toStatus,
      detail: action === 'accept' ? { requiredArrivalAt: order.required_arrival_at } : null,
    });
    return { order: orderView(db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId)) };
  });
  sendJson(200, body);
  return true;
}

// ---------- 列表与详情（任务 2.3） ----------

// 按身份取订单行：买卖家仅限本主体，运营全量；缺失/越权统一 404。
export function findOrderForParty(db, orderId, identity) {
  const row = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
  const visible =
    row &&
    (identity.role === 'ops' ||
      (identity.role === 'buyer' && row.buyer_id === identity.subjectId) ||
      (identity.role === 'seller' && row.seller_id === identity.subjectId));
  if (!visible)
    throw new TradingError(404, 'NOT_FOUND', '订单不存在或当前身份无权访问。请刷新后重试。');
  return row;
}

function camelRow(row) {
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) => [
      key.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase()),
      value,
    ]),
  );
}

function eventView(row) {
  return {
    id: row.id,
    actorId: row.actor_id,
    actorRole: row.actor_role,
    action: row.action,
    fromStatus: row.from_status,
    toStatus: row.to_status,
    detail: row.detail_json ? JSON.parse(row.detail_json) : null,
    createdAt: row.created_at,
  };
}

// 派生只读标记（不落冗余列）：超差按原始磅单差值判定，裁决不消除（R4.5）；
// 验封异常取最近一次验封结论；超时仅完成单复盘（R4.7/R8.7）；
// 待补款 = 已提交结算量的 U3 金额超出本单冻结的部分（仅确认阶段聚合展示）。
export function derivedFlags(db, row) {
  const versions = db
    .prepare('SELECT * FROM fulfillments WHERE order_id = ? ORDER BY version')
    .all(row.id);
  const latest = versions.at(-1) ?? null;
  const weighed = versions.filter((v) => v.loaded_kg != null && v.unloaded_kg != null).at(-1);
  let over = false;
  if (weighed) {
    const basisKg =
      row.settlement_basis === 'LOADED_WEIGHT' ? weighed.loaded_kg : weighed.unloaded_kg;
    over = overTolerance(weighed.loaded_kg, weighed.unloaded_kg, basisKg, row.tolerance_bp);
  }
  const sealChecked = versions.filter((v) => v.seal_check != null).at(-1);
  const actualAt = row.pickup_mode === 'SELF_PICKUP' ? latest?.loaded_at : latest?.unloaded_at;
  const settlementAmountFen =
    row.settlement_kg != null ? moneyFen(row.unit_price_fen_per_ton, row.settlement_kg) : null;
  const confirming = ['PENDING_BUYER_CONFIRM', 'PENDING_SELLER_CONFIRM', 'DISPUTED'].includes(
    row.status,
  );
  const topUpPendingFen =
    confirming && settlementAmountFen != null
      ? Math.max(0, settlementAmountFen - row.frozen_fen)
      : 0;
  return {
    over_tolerance: over,
    seal_abnormal: sealChecked?.seal_check === 'ABNORMAL',
    arrival_overdue:
      row.status === 'COMPLETED' &&
      actualAt != null &&
      Date.parse(actualAt) > Date.parse(row.required_arrival_at),
    top_up_pending: topUpPendingFen > 0,
    topUpPendingFen,
    settlementAmountFen,
  };
}

// 订单主体 + 双方名称 + 站点信息（订单生成后卖家可见收货站，P4 限制仅约束下单前目录）。
function orderParties(db, row) {
  const names = db
    .prepare(
      `SELECT b.name AS buyer_name, s.name AS seller_name,
              src.name AS source_site_name, src.address AS source_site_address,
              da.name AS delivery_address_name, da.address AS delivery_address_text
         FROM orders o
         JOIN buyers b ON b.id = o.buyer_id
         JOIN sellers s ON s.id = o.seller_id
         JOIN source_sites src ON src.id = o.source_site_id
         JOIN delivery_addresses da ON da.id = o.delivery_address_id
        WHERE o.id = ?`,
    )
    .get(row.id);
  return {
    buyerName: names.buyer_name,
    sellerName: names.seller_name,
    sourceSiteName: names.source_site_name,
    sourceSiteAddress: names.source_site_address,
    deliveryAddressName: names.delivery_address_name,
    deliveryAddressText: names.delivery_address_text,
  };
}

// 详情聚合：供 GET /api/orders/:id 与下游模块（履约/结算/争议）复用。
export function orderDetail(db, row) {
  const quote = db
    .prepare('SELECT id, expires_at, deliver_by, status, voided_at FROM quotes WHERE id = ?')
    .get(row.quote_id);
  const events = db
    .prepare('SELECT * FROM order_events WHERE order_id = ? ORDER BY created_at, rowid')
    .all(row.id)
    .map(eventView);
  const fulfillments = db
    .prepare('SELECT * FROM fulfillments WHERE order_id = ? ORDER BY version')
    .all(row.id)
    .map(camelRow);
  const ledger = db
    .prepare('SELECT * FROM ledger_entries WHERE order_id = ? ORDER BY rowid')
    .all(row.id)
    .map(camelRow);
  return {
    order: { ...orderView(row), ...orderParties(db, row) },
    quote: {
      id: quote.id,
      expiresAt: quote.expires_at,
      deliverBy: quote.deliver_by ?? null,
      status: quote.status,
      voidedAt: quote.voided_at ?? null,
    },
    flags: derivedFlags(db, row),
    settlement: {
      settlementSource: row.settlement_source,
      settlementBasis: row.settlement_basis,
      toleranceBp: row.tolerance_bp,
      settlementKg: row.settlement_kg ?? null,
      settledFen: row.settled_fen ?? null,
      waivedFen: row.waived_fen,
      topUpAuthorizedFen: row.top_up_authorized_fen ?? null,
    },
    fulfillmentVersion: fulfillments.at(-1)?.version ?? null,
    events,
    fulfillments,
    ledger,
  };
}

function listOrders({ db, identity, query, sendJson }) {
  const status = query.get('status');
  if (status != null && !orderStatuses.includes(status))
    throw new TradingError(400, 'INVALID_INPUT', '订单状态筛选值不正确。');
  const where = [];
  const params = [];
  if (identity.role === 'buyer') {
    where.push('buyer_id = ?');
    params.push(identity.subjectId);
  } else if (identity.role === 'seller') {
    where.push('seller_id = ?');
    params.push(identity.subjectId);
  }
  if (status != null) {
    where.push('status = ?');
    params.push(status);
  }
  const rows = db
    .prepare(
      'SELECT * FROM orders' +
        (where.length ? ' WHERE ' + where.join(' AND ') : '') +
        ' ORDER BY created_at DESC, id DESC',
    )
    .all(...params);
  const orders = rows.map((row) => ({
    ...orderView(row),
    ...orderParties(db, row),
    flags: derivedFlags(db, row),
  }));
  sendJson(200, { orders });
  return true;
}

function readOrder({ db, identity, sendJson }, orderId) {
  const row = findOrderForParty(db, orderId, identity);
  sendJson(200, orderDetail(db, row));
  return true;
}
