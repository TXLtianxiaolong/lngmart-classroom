import { ensure, newId, requiredText } from './core.js';
import { bindEvidence } from './evidence.js';
import { account, adjust, money, restricted } from './finance-book.js';
import { nonnegative } from './settlement.js';

export function adjustmentActions(order, role) {
  const item = order.adjustments?.at(-1);
  if (!item || item.status === 'DONE') return ['adjustments'];
  if (item.status === 'RETURNED') return role === item.role ? ['resubmit-adjustment'] : [];
  const actions = ['return-adjustment'];
  if (!item.approvals.includes(role)) actions.unshift('approve-adjustment');
  return actions;
}

// 发生原始扣款差错时应付与实付可能不同。只计实际入账的本单扣款、补扣及退回。
export function paidToDate(db, order) {
  const rows = db
    .prepare(
      `
    SELECT total_delta_fen FROM ledger_entries
    WHERE order_id=? AND buyer_id=? AND type IN ('DEBIT', 'ADJUSTMENT', 'REFUND')
    ORDER BY id
  `,
    )
    .all(order.id, order.buyerId);
  return rows.reduce((paid, row) => money(paid - row.total_delta_fen), 0);
}

function proposal(ctx, order) {
  const paidFen = paidToDate(ctx.db, order);
  ensure(paidFen >= 0, 409, 'INVALID_BALANCE', '实付记录异常，请联系运营核对。');
  const correctFen = nonnegative(ctx.body.correctFen, '正确应付总额（分）');
  return {
    status: 'PENDING',
    paidFen,
    correctFen,
    deltaFen: correctFen - paidFen,
    reason: requiredText(ctx.body.reason, '调整原因'),
    evidenceId: bindEvidence(ctx, order, 'adjustment'),
    approvals: [],
    signatures: [],
    at: ctx.now,
  };
}

function create(ctx, order) {
  const item = {
    ...proposal(ctx, order),
    role: ctx.identity.role,
    id: newId('ADJ'),
    version: 1,
    versions: [],
  };
  ctx.db
    .prepare(
      'INSERT INTO adjustments(id,order_id,status,version,paid_fen,correct_fen) VALUES (?,?,?,?,?,?)',
    )
    .run(item.id, order.id, item.status, item.version, item.paidFen, item.correctFen);
  (order.adjustments ??= []).push(item);
}

function confirm(ctx, order, item) {
  const { identity, db, now } = ctx;
  const delta = item.deltaFen;
  const blocked =
    delta > 0 && (restricted(db, order.buyerId) || account(db, order.buyerId).availableFen < delta);
  ensure(paidToDate(db, order) === item.paidFen, 409, 'STALE', '原单累计实付已变更，请重新核实。');
  item.approvals.push(identity.role);
  item.signatures.push({ role: identity.role, actorId: identity.id, at: now });
  if (blocked) {
    // 不允许充值或解除限制后仅凭旧签名补扣。留下复核记录，双方须重新确认。
    (item.attempts ??= []).push({ at: now, signatures: item.signatures });
    item.approvals = [];
    item.signatures = [];
    item.retryRequired = true;
    return;
  }
  item.retryRequired = false;
  if (item.approvals.length < 2) return;
  adjust(ctx, order, item.id, delta);
  item.status = 'DONE';
  item.settledAt = now;
}

export function applyAdjustment(ctx, order) {
  if (ctx.action === 'adjustments') return create(ctx, order);
  let item = order.adjustments.at(-1);
  ensure(ctx.body.adjustmentId === item.id, 409, 'STALE', '调整单已变更，请刷新后重试。');
  if (ctx.action === 'return-adjustment') {
    item.status = 'RETURNED';
    item.returnReason = requiredText(ctx.body.reason, '退回原因');
    item.returnedAt = ctx.now;
  } else if (ctx.action === 'resubmit-adjustment') {
    const { versions, ...previous } = item;
    item = {
      ...proposal(ctx, order),
      role: item.role,
      id: item.id,
      version: item.version + 1,
      versions: [...versions, previous],
    };
    order.adjustments[order.adjustments.length - 1] = item;
  } else {
    confirm(ctx, order, item);
  }
  const result = ctx.db
    .prepare(
      "UPDATE adjustments SET status=?,version=?,correct_fen=?,settled_at=? WHERE id=? AND order_id=? AND status<>'DONE'",
    )
    .run(item.status, item.version, item.correctFen, item.settledAt ?? null, item.id, order.id);
  ensure(result.changes === 1, 409, 'STALE', '该调整单已处理，请刷新核对。');
}
