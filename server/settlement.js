import { CatalogError, fields } from './catalog.js';
import { account, release, required } from './funds.js';
import { history, optional } from './evidence.js';

export function delivery(db, row) {
  const versions = history(db, row.id),
    last = versions.at(-1),
    evidence = last?.returnedAt ? null : (last ?? null);
  const pause = db
    .prepare('SELECT * FROM pauses WHERE order_id=? ORDER BY round DESC LIMIT 1')
    .get(row.id);
  const paused = Boolean(pause && (!pause.buyer_at || !pause.seller_at));
  const waiting = row.status === 'PENDING_SELLER';
  const locked = db
    .prepare('SELECT payable_fen,settlement_kg FROM settlements WHERE order_id=?')
    .get(row.id);
  const settlementFen = locked?.payable_fen ?? evidence?.settlementFen ?? null;
  const shortfallFen = waiting
    ? Math.max(0, settlementFen - row.reservedFen - account(db, row.buyerId).availableFen)
    : 0;
  return {
    ...row,
    history: versions,
    version: last?.version ?? 0,
    evidence,
    settlementFen,
    settlementKg: locked?.settlement_kg ?? evidence?.settlementKg ?? null,
    paused,
    pauseRound: pause?.round ?? 0,
    pauseReason: pause?.reason ?? null,
    buyerResumed: Boolean(pause?.buyer_at),
    sellerResumed: Boolean(pause?.seller_at),
    shortfallFen,
    canConfirm: waiting && !paused && !shortfallFen,
  };
}

function stale() {
  throw new CatalogError(409, 'STALE', '订单状态、暂停轮次或凭证版本已变化，请刷新。');
}
export function confirmDelivery(db, identity, order, action, data, transition) {
  const keys = ['version', 'pauseRound', 'status'];
  fields(data, ['return-evidence', 'pause'].includes(action) ? [...keys, 'reason'] : keys);
  if (
    keys.some((k) => order[k] !== data[k]) ||
    !['PENDING_BUYER', 'PENDING_SELLER'].includes(order.status) ||
    !order.evidence
  )
    stale();
  const { id, version, pauseRound } = order,
    now = Date.now();
  if (action === 'resume') {
    if (!order.paused) stale();
    const column = identity.role === 'buyer' ? 'buyer_at' : 'seller_at';
    db.prepare(
      'UPDATE pauses SET ' + column + '=? WHERE order_id=? AND round=? AND ' + column + ' IS NULL',
    ).run(now, id, pauseRound);
    return;
  }
  if (order.paused) throw new CatalogError(409, 'PAUSED', '争议暂停中，请双方确认恢复。');
  if (action === 'pause') {
    db.prepare(
      'INSERT INTO pauses(order_id,round,reason,created_by,created_at) VALUES(?,?,?,?,?)',
    ).run(id, pauseRound + 1, optional(data.reason, '暂停原因'), identity.id, now);
  } else if (action === 'return-evidence') {
    transition(db, order, 'PENDING_BUYER', 'DELIVERING');
    db.prepare(
      'UPDATE evidence SET returned_at=?,returned_by=?,return_reason=? WHERE order_id=? AND version=?',
    ).run(now, identity.id, required(data.reason, '退回原因', 500), id, version);
  } else if (action === 'buyer-confirm') {
    transition(db, order, 'PENDING_BUYER', 'PENDING_SELLER');
    db.prepare(
      'INSERT INTO settlements(order_id,version,settlement_kg,payable_fen,confirmed_by,confirmed_at) VALUES(?,?,?,?,?,?)',
    ).run(id, version, order.settlementKg, order.settlementFen, identity.id, now);
  } else if (action === 'confirm') {
    transition(db, order, 'PENDING_SELLER', 'COMPLETED');
    if (
      !db
        .prepare(
          'UPDATE settlements SET completed_by=?,completed_at=? WHERE order_id=? AND version=? AND completed_at IS NULL',
        )
        .run(identity.id, now, id, version).changes
    )
      stale();
    release(db, order, order.settlementFen);
  } else stale();
}
