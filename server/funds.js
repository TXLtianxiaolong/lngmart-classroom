import { fields, CatalogError } from './catalog.js';
import { record } from './ledger.js';

export function required(value, label, max = 128) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || value.includes('\0'))
    throw new CatalogError(400, 'INVALID_INPUT', '请填写有效的' + label + '。');
  return value.trim();
}
export function account(db, buyerId) {
  const row = db
    .prepare(
      "SELECT total_fen AS totalFen,reserved_fen AS reservedFen,total_fen-reserved_fen AS availableFen FROM accounts WHERE buyer_id=? AND status='ACTIVE'",
    )
    .get(buyerId);
  if (!row) throw new CatalogError(409, 'ACCOUNT_UNAVAILABLE', '买家账户不可用。');
  return row;
}
export function deposit(db, identity, data) {
  fields(data, ['buyerId', 'paymentNo', 'amountFen']);
  const paymentNo = required(data.paymentNo, '付款单号'),
    buyerId = required(data.buyerId, '买家企业'),
    { amountFen } = data;
  if (!Number.isSafeInteger(amountFen) || amountFen <= 0)
    throw new CatalogError(400, 'INVALID_INPUT', '到账金额须为正整数分。');
  const original = db
    .prepare('SELECT buyer_id,amount_fen FROM deposits WHERE payment_no=?')
    .get(paymentNo);
  if (original) {
    if (original.buyer_id !== buyerId || original.amount_fen !== amountFen)
      throw new CatalogError(
        409,
        'PAYMENT_CONFLICT',
        '付款单号已登记，企业或金额不同，请核对原单。',
      );
  } else {
    if (!Number.isSafeInteger(account(db, buyerId).totalFen + amountFen))
      throw new CatalogError(400, 'INVALID_INPUT', '余额超出有效范围。');
    const now = Date.now();
    db.prepare('INSERT INTO deposits VALUES(?,?,?,?,?)').run(
      paymentNo,
      buyerId,
      amountFen,
      identity.id,
      now,
    );
    db.prepare('UPDATE accounts SET total_fen=total_fen+? WHERE buyer_id=?').run(
      amountFen,
      buyerId,
    );
    record(db, buyerId, 'DEPOSIT', paymentNo, amountFen, now);
  }
  return { buyerId, paymentNo, amountFen, account: account(db, buyerId) };
}

export function insufficient(shortfallFen) {
  const error = new CatalogError(
    409,
    'INSUFFICIENT_FUNDS',
    '可用余额不足，还需补款 ' + (shortfallFen / 100).toFixed(2) + ' 元。',
  );
  error.details = { shortfallFen };
  throw error;
}
export function freeze(db, id, buyerId, fen) {
  const { availableFen } = account(db, buyerId);
  if (availableFen < fen) insufficient(fen - availableFen);
  if (
    !db
      .prepare(
        "UPDATE orders SET reserved_fen=? WHERE id=? AND buyer_id=? AND reserved_fen=0 AND estimated_fen=? AND status='PENDING'",
      )
      .run(fen, id, buyerId, fen).changes
  )
    throw new CatalogError(409, 'HOLD_CONFLICT', '冻结记录异常。');
  db.prepare('UPDATE accounts SET reserved_fen=reserved_fen+? WHERE buyer_id=?').run(fen, buyerId);
  record(db, buyerId, 'FREEZE', id, fen);
}
export function release(db, { id, buyerId, reservedFen }, debit = 0) {
  const { availableFen } = account(db, buyerId);
  if (debit - reservedFen > availableFen) insufficient(debit - reservedFen - availableFen);
  if (
    !reservedFen ||
    !db
      .prepare('UPDATE orders SET reserved_fen=0 WHERE id=? AND buyer_id=? AND reserved_fen=?')
      .run(id, buyerId, reservedFen).changes
  )
    throw new CatalogError(409, 'HOLD_CONFLICT', '本单冻结记录异常。');
  db.prepare(
    'UPDATE accounts SET reserved_fen=reserved_fen-?,total_fen=total_fen-? WHERE buyer_id=?',
  ).run(reservedFen, debit, buyerId);
  record(db, buyerId, debit ? 'DEBIT' : 'RELEASE', id, debit || reservedFen);
}
