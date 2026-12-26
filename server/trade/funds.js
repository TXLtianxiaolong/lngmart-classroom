import { check, positive, required, loadOrder, saveOrder, roleOnly } from './common.js';
function account(db, id) {
  const a = db
    .prepare(
      "SELECT total_fen AS total,reserved_fen AS held FROM accounts WHERE buyer_id=? AND status='ACTIVE'",
    )
    .get(id);
  check(a, '企业账户不可用。');
  return a;
}
function adjust(db, id, totalDelta, heldDelta) {
  const { total, held } = account(db, id);
  const totalAfter = BigInt(total) + BigInt(totalDelta);
  const heldAfter = BigInt(held) + BigInt(heldDelta);
  const max = BigInt(Number.MAX_SAFE_INTEGER);
  check(
    totalAfter >= 0n && totalAfter <= max && heldAfter >= 0n && heldAfter <= max,
    '账户金额超出范围。',
  );
  check(totalAfter >= heldAfter, '可用余额不足，请核实到账后重试。');
  db.prepare('UPDATE accounts SET total_fen=?,reserved_fen=? WHERE buyer_id=?').run(
    Number(totalAfter),
    Number(heldAfter),
    id,
  );
}
function entry(db, buyer, order, kind, value, payment = null) {
  db.prepare(
    'INSERT INTO trade_ledger(buyer,order_id,payment,kind,amount,created) VALUES (?,?,?,?,?,?)',
  ).run(buyer, order, payment, kind, value, new Date().toISOString());
}
export function reserve(db, o) {
  adjust(db, o.buyerId, 0, o.reservedFen);
  entry(db, o.buyerId, o.orderNo, 'RESERVE', o.reservedFen);
}
export function gap(db, o) {
  const { total, held } = account(db, o.buyerId);
  const missing = BigInt(o.settlementFen) - BigInt(o.reservedFen) - (BigInt(total) - BigInt(held));
  return missing > 0n ? Number(missing) : 0;
}
export function release(db, o, settle) {
  if (settle && gap(db, o) > 0) {
    o.status = 'AWAITING_FUNDS';
    return;
  }
  adjust(db, o.buyerId, settle ? -o.settlementFen : 0, -o.reservedFen);
  entry(db, o.buyerId, o.orderNo, 'RELEASE', o.reservedFen);
  if (settle) entry(db, o.buyerId, o.orderNo, 'DEBIT', o.settlementFen);
  o.reservedFen = 0;
  o.status = settle ? 'COMPLETED' : 'CLOSED';
}
export function deposit(db, user, b) {
  roleOnly(user, 'ops');
  const amountFen = positive(b.amountFen),
    paymentNo = required(b.paymentNo),
    buyerId = required(b.buyerId);
  const orderNo = b.orderNo == null || b.orderNo === '' ? null : required(b.orderNo);
  const prior = db
    .prepare("SELECT * FROM trade_ledger WHERE payment=? AND kind='DEPOSIT'")
    .get(paymentNo);
  if (prior) {
    check(
      prior.buyer === buyerId && prior.amount === amountFen && prior.order_id === orderNo,
      '该付款单已入账，企业、金额或关联订单不同。',
      409,
    );
  } else {
    if (orderNo) {
      const o = loadOrder(db, orderNo, user);
      check(
        o.buyerId === buyerId && o.status === 'AWAITING_FUNDS' && amountFen <= gap(db, o),
        '请核对待补款订单、企业和剩余缺口。',
        409,
      );
      check(
        Number.isSafeInteger(o.reservedFen + amountFen),
        '本单冻结金额超出可用范围，请核对付款金额。',
      );
      o.reservedFen += amountFen;
      saveOrder(db, o);
    }
    adjust(db, buyerId, amountFen, orderNo ? amountFen : 0);
    entry(db, buyerId, orderNo, 'DEPOSIT', amountFen, paymentNo);
    if (orderNo) entry(db, buyerId, orderNo, 'SUPPLEMENT', amountFen, paymentNo);
  }
  const { total, held } = account(db, buyerId);
  const entries = db
    .prepare(
      `SELECT l.buyer buyerId,b.name buyerName,l.order_id orderNo,l.payment paymentNo,l.kind type,l.amount amountFen,l.created createdAt
 FROM trade_ledger l JOIN buyers b ON l.buyer=b.id
 WHERE l.payment=? AND l.buyer=? AND l.kind IN ('DEPOSIT','SUPPLEMENT') ORDER BY l.id`,
    )
    .all(paymentNo, buyerId)
    .map((row) => ({ ...row }));
  return {
    buyerId,
    paymentNo,
    amountFen,
    orderNo,
    duplicate: Boolean(prior),
    totalFen: total,
    reservedFen: held,
    availableFen: total - held,
    entries,
  };
}
export function ledger(db, user, q) {
  roleOnly(user, 'ops');
  const payment = q.get('paymentNo') || null,
    order = q.get('orderNo') || null;
  return db
    .prepare(
      `SELECT l.buyer buyerId,b.name buyerName,l.order_id orderNo,l.payment paymentNo,l.kind type,l.amount amountFen,l.created createdAt
 FROM trade_ledger l JOIN buyers b ON l.buyer=b.id
 WHERE (? IS NULL OR payment=?) AND (? IS NULL OR order_id=?) ORDER BY l.id DESC`,
    )
    .all(payment, payment, order, order);
}
