import { ensure, newId, notFound, positive, requiredText } from './core.js';
import {
  account,
  depositAt,
  entry,
  held,
  money,
  opsRoute,
  releaseEntry,
  repostEntry,
  reverseEntry,
  writeBalance,
} from './finance-book.js';
import {
  affected,
  forOrder,
  getReview,
  lastEntry,
  opsReview,
  otherRestrictions,
  stale,
} from './finance-review-data.js';
import { pauseForReview } from './fulfillment.js';
import { recordBuyerConfirmation, recordSettlement, settlementBasis } from './settlement.js';
import { getOrder, saveOrder } from './store.js';

function audit(ctx, review) {
  const detail = {
    reason: review.reason,
    verification: review.verification,
    resolution: review.resolution,
  };
  ctx.db
    .prepare(
      `INSERT INTO fund_review_events
    (review_id,version,status,detail,created_at,created_by) VALUES(?,?,?,?,?,?)`,
    )
    .run(
      review.id,
      review.version,
      review.status,
      JSON.stringify(detail),
      ctx.now,
      ctx.identity.id,
    );
}

function saveReview(ctx, review, status) {
  const result = ctx.db
    .prepare(
      `UPDATE fund_reviews
    SET status=?, version=version+1, verification=?, resolution=?
    WHERE id=? AND version=?`,
    )
    .run(
      status,
      JSON.stringify(review.verification),
      JSON.stringify(review.resolution),
      review.id,
      review.version,
    );
  ensure(result.changes === 1, 409, 'STALE', '核实记录已更新，请刷新核对。');
  review.version++;
  review.status = status;
  audit(ctx, review);
}

function list({ db }) {
  const rows = db.prepare('SELECT id FROM fund_reviews ORDER BY rowid DESC').all();
  return { reviews: rows.map((row) => opsReview(db, getReview(db, row.id))) };
}

function restrict(ctx) {
  const { db, body, identity, now } = ctx;
  const deposit = depositAt(db, requiredText(body.depositId, '付款单'));
  const { buyerId } = deposit;
  account(db, buyerId);
  const reason = requiredText(body.reason, '核实原因');
  const exists = db.prepare('SELECT 1 FROM fund_reviews WHERE deposit_id=?').get(deposit.id);
  ensure(
    !exists && deposit.status === 'POSTED',
    409,
    'REVIEW_EXISTS',
    '原付款单已处理，请在原记录中继续。',
  );
  const id = newId('FR');
  db.prepare(
    `INSERT INTO fund_reviews
    (id,deposit_id,buyer_id,status,reason,created_at,created_by)
    VALUES(?,?,?,'OPEN',?,?,?)`,
  ).run(id, deposit.id, buyerId, reason, now, identity.id);
  const review = getReview(db, id);
  audit(ctx, review);
  // 未装货仍可按规则取消、拒单、超时关闭。已完成订单只留账务线索。
  for (const order of affected(db, buyerId)) {
    if (!['PENDING', 'ACCEPTED', 'CANCELLING'].includes(order.status)) pauseForReview(ctx, order);
    saveOrder(ctx, order, 'restrict');
  }
  return opsReview(db, review);
}

function checkVersion(ctx, allowed) {
  const review = getReview(ctx.db, ctx.params[0]);
  ensure(
    review.version === ctx.body.expectedVersion && allowed.includes(review.status),
    409,
    'STALE',
    '核实进度已变化，请刷新后继续。',
  );
  return review;
}

// 真实总余额只改正原付款单一次。其他已生效的到账、调整和扣款已经包含在余额中。
function calculate(db, review, actualFen, order) {
  const { buyerId } = review;
  const deposit = depositAt(db, review.depositId);
  ensure(
    deposit.status === 'POSTED' && deposit.buyerId === buyerId,
    409,
    'STALE',
    '请重新核实原付款单。',
  );
  const { totalFen, reservedFen } = account(db, buyerId);
  const realTotalFen = money(totalFen - deposit.amountFen + actualFen);
  const data = {
    actualFen,
    totalFen,
    realTotalFen,
    reservedFen,
    otherHeldFen: reservedFen,
    ledgerId: lastEntry(db, buyerId),
    shortfallFen: 0,
  };
  if (realTotalFen >= reservedFen) return { ...data, mode: 'KEEP' };
  if (!order) return { ...data, mode: 'WAIT', shortfallFen: money(reservedFen - realTotalFen) };
  if (order.buyerId !== buyerId) notFound();
  ensure(
    !otherRestrictions(db, review),
    409,
    'OTHER_RESTRICTIONS',
    '本企业仍有其他事项待核实，暂不能同时结清。',
  );
  const basis = settlementBasis(order);
  ensure(
    order.status === 'ISSUE' && basis,
    409,
    'NOT_ELIGIBLE',
    '请先核实交货资料、争议或费用方案。',
  );
  const heldFen = held(db, order.id);
  ensure(heldFen > 0 && heldFen <= reservedFen, 409, 'HOLD_CONFLICT', '请核对本单冻结记录。');
  const otherHeldFen = reservedFen - heldFen;
  const shortfallFen = money(Math.max(0, basis.amountFen - (realTotalFen - otherHeldFen)));
  return {
    ...data,
    otherHeldFen,
    heldFen,
    shortfallFen,
    orderId: order.id,
    orderVersion: order.version,
    kind: basis.kind,
    version: basis.version,
    payableFen: basis.amountFen,
    mode: shortfallFen ? 'SHORT' : 'COMBINED',
  };
}

function verify(ctx) {
  const { db, body } = ctx;
  const review = checkVersion(ctx, ['OPEN', 'VERIFIED']);
  const reason = requiredText(body.reason, '实际到账核实依据');
  const actualFen = positive(body.actualFen, '实际到账金额（分）');
  const order = body.orderId ? getOrder(db, requiredText(body.orderId, '订单号')) : null;
  if (order && order.buyerId !== review.buyerId) notFound();
  const data = calculate(db, review, actualFen, order);
  if (data.orderId) {
    saveOrder(ctx, order, 'verify-funds');
    data.orderVersion = order.version;
  }
  review.verification = { ...data, reason, by: ctx.identity.id, at: ctx.now };
  saveReview(ctx, review, 'VERIFIED');
  return opsReview(db, review);
}

function assertCurrent(db, review, order) {
  const v = review.verification;
  ensure(!stale(db, review, order), 409, 'STALE', '核实依据已变化，请重新核实。');
  const current = calculate(db, review, v.actualFen, order);
  for (const key of [
    'mode',
    'orderId',
    'kind',
    'version',
    'realTotalFen',
    'otherHeldFen',
    'payableFen',
  ]) {
    ensure(current[key] === v[key], 409, 'STALE', '核实依据已变化，请重新核实。');
  }
}

function correctEntries(ctx, review, refs) {
  const deposit = depositAt(ctx.db, review.depositId);
  const link = { reviewId: review.id, ...refs };
  reverseEntry(ctx, deposit, review.reason, link);
  repostEntry(ctx, deposit, review.verification.actualFen, link);
  return deposit.paymentNo;
}

function correct(ctx) {
  const review = checkVersion(ctx, ['VERIFIED']);
  const v = review.verification;
  ensure(
    v.mode === 'KEEP',
    409,
    'NOT_COVERED',
    '无法保留全部冻结，请按真实缺口或本单结算依据重新核实。',
  );
  assertCurrent(ctx.db, review);
  correctEntries(ctx, review);
  writeBalance(ctx.db, review.buyerId, v.realTotalFen, v.reservedFen);
  saveReview(ctx, review, 'CORRECTED');
  return opsReview(ctx.db, review);
}

function close(ctx) {
  const { db } = ctx;
  const review = checkVersion(ctx, ['CORRECTED']);
  const reason = requiredText(ctx.body.reason, '复核解除依据');
  const deposit = depositAt(db, review.depositId);
  const { availableFen } = account(db, review.buyerId);
  const check = db
    .prepare(
      `
    SELECT COUNT(*) AS n,SUM(total_delta_fen) AS netFen FROM ledger_entries
      WHERE payment_no=? AND buyer_id=? AND type IN ('DEPOSIT','REVERSE','REPOST')`,
    )
    .get(deposit.paymentNo, review.buyerId);
  ensure(
    check.n === 3 &&
      deposit.status === 'REPOSTED' &&
      check.netFen === review.verification.actualFen &&
      check.netFen === deposit.netFen &&
      availableFen >= 0,
    409,
    'NOT_RECONCILED',
    '账实尚未核对一致，请保留限制。',
  );
  review.resolution = { reason, by: ctx.identity.id, at: ctx.now };
  saveReview(ctx, review, 'CLOSED');
  // 解除只撤去本项限制。履约异常仍须由双方核实并主动恢复。
  for (const order of affected(db, review.buyerId)) saveOrder(ctx, order, 'close-review');
  return opsReview(db, review);
}

export function reviewView(ctx, order) {
  if (order.status !== 'ISSUE') return null;
  const review = forOrder(ctx.db, order);
  if (!review) return null;
  const v = review.verification;
  return {
    kind: v.kind,
    version: v.version,
    amountFen: v.payableFen,
    stale: stale(ctx.db, review, order) || otherRestrictions(ctx.db, review),
    buyerConfirmedAt: v.buyerConfirmedAt,
    ...(ctx.identity.role === 'buyer' ? { shortfallFen: v.shortfallFen } : {}),
  };
}

const approve = 'approve-reviewed-amount';
const confirm = 'confirm-reviewed-settlement';

export function reviewActions(ctx, order) {
  if (order.status !== 'ISSUE') return [];
  const review = forOrder(ctx.db, order);
  if (
    !review ||
    review.verification.mode !== 'COMBINED' ||
    stale(ctx.db, review, order) ||
    otherRestrictions(ctx.db, review) ||
    !settlementBasis(order)
  )
    return [];
  if (!review.verification.buyerConfirmedAt) return ctx.identity.role === 'buyer' ? [approve] : [];
  return ctx.identity.role === 'seller' ? [confirm] : [];
}

export function applyReview(ctx, order) {
  const { db, identity, action, now } = ctx;
  ensure(reviewActions(ctx, order).includes(action), 409, 'STALE', '请核对最新处理进度。');
  const review = forOrder(db, order);
  assertCurrent(db, review, order);
  const v = review.verification;
  const basis = settlementBasis(order);
  if (action === approve) {
    recordBuyerConfirmation(ctx, order, basis);
    v.buyerConfirmedAt = now;
    v.buyerActor = identity.id;
    // 外层订单守卫在本次操作完成后统一推进一个版本。
    v.orderVersion = order.version + 1;
    saveReview(ctx, review, 'VERIFIED');
    return;
  }
  ensure(
    order.buyerConfirmation?.actorId === v.buyerActor &&
      order.buyerConfirmedAt === v.buyerConfirmedAt,
    409,
    'STALE',
    '请重新核实买家确认版本。',
  );

  // 不逐笔改账户。单独冲正的中间余额可能低于之前的冻结总额。
  // 最终余额满足约束后一次写入，流水保留四项各自的金额和关联号。
  const paymentNo = correctEntries(ctx, review, { orderId: order.id });
  const refs = { paymentNo, reviewId: review.id, orderId: order.id };
  releaseEntry(ctx, order, refs);
  if (basis.amountFen) entry(ctx, review.buyerId, 'DEBIT', -basis.amountFen, 0, refs);
  writeBalance(db, review.buyerId, v.realTotalFen - basis.amountFen, v.otherHeldFen);
  recordSettlement(ctx, order, basis);
  v.sellerConfirmedAt = now;
  v.sellerActor = identity.id;
  saveReview(ctx, review, 'CORRECTED');
}

export const routes = [
  opsRoute('GET', /^\/fund-reviews$/, list),
  opsRoute('POST', /^\/fund-reviews$/, restrict),
  opsRoute('POST', /^\/fund-reviews\/([a-zA-Z0-9_-]+)\/verify$/, verify),
  opsRoute('POST', /^\/fund-reviews\/([a-zA-Z0-9_-]+)\/correct$/, correct),
  opsRoute('POST', /^\/fund-reviews\/([a-zA-Z0-9_-]+)\/close$/, close),
];
