import { HttpError, conflict, forbidden, invalid, notFound, stateConflict } from '../errors.js';
import {
  amountFenFor,
  formatTons,
  formatYuan,
  parseId,
  parseTime,
  parseTonsToKg,
  parseYuanToFen,
  requireObject,
  requireRequestKey,
  requireText,
  safeAdd,
} from '../validation.js';
import {
  generateCode,
  insertLedgerEntry,
  insertOrderEvent,
  parseJson,
  readAccountView,
  requireRole,
  withTransaction,
} from './db.js';
import { buildOrderDetail, buildOrderListItem } from './views.js';

const ORDER_FIELDS = [
  'requestKey',
  'quoteId',
  'pickupType',
  'deliveryAddressId',
  'purchaseTons',
  'requiredTime',
  'confirmedAmountYuan',
];

const CURRENT_CONTRACT = `
  SELECT id, seller_id, settlement_basis,
         CASE
           WHEN status <> 'ACTIVE' THEN status
           WHEN expires_at IS NULL OR date(expires_at, '+0 days') IS NOT expires_at THEN 'INVALID'
           WHEN expires_at < ? THEN 'EXPIRED'
           ELSE 'ACTIVE'
         END AS status
    FROM contracts
   WHERE buyer_id = ?
`;

export function requireOrderAccess(db, orderNo, identity, allowedRoles) {
  if (!allowedRoles.includes(identity.role)) {
    throw forbidden('当前身份无权执行该操作。');
  }
  const order = db.prepare('SELECT * FROM orders WHERE order_no = ?').get(orderNo);
  if (!order) throw notFound('订单不存在。');
  if (identity.role === 'buyer' && order.buyer_id !== identity.subjectId) {
    throw notFound('订单不存在。');
  }
  if (identity.role === 'seller' && order.seller_id !== identity.subjectId) {
    throw notFound('订单不存在。');
  }
  return order;
}

function closeOrderTimeout(db, ctx, order) {
  const { nowIso, nowMs } = ctx;
  const updated = db
    .prepare(
      `
    UPDATE orders
       SET status = 'CLOSED', close_reason = 'ACCEPT_TIMEOUT', close_reason_text = '接单超时关闭',
           closed_by = NULL, closed_at = ?, updated_at = ?
     WHERE id = ? AND status = 'PENDING_ACCEPT'
  `,
    )
    .run(nowIso, nowIso, order.id);
  if (updated.changes !== 1) return;
  const account = db.prepare('SELECT * FROM accounts WHERE buyer_id = ?').get(order.buyer_id);
  if (!account || account.reserved_fen < order.estimated_fen) {
    throw new Error('订单冻结金额与账户不一致，无法关闭超时订单。');
  }
  db.prepare('UPDATE accounts SET reserved_fen = reserved_fen - ? WHERE id = ?').run(
    order.estimated_fen,
    account.id,
  );
  insertLedgerEntry(db, {
    type: 'UNFREEZE',
    buyerId: order.buyer_id,
    accountId: account.id,
    reference: order.order_no,
    amountFen: order.estimated_fen,
    totalDeltaFen: 0,
    reservedDeltaFen: -order.estimated_fen,
    reason: '接单超时关闭',
    operatorId: null,
    operatorRole: 'system',
    note: '接单超时关闭解冻',
    nowIso,
    nowMs,
  });
  db.prepare('UPDATE quotes SET occupied_kg = occupied_kg - ?, updated_at = ? WHERE id = ?').run(
    order.purchase_kg,
    nowIso,
    order.quote_id,
  );
  insertOrderEvent(db, order.id, {
    type: 'CLOSED_TIMEOUT',
    actorId: null,
    actorRole: 'system',
    detail: { reason: 'ACCEPT_TIMEOUT', text: '接单超时关闭' },
    nowIso,
  });
}

export function expiredPendingExists(db, nowIso) {
  return !!db
    .prepare(
      `SELECT 1 FROM orders WHERE status = 'PENDING_ACCEPT' AND accept_deadline_at < ? LIMIT 1`,
    )
    .get(nowIso);
}

export function closeExpiredOrders(db, ctx) {
  const rows = db
    .prepare(
      `SELECT * FROM orders WHERE status = 'PENDING_ACCEPT' AND accept_deadline_at < ? ORDER BY id`,
    )
    .all(ctx.nowIso);
  for (const row of rows) closeOrderTimeout(db, ctx, row);
}

function parseOrderInput(data) {
  const quoteId = parseId(data.quoteId, '报价');
  const pickupType = data.pickupType;
  if (!['DELIVERY', 'SELF_PICKUP'].includes(pickupType)) {
    throw invalid('请选择配送（DELIVERY）或自提（SELF_PICKUP）。');
  }
  let deliveryAddressId = null;
  if (pickupType === 'DELIVERY') {
    deliveryAddressId = requireText(data.deliveryAddressId, '收货地', { min: 1, max: 80 });
  } else if (
    data.deliveryAddressId !== undefined &&
    data.deliveryAddressId !== null &&
    data.deliveryAddressId !== ''
  ) {
    throw invalid('自提订单不需要收货地。');
  }
  const purchaseKg = parseTonsToKg(data.purchaseTons, '采购吨数');
  const timeLabel = pickupType === 'DELIVERY' ? '要求到站时间' : '要求提货时间';
  const requiredDate = parseTime(data.requiredTime, timeLabel);
  const confirmedAmountFen = parseYuanToFen(data.confirmedAmountYuan, '页面确认金额（元）');
  return {
    quoteId,
    pickupType,
    deliveryAddressId,
    purchaseKg,
    timeLabel,
    requiredDate,
    requiredTime: requiredDate.toISOString(),
    confirmedAmountFen,
  };
}

function canonicalRequest(input) {
  return JSON.stringify({
    quoteId: input.quoteId,
    pickupType: input.pickupType,
    deliveryAddressId: input.deliveryAddressId,
    purchaseKg: input.purchaseKg,
    requiredTime: input.requiredTime,
    confirmedAmountFen: input.confirmedAmountFen,
  });
}

function orderStateError(order, action) {
  if (order.status === 'CLOSED') {
    const label = order.close_reason === 'OPS_CLOSE' ? '运营关闭' : '接单超时';
    return stateConflict(`订单已关闭（${label}），不能${action}。`, {
      status: order.status,
      closeReason: order.close_reason,
    });
  }
  if (order.status === 'COMPLETED') {
    return stateConflict(`订单已完成，不能${action}。`, { status: order.status });
  }
  return stateConflict(`当前订单状态不能${action}。`, { status: order.status });
}

function createOrderRecord(ctx, buyerId, input, quote, contract, address, route) {
  const { db, identity, nowIso, nowMs, settings } = ctx;
  const exFactory = quote.ex_factory_fen_per_ton;
  let freight = 0;
  let arrival = null;
  let unitPrice = exFactory;
  if (input.pickupType === 'DELIVERY') {
    freight = route.freight_fen_per_ton;
    arrival = safeAdd(exFactory, freight, '到站价');
    unitPrice = arrival;
  }
  const estimatedFen = amountFenFor(input.purchaseKg, unitPrice, '预计货款');

  if (estimatedFen !== input.confirmedAmountFen) {
    const latest = {
      quoteId: quote.id,
      quoteNo: quote.quote_no,
      pickupType: input.pickupType,
      exFactoryFenPerTon: exFactory,
      freightFenPerTon: freight,
      arrivalFenPerTon: arrival,
      unitPriceFenPerTon: unitPrice,
      purchaseKg: input.purchaseKg,
      estimatedFen,
      validUntil: quote.valid_until,
    };
    throw new HttpError(409, 'PRICE_CHANGED', '报价或价格已变化，请重新核对最新价格后再提交。', {
      ...latest,
      confirmedFen: input.confirmedAmountFen,
      latest,
    });
  }

  const remainingKg = quote.available_kg - quote.occupied_kg - quote.sold_kg;
  if (remainingKg < input.purchaseKg) {
    throw new HttpError(
      409,
      'INSUFFICIENT_SUPPLY',
      `报价剩余可供不足：剩余 ${formatTons(remainingKg)} 吨，本次需要 ${formatTons(input.purchaseKg)} 吨。`,
      {
        remainingKg,
        requestedKg: input.purchaseKg,
        availableKg: quote.available_kg,
        occupiedKg: quote.occupied_kg,
        soldKg: quote.sold_kg,
      },
    );
  }

  const account = db.prepare('SELECT * FROM accounts WHERE buyer_id = ?').get(buyerId);
  if (!account) {
    throw new HttpError(409, 'INSUFFICIENT_BALANCE', '买家账户不存在或余额不足。', {
      requiredFen: estimatedFen,
      availableFen: 0,
      shortfallFen: estimatedFen,
    });
  }
  if (account.status !== 'ACTIVE') {
    throw stateConflict('买家账户状态异常，暂不能下单。', { accountStatus: account.status });
  }
  const availableFen = account.total_fen - account.reserved_fen;
  if (availableFen < estimatedFen) {
    const shortfallFen = estimatedFen - availableFen;
    throw new HttpError(
      409,
      'INSUFFICIENT_BALANCE',
      `可用余额不足：应付预计货款 ${formatYuan(estimatedFen)} 元，当前可用 ${formatYuan(availableFen)} 元，差额 ${formatYuan(shortfallFen)} 元。`,
      { requiredFen: estimatedFen, availableFen, shortfallFen },
    );
  }

  const orderNo = generateCode(db, 'orders', 'order_no', 'ORD', nowMs, 6);
  const acceptDeadlineAt = new Date(nowMs + settings.acceptTimeoutMinutes * 60_000).toISOString();
  const region = address
    ? JSON.stringify({ province: address.province, city: address.city, district: address.district })
    : null;
  const info = db
    .prepare(
      `
    INSERT INTO orders (
      order_no, buyer_id, seller_id, contract_id, settlement_basis, quote_id, pickup_type,
      source_site_id, delivery_address_id, delivery_name, delivery_address, delivery_region,
      ex_factory_fen_per_ton, freight_fen_per_ton, arrival_fen_per_ton, unit_price_fen_per_ton,
      purchase_kg, estimated_fen, required_time, status, return_used, latest_version,
      created_at, accept_deadline_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_ACCEPT', 0, 0, ?, ?, ?)
  `,
    )
    .run(
      orderNo,
      buyerId,
      quote.seller_id,
      contract.id,
      contract.settlement_basis,
      quote.id,
      input.pickupType,
      quote.source_site_id,
      address ? address.id : null,
      address ? address.name : null,
      address ? address.address : null,
      region,
      exFactory,
      freight,
      arrival,
      unitPrice,
      input.purchaseKg,
      estimatedFen,
      input.requiredTime,
      nowIso,
      acceptDeadlineAt,
      nowIso,
    );
  const orderId = Number(info.lastInsertRowid);

  const newReserved = account.reserved_fen + estimatedFen;
  if (!Number.isSafeInteger(newReserved) || newReserved > account.total_fen) {
    throw new HttpError(409, 'INSUFFICIENT_BALANCE', '可用余额不足，无法冻结预计货款。', {
      requiredFen: estimatedFen,
      availableFen,
      shortfallFen: estimatedFen - availableFen,
    });
  }
  db.prepare('UPDATE accounts SET reserved_fen = ? WHERE id = ?').run(newReserved, account.id);
  insertLedgerEntry(db, {
    type: 'FREEZE',
    buyerId,
    accountId: account.id,
    reference: orderNo,
    amountFen: estimatedFen,
    totalDeltaFen: 0,
    reservedDeltaFen: estimatedFen,
    reason: null,
    operatorId: identity.id,
    operatorRole: identity.role,
    note: '下单冻结',
    nowIso,
    nowMs,
  });
  const quoteUpdate = db
    .prepare('UPDATE quotes SET occupied_kg = occupied_kg + ?, updated_at = ? WHERE id = ?')
    .run(input.purchaseKg, nowIso, quote.id);
  if (quoteUpdate.changes !== 1) throw stateConflict('报价已不可用，请重新选择报价。');
  insertOrderEvent(db, orderId, {
    type: 'ORDER_CREATED',
    actorId: identity.id,
    actorRole: identity.role,
    detail: {
      pickupType: input.pickupType,
      purchaseKg: input.purchaseKg,
      estimatedFen,
      unitPriceFenPerTon: unitPrice,
    },
    nowIso,
  });
  db.prepare(
    `
    INSERT INTO idempotency_keys (buyer_id, request_key, request_json, order_id, created_at)
    VALUES (?, ?, ?, ?, ?)
  `,
  ).run(buyerId, ctx.requestKey, canonicalRequest(input), orderId, nowIso);
  return orderId;
}

export function createOrder(ctx) {
  const { db, identity, body, nowMs, nowIso, today } = ctx;
  requireRole(identity, 'buyer', '仅买家可以提交订单。');
  const data = requireObject(body, ORDER_FIELDS, '订单');
  const requestKey = requireRequestKey(data.requestKey);
  ctx.requestKey = requestKey;
  const buyerId = identity.subjectId;
  const existing = db
    .prepare('SELECT * FROM idempotency_keys WHERE buyer_id = ? AND request_key = ?')
    .get(buyerId, requestKey);
  let input;
  try {
    input = parseOrderInput(data);
  } catch (error) {
    if (existing && error instanceof HttpError) {
      throw conflict('CONFLICT', '该请求号已用于另一笔下单，请重新核对或生成新的请求号。', {
        requestKey,
      });
    }
    throw error;
  }
  const canonical = canonicalRequest(input);
  if (existing) {
    if (existing.request_json !== canonical) {
      throw conflict('CONFLICT', '该请求号已用于另一笔下单，请重新核对或生成新的请求号。', {
        requestKey,
      });
    }
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(existing.order_id);
    if (!order) throw notFound('原订单不存在。');
    return {
      status: 200,
      body: {
        order: buildOrderDetail(db, order, 'buyer'),
        account: readAccountView(db, buyerId),
        duplicate: true,
      },
    };
  }

  return withTransaction(db, () => {
    const quote = db
      .prepare(
        `
      SELECT q.*, s.name AS source_site_name, s.address AS source_site_address,
             s.status AS source_site_status, s.seller_id AS source_seller_id
        FROM quotes q JOIN source_sites s ON s.id = q.source_site_id
       WHERE q.id = ?
    `,
      )
      .get(input.quoteId);
    if (!quote) throw notFound('报价不存在或已不可选。');
    const buyer = db.prepare('SELECT id, status FROM buyers WHERE id = ?').get(buyerId);
    if (!buyer || buyer.status !== 'APPROVED') {
      throw forbidden('买家尚未审核通过，不能下单。');
    }
    if (quote.status === 'SUPERSEDED') {
      throw stateConflict('该报价已被同货源地新报价覆盖，请重新选择报价。');
    }
    if (quote.status !== 'ACTIVE' || quote.valid_until <= nowIso) {
      throw stateConflict('该报价已过期，请重新选择报价。');
    }
    if (quote.source_site_status !== 'ENABLED' || quote.source_seller_id !== quote.seller_id) {
      throw stateConflict('该报价对应货源地已停用，暂不能下单。');
    }
    if (quote.seller_id !== quote.source_seller_id) {
      throw stateConflict('报价归属异常，暂不能下单。');
    }
    const contract = db.prepare(CURRENT_CONTRACT).get(today, buyerId);
    if (!contract || contract.status !== 'ACTIVE') {
      throw stateConflict('购销合同未生效或已过期，不能下单。');
    }
    if (contract.seller_id !== quote.seller_id) {
      throw stateConflict('买家与该报价卖家之间没有生效中的购销合同，不能下单。');
    }
    if (!contract.settlement_basis) {
      throw stateConflict('合同未约定计量方式，不能下单。');
    }
    if (input.pickupType === 'SELF_PICKUP' && contract.settlement_basis !== 'LOADED_WEIGHT') {
      throw stateConflict('按卸结算合同不支持自提，请选择配送。');
    }
    let address = null;
    let route = null;
    if (input.pickupType === 'DELIVERY') {
      address = db
        .prepare(
          `
        SELECT id, name, address, province, city, district, status, buyer_id
          FROM delivery_addresses WHERE id = ?
      `,
        )
        .get(input.deliveryAddressId);
      if (!address || address.buyer_id !== buyerId || address.status !== 'APPROVED') {
        throw invalid('收货地不可用，请选择本人已审核通过的收货地。');
      }
      route = db
        .prepare(
          `
        SELECT id, freight_fen_per_ton, status FROM routes
         WHERE source_site_id = ? AND delivery_address_id = ?
      `,
        )
        .get(quote.source_site_id, address.id);
      if (!route || route.status !== 'ENABLED') {
        throw stateConflict('该货源地到所选收货地暂无启用的配送线路，请更换收货地或提货方式。');
      }
    }
    if (input.requiredDate.getTime() <= nowMs) {
      throw invalid(`${input.timeLabel}必须晚于当前服务端时间。`);
    }
    if (input.requiredDate.getTime() > Date.parse(quote.valid_until)) {
      throw invalid(`${input.timeLabel}不能晚于报价有效期。`);
    }
    const orderId = createOrderRecord(ctx, buyerId, input, quote, contract, address, route);
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
    return {
      status: 201,
      body: {
        order: buildOrderDetail(db, order, 'buyer'),
        account: readAccountView(db, buyerId),
      },
    };
  });
}

export function orderByRequest(ctx) {
  const { db, identity, params, nowMs } = ctx;
  requireRole(identity, 'buyer', '仅买家可以按请求号查询本人下单结果。');
  let requestKey = params.requestKey ?? '';
  try {
    requestKey = decodeURIComponent(requestKey);
  } catch {
    throw invalid('请求号格式不正确。');
  }
  requestKey = requestKey.trim();
  const row = db
    .prepare('SELECT * FROM idempotency_keys WHERE buyer_id = ? AND request_key = ?')
    .get(identity.subjectId, requestKey);
  if (!row) throw notFound('没有找到该请求号对应的订单。');
  const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(row.order_id);
  if (!order) throw notFound('没有找到该请求号对应的订单。');
  void nowMs;
  return {
    status: 200,
    body: {
      order: buildOrderDetail(db, order, 'buyer'),
      account: readAccountView(db, identity.subjectId),
    },
  };
}

export function listOrders(ctx) {
  const { db, identity } = ctx;
  requireRole(identity, ['buyer', 'seller'], '仅买卖双方可以查看订单列表。');
  const column = identity.role === 'buyer' ? 'buyer_id' : 'seller_id';
  const rows = db
    .prepare(`SELECT * FROM orders WHERE ${column} = ? ORDER BY created_at DESC, id DESC`)
    .all(identity.subjectId);
  return {
    status: 200,
    body: { orders: rows.map((order) => buildOrderListItem(db, order)) },
  };
}

export function getOrderDetail(ctx) {
  const { db, identity, params } = ctx;
  const order = requireOrderAccess(db, params.orderNo, identity, ['buyer', 'seller']);
  const body = { order: buildOrderDetail(db, order, identity.role) };
  if (identity.role === 'buyer') body.account = readAccountView(db, identity.subjectId);
  return { status: 200, body };
}

export function acceptOrder(ctx) {
  const { db, identity, params, nowIso } = ctx;
  const order = requireOrderAccess(db, params.orderNo, identity, ['seller']);
  if (order.status === 'PENDING_ACCEPT') {
    if (order.accept_deadline_at < nowIso) {
      throw stateConflict('订单已超时关闭。', { status: 'CLOSED', closeReason: 'ACCEPT_TIMEOUT' });
    }
    const updated = db
      .prepare(
        `
      UPDATE orders SET status = 'ACCEPTED', accepted_at = ?, updated_at = ?
       WHERE id = ? AND status = 'PENDING_ACCEPT'
    `,
      )
      .run(nowIso, nowIso, order.id);
    if (updated.changes !== 1) throw stateConflict('订单状态已变化，请刷新后重试。');
    insertOrderEvent(db, order.id, {
      type: 'ACCEPTED',
      actorId: identity.id,
      actorRole: identity.role,
      detail: {},
      nowIso,
    });
    const fresh = db.prepare('SELECT * FROM orders WHERE id = ?').get(order.id);
    return { status: 200, body: { order: buildOrderDetail(db, fresh, 'seller') } };
  }
  if (order.status === 'CLOSED' && order.close_reason === 'ACCEPT_TIMEOUT') {
    throw stateConflict('订单已超时关闭。', {
      status: order.status,
      closeReason: order.close_reason,
    });
  }
  throw orderStateError(order, '接单');
}

export function startOrder(ctx) {
  const { db, identity, params, nowIso } = ctx;
  const order = requireOrderAccess(db, params.orderNo, identity, ['seller']);
  if (order.status !== 'ACCEPTED') {
    if (order.status === 'CLOSED') throw orderStateError(order, '开始履约');
    throw stateConflict('只有已接单的订单可以开始履约。', { status: order.status });
  }
  const updated = db
    .prepare(
      `
    UPDATE orders SET status = 'IN_DELIVERY', started_at = ?, updated_at = ?
     WHERE id = ? AND status = 'ACCEPTED'
  `,
    )
    .run(nowIso, nowIso, order.id);
  if (updated.changes !== 1) throw stateConflict('订单状态已变化，请刷新后重试。');
  insertOrderEvent(db, order.id, {
    type: 'STARTED',
    actorId: identity.id,
    actorRole: identity.role,
    detail: {},
    nowIso,
  });
  const fresh = db.prepare('SELECT * FROM orders WHERE id = ?').get(order.id);
  return { status: 200, body: { order: buildOrderDetail(db, fresh, 'seller') } };
}

export { parseJson };
