import { randomUUID } from 'node:crypto';
import { CatalogError, fields } from './catalog.js';
import { purchase, purchaseKeys, reprice } from './pricing.js';
import { fulfill } from './evidence.js';
import { delivery, confirmDelivery } from './settlement.js';
import { freeze, required, release } from './funds.js';

const projection = `SELECT o.id,o.id AS orderNo,o.buyer_id AS buyerId,o.seller_id AS sellerId,
 b.name AS buyerName,s.name AS sellerName,o.source_name AS sourceName,o.delivery_address_name AS deliveryAddressName,
 o.quote_id AS quoteId,o.delivery_address_id AS deliveryAddressId,o.request_id AS requestId,
 o.quantity_kg AS quantityKg,o.arrival_at AS arrivalAt,o.created_at AS createdAt,
 o.factory_fen_per_ton AS factoryFenPerTon,o.freight_fen_per_ton AS freightFenPerTon,
 o.delivered_fen_per_ton AS deliveredFenPerTon,o.settlement_basis AS settlementBasis,
 o.estimated_fen AS estimatedFen,o.reserved_fen AS reservedFen,o.status,o.closed_at AS closedAt,o.closed_by AS closedBy,o.close_reason AS closeReason
 FROM orders o JOIN buyers b ON b.id=o.buyer_id JOIN sellers s ON s.id=o.seller_id`;
export function orders(db, identity, id) {
  const owner = identity.role === 'buyer' ? 'o.buyer_id' : 'o.seller_id';
  const rows = db
    .prepare(projection + ' WHERE ' + owner + '=? AND (? IS NULL OR o.id=?) ORDER BY o.rowid DESC')
    .all(identity.subjectId, id ?? null, id ?? null);
  if (id && !rows.length) throw new CatalogError(404, 'NOT_FOUND', '订单不存在或无权访问。');
  return rows.map((row) => {
    if (identity.role !== 'buyer') delete row.requestId;
    return delivery(db, row);
  });
}
export function createOrder(db, identity, input) {
  const data = purchase(input),
    buyerId = identity.subjectId;
  const old = db
    .prepare(projection + ' WHERE o.buyer_id=? AND o.request_id=?')
    .get(buyerId, data.requestId);
  if (old) {
    if (purchaseKeys.some((k) => data[k] !== old[k]))
      throw new CatalogError(409, 'REQUEST_CONFLICT', '该采购请求已有不同内容，请核对订单。');
    return old.id;
  }
  const price = reprice(db, buyerId, data);
  const details = db
    .prepare(
      `SELECT c.seller_id,c.settlement_basis,a.name FROM contracts c JOIN delivery_addresses a ON a.buyer_id=c.buyer_id WHERE c.buyer_id=? AND a.id=?`,
    )
    .get(buyerId, data.deliveryAddressId);
  if (!details.settlement_basis)
    throw new CatalogError(409, 'BASIS_MISSING', '合同尚未约定计量方式。');
  const id = randomUUID();
  db.prepare(
    `INSERT INTO orders(id,buyer_id,seller_id,request_id,quote_id,delivery_address_id,source_name,delivery_address_name,created_at,arrival_at,quantity_kg,factory_fen_per_ton,freight_fen_per_ton,delivered_fen_per_ton,settlement_basis,estimated_fen)
 VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    id,
    buyerId,
    details.seller_id,
    data.requestId,
    data.quoteId,
    data.deliveryAddressId,
    price.sourceName,
    details.name,
    Date.now(),
    data.arrivalAt,
    data.quantityKg,
    price.factoryFenPerTon,
    price.freightFenPerTon,
    price.deliveredFenPerTon,
    details.settlement_basis,
    price.estimatedFen,
  );
  freeze(db, id, buyerId, price.estimatedFen);
  return id;
}
export function transition(db, order, from, to) {
  if (
    !db.prepare('UPDATE orders SET status=? WHERE id=? AND status=?').run(to, order.id, from)
      .changes
  ) {
    const error = new CatalogError(409, 'STATUS_CONFLICT', '订单状态已变化，请刷新后重试。');
    error.details = { currentStatus: order.status };
    throw error;
  }
}
export function advance(db, identity, order, action, data) {
  if (action === 'cancel' || action === 'reject') {
    fields(data, ['reason']);
    const reason = required(data.reason, '终止原因', 500);
    transition(db, order, 'PENDING', action === 'cancel' ? 'CANCELLED' : 'REJECTED');
    db.prepare('UPDATE orders SET closed_at=?,closed_by=?,close_reason=? WHERE id=?').run(
      Date.now(),
      identity.id,
      reason,
      order.id,
    );
    release(db, order);
    return;
  }
  if (action === 'fulfill') {
    transition(db, order, 'DELIVERING', 'PENDING_BUYER');
    return fulfill(db, identity, order, data);
  }
  if (!['accept', 'start'].includes(action))
    return confirmDelivery(db, identity, order, action, data, transition);
  fields(data, []);
  if (action === 'accept') transition(db, order, 'PENDING', 'ACCEPTED');
  else transition(db, order, 'ACCEPTED', 'DELIVERING');
}
