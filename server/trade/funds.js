import { ensure, newId, positive, requiredText } from './core.js';
import {
  account,
  depositAt,
  entry,
  entryQuery,
  opsRoute,
  repostEntry,
  restricted,
  reverseEntry,
  writeBalance,
} from './finance-book.js';
import { reviewForDeposit } from './finance-review-data.js';

export { account, held, restricted, freeze, release, settle, adjust } from './finance-book.js';

function depositInfo(db, id) {
  const deposit = depositAt(db, id);
  return {
    ...deposit,
    history: db
      .prepare(
        entryQuery +
          " WHERE e.payment_no = ? AND e.type IN ('DEPOSIT','REVERSE','REPOST') ORDER BY e.id",
      )
      .all(deposit.paymentNo),
    review: reviewForDeposit(db, id),
  };
}

function deposits({ db, query }) {
  const paymentNo = query.get('paymentNo')?.trim() || null;
  const buyerId = query.get('buyerId')?.trim() || null;
  const rows = db
    .prepare(
      `
    SELECT id FROM deposits WHERE (? IS NULL OR payment_no = ?) AND (? IS NULL OR buyer_id = ?)
    ORDER BY rowid DESC`,
    )
    .all(paymentNo, paymentNo, buyerId, buyerId);
  return { deposits: rows.map((row) => depositInfo(db, row.id)) };
}

function deposit(ctx) {
  const { db, body, now, identity } = ctx;
  ensure(
    !['totalFen', 'reservedFen', 'availableFen', 'balanceFen'].some((key) =>
      Object.hasOwn(body, key),
    ),
    400,
    'INVALID_INPUT',
    '请只填写实际到账金额，余额由系统计算。',
  );
  const buyerId = requiredText(body.buyerId, '买家企业');
  const paymentNo = requiredText(body.paymentNo, '付款单号', 80);
  const amountFen = positive(body.amountFen, '到账金额（分）');
  const duplicate = db.prepare('SELECT id FROM deposits WHERE payment_no = ?').get(paymentNo);
  if (duplicate) {
    const existing = depositAt(db, duplicate.id);
    ensure(
      existing.amountFen === amountFen &&
        existing.buyerId === buyerId &&
        existing.status === 'POSTED',
      409,
      'PAYMENT_CONFLICT',
      '付款单号已登记，请核对原单，不要重复登记。',
    );
    return depositInfo(db, existing.id);
  }
  const balance = account(db, buyerId);
  const id = newId('DP');
  db.prepare(
    "INSERT INTO deposits(id,buyer_id,payment_no,amount_fen,status,created_at,created_by) VALUES(?,?,?,?,'POSTED',?,?)",
  ).run(id, buyerId, paymentNo, amountFen, now, identity.id);
  writeBalance(db, buyerId, balance.totalFen + amountFen, balance.reservedFen);
  entry(ctx, buyerId, 'DEPOSIT', amountFen, 0, { paymentNo });
  return depositInfo(db, id);
}

function reverse(ctx) {
  const { db, params, body } = ctx;
  const original = depositAt(db, params[0]);
  const reason = requiredText(body.reason, '冲正原因');
  const balance = account(db, original.buyerId);
  // 后续补款不能证明原错款未被使用。冻结、已消费或占用来源无法排除时先按原单核实。
  const used = db
    .prepare(
      `
    SELECT 1 FROM ledger_entries
    WHERE buyer_id = ? AND id > (SELECT id FROM ledger_entries WHERE payment_no = ? AND type='DEPOSIT')
      AND (reserved_delta_fen > 0 OR type IN ('DEBIT','ADJUSTMENT')) LIMIT 1`,
    )
    .get(original.buyerId, original.paymentNo);
  ensure(
    !used &&
      !balance.reservedFen &&
      balance.availableFen >= original.amountFen &&
      !restricted(db, original.buyerId),
    409,
    'REVIEW_REQUIRED',
    '无法排除原款已占用，请登记资金核实并保留原冻结。',
  );
  reverseEntry(ctx, original, reason);
  writeBalance(db, original.buyerId, balance.totalFen - original.amountFen, balance.reservedFen);
  return depositInfo(db, original.id);
}

function repost(ctx) {
  const { db, params, body } = ctx;
  const original = depositAt(db, params[0]);
  const amountFen = positive(body.amountFen, '重新登记金额（分）');
  const balance = account(db, original.buyerId);
  repostEntry(ctx, original, amountFen);
  writeBalance(db, original.buyerId, balance.totalFen + amountFen, balance.reservedFen);
  return depositInfo(db, original.id);
}

export const routes = [
  opsRoute('GET', /^\/deposits$/, deposits),
  opsRoute('POST', /^\/deposits$/, deposit),
  opsRoute('POST', /^\/deposits\/([a-zA-Z0-9_-]+)\/reverse$/, reverse),
  opsRoute('POST', /^\/deposits\/([a-zA-Z0-9_-]+)\/repost$/, repost),
];
