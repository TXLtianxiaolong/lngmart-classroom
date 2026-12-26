import { ensure, fail } from './core.js';

// 以下函数共享调用方持有的写事务。资金处理过程中不可另开事务或等待网络。
export function account(db, buyerId) {
  const row = db
    .prepare(
      `
    SELECT id, buyer_id AS buyerId, status, total_fen AS totalFen,
           reserved_fen AS reservedFen, total_fen - reserved_fen AS availableFen
      FROM accounts WHERE buyer_id = ?`,
    )
    .get(buyerId);
  ensure(row, 404, 'NO_ACCOUNT', '该企业没有可用的账户记录。');
  return row;
}

export function held(db, orderId) {
  return (
    db.prepare('SELECT amount_fen FROM order_holds WHERE order_id = ?').get(orderId)?.amount_fen ??
    0
  );
}

export function restricted(db, buyerId) {
  return !!db
    .prepare("SELECT 1 FROM fund_reviews WHERE buyer_id = ? AND status <> 'CLOSED'")
    .get(buyerId);
}

export function opsRoute(method, pattern, handle) {
  return {
    method,
    pattern,
    roles: ['ops'],
    handle(ctx) {
      // 与课堂账户目录一致，仅预置运营组织被授予全部课堂买家的账务范围。
      ensure(
        ctx.identity.role === 'ops' && ctx.identity.subjectId === 'ops-01',
        403,
        'FORBIDDEN',
        '当前身份不能查看或办理此项账务。',
      );
      return handle(ctx);
    },
  };
}

export function money(value) {
  ensure(Number.isSafeInteger(value), 400, 'AMOUNT_RANGE', '金额超出可处理范围。');
  return value;
}

export function writeBalance(db, buyerId, totalFen, reservedFen) {
  // 最低保留额包含旧库期初冻结与当前每张订单的有效冻结。
  // 仅检查非负数不足以防住持有记录和账户聚合数不一致的情况。
  const { minimum } = db
    .prepare(
      `
      SELECT COALESCE((SELECT amount_fen FROM opening_reserves WHERE buyer_id = ?), 0)
        + COALESCE((SELECT SUM(amount_fen) FROM order_holds WHERE buyer_id = ?), 0) AS minimum`,
    )
    .get(buyerId, buyerId);
  ensure(
    money(reservedFen) >= minimum && money(totalFen) >= reservedFen,
    409,
    'BALANCE_CONFLICT',
    '资金与冻结记录不符，请核实账户。',
  );
  db.prepare('UPDATE accounts SET total_fen = ?, reserved_fen = ? WHERE buyer_id = ?').run(
    totalFen,
    reservedFen,
    buyerId,
  );
}

export function entry(ctx, buyerId, type, totalDeltaFen, reservedDeltaFen, refs) {
  const {
    paymentNo = null,
    orderId = null,
    adjustmentId = null,
    reviewId = null,
    reason = null,
  } = refs;
  ctx.db
    .prepare(
      `INSERT INTO ledger_entries
    (buyer_id, type, total_delta_fen, reserved_delta_fen, payment_no, order_id,
      adjustment_id, review_id, reason, created_at, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      buyerId,
      type,
      money(totalDeltaFen),
      money(reservedDeltaFen),
      paymentNo,
      orderId,
      adjustmentId,
      reviewId,
      reason,
      ctx.now,
      ctx.identity.id,
    );
}

export const entryQuery = `
  SELECT e.id, e.buyer_id AS buyerId, b.name AS buyerName, e.type,
    e.total_delta_fen AS totalDeltaFen, e.reserved_delta_fen AS reservedDeltaFen,
    e.total_delta_fen + e.reserved_delta_fen AS amountFen, e.payment_no AS paymentNo,
    e.order_id AS orderId, e.adjustment_id AS adjustmentId, e.review_id AS reviewId,
    e.reason, e.created_at AS createdAt, e.created_by AS createdBy
  FROM ledger_entries e JOIN buyers b ON b.id = e.buyer_id`;

export function depositAt(db, id) {
  const row = db
    .prepare(
      `
    SELECT d.id, d.buyer_id AS buyerId, b.name AS buyerName, d.payment_no AS paymentNo,
      d.amount_fen AS amountFen, d.status, d.created_at AS createdAt, d.created_by AS createdBy,
      CASE WHEN d.status = 'REVERSED' THEN 0
        ELSE COALESCE(d.reposted_fen, d.amount_fen) END AS netFen
    FROM deposits d JOIN buyers b ON b.id = d.buyer_id WHERE d.id = ?`,
    )
    .get(id);
  ensure(row, 404, 'NO_DEPOSIT', '未找到对应的付款单。');
  return row;
}

// 普通冲正与重新登记可分开完成。合并处理复用这两步，但只在最终结果上更新一次账户。
export function reverseEntry(ctx, deposit, reason, refs = {}) {
  const changed = ctx.db
    .prepare("UPDATE deposits SET status = 'REVERSED' WHERE id = ? AND status = 'POSTED'")
    .run(deposit.id);
  ensure(changed.changes === 1, 409, 'NOT_POSTED', '原付款单已处理，请刷新核对。');
  entry(ctx, deposit.buyerId, 'REVERSE', -deposit.amountFen, 0, {
    paymentNo: deposit.paymentNo,
    reason,
    ...refs,
  });
}

export function repostEntry(ctx, deposit, amountFen, refs = {}) {
  const changed = ctx.db
    .prepare(
      "UPDATE deposits SET status = 'REPOSTED', reposted_fen = ? WHERE id = ? AND status = 'REVERSED'",
    )
    .run(amountFen, deposit.id);
  ensure(changed.changes === 1, 409, 'NOT_REVERSED', '请核对已冲正、待重新登记的付款单。');
  entry(ctx, deposit.buyerId, 'REPOST', amountFen, 0, { paymentNo: deposit.paymentNo, ...refs });
}

function requireAvailable(ctx, balance, deltaFen) {
  if (deltaFen <= balance.availableFen) return;
  if (ctx.identity.role === 'seller')
    fail(409, 'INSUFFICIENT_FUNDS', '本单暂时不能确认，请买家核实后重新确认。');
  const yuan = (fen) =>
    Number(BigInt(fen) / 100n).toLocaleString('zh-CN') + '.' + String(fen % 100).padStart(2, '0');
  fail(
    409,
    'INSUFFICIENT_FUNDS',
    '本次需 ' +
      yuan(deltaFen) +
      ' 元，当前可用 ' +
      yuan(balance.availableFen) +
      ' 元，还差 ' +
      yuan(deltaFen - balance.availableFen) +
      ' 元。请到账后重新核对并提交。',
  );
}

function requireUnrestricted(ctx, buyerId) {
  ensure(
    !restricted(ctx.db, buyerId),
    409,
    'FUNDS_RESTRICTED',
    ctx.identity.role === 'seller'
      ? '本单正在核实，请稍后再试。'
      : '账户到账金额正在核实，暂不能新增占用或结算。',
  );
}

export function freeze(ctx, order, deltaFen, type) {
  const { db } = ctx;
  const { buyerId, id } = order;
  const initial = type === 'FREEZE';
  ensure(
    ['FREEZE', 'EXTRA_FREEZE', 'TERMINATION_FREEZE'].includes(type) && money(deltaFen) >= 0,
    400,
    'INVALID_FREEZE',
    '请核对本次冻结金额。',
  );
  requireUnrestricted(ctx, buyerId);
  const balance = account(db, buyerId);
  requireAvailable(ctx, balance, deltaFen);
  const existing = db
    .prepare('SELECT buyer_id, amount_fen FROM order_holds WHERE order_id = ?')
    .get(id);
  ensure(
    initial ? !existing : existing?.buyer_id === buyerId,
    409,
    'HOLD_CONFLICT',
    '请核对本单的冻结记录。',
  );
  if (initial) {
    db.prepare('INSERT INTO order_holds(order_id,buyer_id,amount_fen) VALUES(?,?,?)').run(
      id,
      buyerId,
      deltaFen,
    );
  } else if (deltaFen) {
    db.prepare('UPDATE order_holds SET amount_fen = ? WHERE order_id = ?').run(
      money(existing.amount_fen + deltaFen),
      id,
    );
  }
  if (!deltaFen) return;
  writeBalance(db, buyerId, balance.totalFen, balance.reservedFen + deltaFen);
  entry(ctx, buyerId, type, 0, deltaFen, { orderId: id });
}

// 只释放该订单持有的数额。期初没有对应订单的冻结始终留在原账户。
export function releaseEntry(ctx, order, refs = {}) {
  const row = ctx.db.prepare(`
    UPDATE order_holds SET amount_fen = 0
      WHERE order_id = ? AND buyer_id = ? AND amount_fen > 0`);
  const value = held(ctx.db, order.id);
  if (!value) return 0;
  ensure(
    row.run(order.id, order.buyerId).changes === 1,
    409,
    'HOLD_CONFLICT',
    '无法解除本单冻结，请核实。',
  );
  entry(ctx, order.buyerId, 'RELEASE', 0, -value, { orderId: order.id, ...refs });
  return value;
}

export function release(ctx, order) {
  const balance = account(ctx.db, order.buyerId);
  const value = releaseEntry(ctx, order);
  if (value) writeBalance(ctx.db, order.buyerId, balance.totalFen, balance.reservedFen - value);
}

export function settle(ctx, order, amountFen) {
  requireUnrestricted(ctx, order.buyerId);
  const balance = account(ctx.db, order.buyerId);
  ensure(
    money(amountFen) >= 0 && amountFen <= held(ctx.db, order.id),
    409,
    'HOLD_CONFLICT',
    '本单冻结不足，请重新核实。',
  );
  const value = releaseEntry(ctx, order);
  writeBalance(ctx.db, order.buyerId, balance.totalFen - amountFen, balance.reservedFen - value);
  if (amountFen) entry(ctx, order.buyerId, 'DEBIT', -amountFen, 0, { orderId: order.id });
}

export function adjust(ctx, order, adjustmentId, deltaFen) {
  if (!money(deltaFen)) return;
  const balance = account(ctx.db, order.buyerId);
  if (deltaFen > 0) {
    requireUnrestricted(ctx, order.buyerId);
    requireAvailable(ctx, balance, deltaFen);
  }
  writeBalance(ctx.db, order.buyerId, balance.totalFen - deltaFen, balance.reservedFen);
  entry(ctx, order.buyerId, deltaFen > 0 ? 'ADJUSTMENT' : 'REFUND', -deltaFen, 0, {
    orderId: order.id,
    adjustmentId,
  });
}
