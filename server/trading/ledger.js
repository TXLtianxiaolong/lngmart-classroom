import { invalid, notFound, stateConflict } from '../errors.js';
import { requireObject, requireText } from '../validation.js';
import { buildLedgerEntryView, buildOpsSummary } from './views.js';
import { insertLedgerEntry, insertOrderEvent, readAccountView, requireRole } from './db.js';
import { completeOrder } from './settlement.js';

const LEDGER_TYPES = ['DEPOSIT', 'REVERSAL', 'FREEZE', 'CHARGE', 'UNFREEZE'];
const ORDER_STATUSES = [
  'PENDING_ACCEPT',
  'ACCEPTED',
  'IN_DELIVERY',
  'PENDING_BUYER_CONFIRM',
  'PENDING_SELLER_CONFIRM',
  'COMPLETED',
  'CLOSED',
];
const PICKUP_TYPES = ['DELIVERY', 'SELF_PICKUP'];
const CLOSABLE_STATUSES = ['PENDING_ACCEPT', 'ACCEPTED', 'IN_DELIVERY', 'PENDING_BUYER_CONFIRM'];

function cleanQuery(value) {
  return typeof value === 'string' ? value.trim() : '';
}

export function entriesForReference(db, reference) {
  return db
    .prepare(
      `
    SELECT e.*, b.name AS buyer_name, i.display_name AS operator_name
      FROM ledger_entries e
      JOIN buyers b ON b.id = e.buyer_id
      LEFT JOIN identities i ON i.id = e.operator_id
     WHERE e.reference = ?
     ORDER BY e.created_at ASC, e.id ASC
  `,
    )
    .all(reference)
    .map((row) => buildLedgerEntryView(db, row));
}

export function listLedger(ctx) {
  const { db, identity, query } = ctx;
  requireRole(identity, 'ops', '仅运营可以查询资金流水。');
  const typeRaw = cleanQuery(query.get('type')).toUpperCase();
  if (typeRaw && !LEDGER_TYPES.includes(typeRaw)) throw invalid('流水类型不正确。');
  const paymentNo = cleanQuery(query.get('paymentNo'));
  const orderNo = cleanQuery(query.get('orderNo'));
  const buyerId = cleanQuery(query.get('buyerId'));

  const conditions = [];
  const params = [];
  if (typeRaw) {
    conditions.push('e.type = ?');
    params.push(typeRaw);
  }
  if (buyerId) {
    conditions.push('e.buyer_id = ?');
    params.push(buyerId);
  }
  if (paymentNo) {
    conditions.push('e.reference = ?');
    params.push(paymentNo);
  }
  if (orderNo) {
    conditions.push('e.reference = ?');
    params.push(orderNo);
  }
  const where = conditions.length ? 'WHERE ' + conditions.join(' AND ') : '';
  const entries = db
    .prepare(
      `
    SELECT e.*, b.name AS buyer_name, i.display_name AS operator_name
      FROM ledger_entries e
      JOIN buyers b ON b.id = e.buyer_id
      LEFT JOIN identities i ON i.id = e.operator_id
      ${where}
     ORDER BY e.created_at ASC, e.id ASC
  `,
    )
    .all(...params)
    .map((row) => buildLedgerEntryView(db, row));

  let deposits = [];
  if (paymentNo) {
    deposits = db
      .prepare(
        `
      SELECT d.*, b.name AS buyer_name,
             i.display_name AS registered_by_name,
             r.display_name AS reversed_by_name
        FROM deposits d
        JOIN buyers b ON b.id = d.buyer_id
        LEFT JOIN identities i ON i.id = d.registered_by
        LEFT JOIN identities r ON r.id = d.reversed_by
       WHERE d.payment_no = ?
       ORDER BY d.registered_at ASC, d.id ASC
    `,
      )
      .all(paymentNo)
      .map((row) => ({
        id: row.id,
        paymentNo: row.payment_no,
        buyerId: row.buyer_id,
        buyerName: row.buyer_name,
        amountFen: row.amount_fen,
        status: row.status,
        registeredBy: row.registered_by,
        registeredByName: row.registered_by_name,
        registeredAt: row.registered_at,
        reversedAt: row.reversed_at,
        reversedBy: row.reversed_by,
        reversedByName: row.reversed_by_name,
        reverseReason: row.reverse_reason,
      }));
  }
  return { status: 200, body: { entries, deposits } };
}

export function opsOrders(ctx) {
  const { db, identity, query } = ctx;
  requireRole(identity, 'ops', '仅运营可以查看订单对账摘要。');
  const status = cleanQuery(query.get('status'));
  if (status && !ORDER_STATUSES.includes(status)) throw invalid('订单状态筛选值不正确。');
  const pickupType = cleanQuery(query.get('pickupType'));
  if (pickupType && !PICKUP_TYPES.includes(pickupType)) throw invalid('提货方式筛选值不正确。');
  const orderNo = cleanQuery(query.get('orderNo'));
  const buyerId = cleanQuery(query.get('buyerId'));
  const sellerId = cleanQuery(query.get('sellerId'));
  const conditions = [];
  const params = [];
  if (status) {
    conditions.push('status = ?');
    params.push(status);
  }
  if (pickupType) {
    conditions.push('pickup_type = ?');
    params.push(pickupType);
  }
  if (orderNo) {
    conditions.push('order_no = ?');
    params.push(orderNo);
  }
  if (buyerId) {
    conditions.push('buyer_id = ?');
    params.push(buyerId);
  }
  if (sellerId) {
    conditions.push('seller_id = ?');
    params.push(sellerId);
  }
  const where = conditions.length ? 'WHERE ' + conditions.join(' AND ') : '';
  const orders = db
    .prepare(`SELECT * FROM orders ${where} ORDER BY created_at DESC, id DESC`)
    .all(...params)
    .map((order) => buildOpsSummary(db, order));
  return { status: 200, body: { orders } };
}

export function opsOrderDetail(ctx) {
  const { db, identity, params } = ctx;
  requireRole(identity, 'ops', '仅运营可以查看订单对账摘要。');
  const order = db.prepare('SELECT * FROM orders WHERE order_no = ?').get(params.orderNo);
  if (!order) throw notFound('订单不存在。');
  const entries = entriesForReference(db, order.order_no);
  return {
    status: 200,
    body: {
      order: buildOpsSummary(db, order),
      account: readAccountView(db, order.buyer_id),
      entries,
    },
  };
}

export function opsCloseOrder(ctx) {
  const { db, identity, params, body, nowIso, nowMs } = ctx;
  requireRole(identity, 'ops', '仅运营可以强制关闭订单。');
  const data = requireObject(body, ['reason'], '订单兜底关闭');
  const reason = requireText(data.reason, '关闭原因', { min: 1, max: 300 });
  const order = db.prepare('SELECT * FROM orders WHERE order_no = ?').get(params.orderNo);
  if (!order) throw notFound('订单不存在。');
  if (order.status === 'CLOSED') {
    return {
      status: 200,
      body: {
        order: buildOpsSummary(db, order),
        account: readAccountView(db, order.buyer_id),
        duplicate: true,
      },
    };
  }
  if (order.status === 'PENDING_SELLER_CONFIRM') {
    throw stateConflict('订单待卖家确认，不能强制关闭，请使用代最终确认。', {
      status: order.status,
    });
  }
  if (order.status === 'COMPLETED') {
    throw stateConflict('订单已完成，不能强制关闭。', { status: order.status });
  }
  if (!CLOSABLE_STATUSES.includes(order.status)) {
    throw stateConflict('当前订单状态不能强制关闭。', { status: order.status });
  }
  const updated = db
    .prepare(
      `
    UPDATE orders
       SET status = 'CLOSED', close_reason = 'OPS_CLOSE', close_reason_text = ?, closed_by = ?,
           closed_at = ?, updated_at = ?
     WHERE id = ? AND status = ?
  `,
    )
    .run(reason, identity.id, nowIso, nowIso, order.id, order.status);
  if (updated.changes !== 1) throw stateConflict('订单状态已变化，请刷新后重试。');
  const account = db.prepare('SELECT * FROM accounts WHERE buyer_id = ?').get(order.buyer_id);
  if (!account || account.reserved_fen < order.estimated_fen) {
    throw stateConflict('账户冻结金额与订单不一致，无法关闭订单。', {
      reservedFen: account?.reserved_fen ?? null,
      estimatedFen: order.estimated_fen,
    });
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
    reason,
    operatorId: identity.id,
    operatorRole: identity.role,
    note: '运营关闭解冻',
    nowIso,
    nowMs,
  });
  const quote = db.prepare('SELECT id, occupied_kg FROM quotes WHERE id = ?').get(order.quote_id);
  if (!quote || quote.occupied_kg < order.purchase_kg) {
    throw stateConflict('报价占用数量异常，无法释放可供量。');
  }
  db.prepare('UPDATE quotes SET occupied_kg = occupied_kg - ?, updated_at = ? WHERE id = ?').run(
    order.purchase_kg,
    nowIso,
    order.quote_id,
  );
  insertOrderEvent(db, order.id, {
    type: 'OPS_CLOSED',
    actorId: identity.id,
    actorRole: identity.role,
    detail: { reason, closeReason: 'OPS_CLOSE' },
    nowIso,
  });
  const fresh = db.prepare('SELECT * FROM orders WHERE id = ?').get(order.id);
  return {
    status: 200,
    body: {
      order: buildOpsSummary(db, fresh),
      account: readAccountView(db, order.buyer_id),
    },
  };
}

export function opsProxyConfirm(ctx) {
  const { db, identity, params, body } = ctx;
  requireRole(identity, 'ops', '仅运营可以代最终确认。');
  const data = requireObject(body, ['reason'], '运营代最终确认');
  const reason = requireText(data.reason, '代确认原因', { min: 1, max: 300 });
  const order = db.prepare('SELECT * FROM orders WHERE order_no = ?').get(params.orderNo);
  if (!order) throw notFound('订单不存在。');
  if (order.status === 'COMPLETED') {
    return {
      status: 200,
      body: {
        order: buildOpsSummary(db, order),
        account: readAccountView(db, order.buyer_id),
        duplicate: true,
      },
    };
  }
  if (order.status !== 'PENDING_SELLER_CONFIRM') {
    throw stateConflict('只有待卖家确认的订单可以代最终确认。', { status: order.status });
  }
  const versionRow = db
    .prepare('SELECT * FROM delivery_versions WHERE order_id = ? AND version = ?')
    .get(order.id, order.latest_version);
  if (!versionRow || versionRow.version !== order.buyer_confirmed_version) {
    throw stateConflict('最新交割版本与买家确认版本不一致，不能代最终确认。', {
      latestVersion: order.latest_version,
      buyerConfirmedVersion: order.buyer_confirmed_version,
    });
  }
  completeOrder(db, ctx, order, versionRow, { proxy: true, reason, identity });
  const fresh = db.prepare('SELECT * FROM orders WHERE id = ?').get(order.id);
  return {
    status: 200,
    body: {
      order: buildOpsSummary(db, fresh),
      account: readAccountView(db, order.buyer_id),
    },
  };
}
