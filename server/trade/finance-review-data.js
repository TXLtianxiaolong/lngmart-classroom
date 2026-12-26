import { ensure } from './core.js';
import { account, held } from './finance-book.js';
import { settlementBasis } from './settlement.js';
import { getOrder } from './store.js';

const reviewQuery = `
  SELECT id, buyer_id AS buyerId, deposit_id AS depositId, reason, status,
    created_at AS createdAt, created_by AS createdBy, version, verification, resolution
  FROM fund_reviews`;

function decode(row) {
  ensure(row, 404, 'NO_REVIEW', '未找到该核实记录。');
  return {
    ...row,
    verification: JSON.parse(row.verification),
    resolution: JSON.parse(row.resolution),
  };
}

export function getReview(db, id) {
  return decode(db.prepare(reviewQuery + ' WHERE id = ?').get(id));
}

export function reviewForDeposit(db, depositId) {
  const row = db.prepare(reviewQuery + ' WHERE deposit_id = ?').get(depositId);
  return row ? opsReview(db, decode(row)) : null;
}

export function forOrder(db, order) {
  const row = db
    .prepare(
      reviewQuery +
        `
    WHERE buyer_id = ? AND status = 'VERIFIED' AND json_extract(verification, '$.orderId') = ?
    ORDER BY rowid DESC LIMIT 1`,
    )
    .get(order.buyerId, order.id);
  return row ? decode(row) : null;
}

export function otherRestrictions(db, review) {
  return !!db
    .prepare("SELECT 1 FROM fund_reviews WHERE buyer_id = ? AND status <> 'CLOSED' AND id <> ?")
    .get(review.buyerId, review.id);
}

// 即使余额恰好又回到核实时的数值，期间发生的新交易仍使原核实结果过期。
export function lastEntry(db, buyerId) {
  return db.prepare('SELECT max(id) AS id FROM ledger_entries WHERE buyer_id = ?').get(buyerId).id;
}

export function stale(db, review, order) {
  const v = review.verification;
  if (!v || review.status !== 'VERIFIED') return false;
  const balance = account(db, review.buyerId);
  return (
    balance.totalFen !== v.totalFen ||
    balance.reservedFen !== v.reservedFen ||
    lastEntry(db, review.buyerId) !== v.ledgerId ||
    !!(v.orderId && (order ?? getOrder(db, v.orderId)).version !== v.orderVersion)
  );
}

export function affected(db, buyerId) {
  const rows = db
    .prepare(
      `
    SELECT document FROM orders WHERE buyer_id = ? AND status NOT IN
      ('CANCELLED','REJECTED','EXPIRED','COMPLETED','TERMINATED') ORDER BY created_at DESC`,
    )
    .all(buyerId);
  return rows.map((row) => JSON.parse(row.document));
}

export function opsReview(db, review) {
  const verification = review.verification;
  return {
    ...review,
    verification: verification && { ...verification, stale: stale(db, review) },
    orders: affected(db, review.buyerId).map((order) => {
      const basis = settlementBasis(order);
      return {
        id: order.id,
        status: order.status,
        heldFen: held(db, order.id),
        eligible: order.status === 'ISSUE' && !!basis,
        payableFen: basis?.amountFen ?? null,
      };
    }),
  };
}
