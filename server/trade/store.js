import { ensure, notFound } from './core.js';

export function getOrder(db, id) {
  const row = db.prepare('SELECT document FROM orders WHERE id=?').get(id);
  if (!row) notFound();
  return JSON.parse(row.document);
}
export function ownedOrder({ db, identity }, id) {
  const order = getOrder(db, id);
  if (
    !['buyer', 'seller'].includes(identity.role) ||
    order[identity.role + 'Id'] !== identity.subjectId
  )
    notFound();
  return order;
}
export function saveOrder({ db, identity, now }, order, action, reason = '') {
  const previous = order.version;
  order.version++;
  order.updatedAt = now;
  order.events.push({
    action,
    at: now,
    role: identity.role,
    actorId: identity.id,
    reason: typeof reason === 'string' && identity.role !== 'ops' ? reason.slice(0, 500) : '',
  });
  const document = JSON.stringify(order);
  if (previous === 0) {
    db.prepare(
      'INSERT INTO orders(id,buyer_id,seller_id,status,version,created_at,updated_at,document) VALUES (?,?,?,?,?,?,?,?)',
    ).run(order.id, order.buyerId, order.sellerId, order.status, order.version, now, now, document);
  } else {
    const result = db
      .prepare(
        'UPDATE orders SET status=?,version=?,updated_at=?,document=? WHERE id=? AND version=?',
      )
      .run(order.status, order.version, now, document, order.id, previous);
    ensure(result.changes === 1, 409, 'STALE', '订单已更新，请刷新后核对。');
  }
}
