// 任务 02 到账与冲正：POST /api/deposits、POST /api/deposits/:id/reverse、GET /api/deposits。
// 统一签名详见 server/trading/router.js 顶部注释：owns 纯函数认领路径，
// handle 处理完成返回 true，路径细节不匹配返回 null 落底座 404；
// 抛 TradingError / CatalogError 由分发器统一转 { error: { code, message } }。
// 横切（READ_ONLY 403、无/坏 token 401）已由 router 完成，本模块只管
// 角色 403、归属 404、状态 409、业务 422。
//
// 供下游模块（订单/结算/对账）复用的导出助手：
//   accountQuery(db, accountId) → { totalFen, reservedFen, availableFen } | null
//     三值同源：可用 = 总 − 冻结，为派生值不落库；账户不存在返回 null。
//   appendLedger(db, { accountId, type, amountFen, operatorId, paymentRef?,
//     orderId?, reversalOfId?, releasedFen?, settlementKg?, unitPriceFenPerTon?, note? })
//     必须在调用方 BEGIN IMMEDIATE 事务内执行：按 type 更新账户总/冻结余额，
//     并追加一条 ledger_entries（金额恒正、方向由 type 表达、含 balance_after_fen
//     交易后总余额快照）。流水只增不改不删。返回 { id, balanceAfterFen }。

import { randomUUID } from 'node:crypto';

import { readBody, fields, text } from '../catalog.js';
import { TradingError, idempotentReply, writeTransaction } from './helpers.js';

const reversePath = /^\/api\/deposits\/([^/]+)\/reverse$/;

export function owns(path, method) {
  if (path === '/api/deposits') return method === 'POST' || method === 'GET';
  return method === 'POST' && reversePath.test(path);
}

// 账户三值查询（R6.3 三端同源）：可用为派生值，不落库。
export function accountQuery(db, accountId) {
  const row = db
    .prepare(
      `SELECT total_fen AS totalFen, reserved_fen AS reservedFen,
              total_fen - reserved_fen AS availableFen
         FROM accounts WHERE id = ?`,
    )
    .get(accountId);
  // 返回普通对象（node:sqlite 行带 null 原型），便于下游直接序列化与比较。
  return row ? { ...row } : null;
}

function positiveFen(value, label) {
  if (!Number.isSafeInteger(value) || value <= 0)
    throw new TradingError(422, 'VALIDATION_FAILED', label + '必须为大于 0 的整数分。');
  return value;
}

// 在调用方事务内追加流水并同步账户余额（下单冻结/结算扣款/释放/到账/冲正共用）。
// 各 type 的账户效果：
//   DEPOSIT  总 += 金额（登记端点先校验账户 ACTIVE）
//   REVERSAL 总 −= 金额（调用方先校验可用 ≥ 金额；不受账户停用限制）
//   FREEZE   冻结 += 金额，总不变（调用方先校验可用充足并给出缺口提示）
//   RELEASE  冻结 −= releasedFen（缺省 = 金额），总不变
//   DEDUCT   总 −= 金额，冻结 −= releasedFen（缺省 = 金额；结算额与冻结额可不同）
// buyer_id 从账户行读取，保证与账户一致；校验失败抛 TradingError，事务由调用方回滚。
export function appendLedger(
  db,
  {
    accountId,
    type,
    amountFen,
    operatorId,
    paymentRef = null,
    orderId = null,
    reversalOfId = null,
    releasedFen = null,
    settlementKg = null,
    unitPriceFenPerTon = null,
    note = null,
  },
) {
  const types = ['DEPOSIT', 'FREEZE', 'DEDUCT', 'RELEASE', 'REVERSAL'];
  if (!types.includes(type)) throw new TradingError(422, 'VALIDATION_FAILED', '流水类型不正确。');
  positiveFen(amountFen, '流水金额');
  if (releasedFen != null && (!Number.isSafeInteger(releasedFen) || releasedFen < 0))
    throw new TradingError(422, 'VALIDATION_FAILED', '释放金额必须为非负整数分。');
  // 与 ledger_entries 的 CHECK 约束一致，提前给出可读错误。
  if (type === 'DEPOSIT' && (paymentRef == null || orderId != null || reversalOfId != null))
    throw new TradingError(422, 'VALIDATION_FAILED', 'DEPOSIT 流水必须关联付款单号且不挂订单。');
  if (type === 'REVERSAL' && (reversalOfId == null || orderId != null))
    throw new TradingError(422, 'VALIDATION_FAILED', 'REVERSAL 流水必须关联原到账且不挂订单。');
  if (
    ['FREEZE', 'DEDUCT', 'RELEASE'].includes(type) &&
    (orderId == null || paymentRef != null || reversalOfId != null)
  )
    throw new TradingError(422, 'VALIDATION_FAILED', '订单类流水必须关联订单且不挂付款单号。');

  const account = db
    .prepare('SELECT id, buyer_id, total_fen, reserved_fen FROM accounts WHERE id = ?')
    .get(accountId);
  if (!account) throw new TradingError(404, 'NOT_FOUND', '资金账户不存在。请刷新后重试。');

  const released = releasedFen ?? amountFen;
  let total = account.total_fen;
  let reserved = account.reserved_fen;
  if (type === 'DEPOSIT') total += amountFen;
  else if (type === 'REVERSAL' || type === 'DEDUCT') total -= amountFen;
  if (type === 'FREEZE') reserved += amountFen;
  else if (type === 'RELEASE') reserved -= released;
  else if (type === 'DEDUCT') reserved -= released;
  // 兜底守卫：调用方应先用 accountQuery 做带业务文案的前置校验。
  if (total < 0 || reserved < 0 || reserved > total)
    throw new TradingError(409, 'INSUFFICIENT_BALANCE', '账户余额不足以完成本次资金变动。');

  db.prepare('UPDATE accounts SET total_fen = ?, reserved_fen = ? WHERE id = ?').run(
    total,
    reserved,
    accountId,
  );
  const id = randomUUID();
  db.prepare(
    `INSERT INTO ledger_entries
       (id, account_id, buyer_id, type, amount_fen, released_fen, balance_after_fen,
        payment_ref, order_id, reversal_of_id, settlement_kg, unit_price_fen_per_ton,
        operator_id, note, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    accountId,
    account.buyer_id,
    type,
    amountFen,
    releasedFen,
    total,
    paymentRef,
    orderId,
    reversalOfId,
    settlementKg,
    unitPriceFenPerTon,
    operatorId,
    note,
    new Date().toISOString(),
  );
  return { id, balanceAfterFen: total };
}

// 金额分 → 元文案（整数运算，避免浮点误差），用于冲突提示。
function yuanText(amountFen) {
  const yuan = Math.trunc(amountFen / 100);
  const cents = amountFen % 100;
  return cents === 0 ? String(yuan) : yuan + '.' + String(cents).padStart(2, '0');
}

function depositView(row) {
  return {
    id: row.id,
    paymentRef: row.payment_ref,
    buyerId: row.buyer_id,
    accountId: row.account_id,
    amountFen: row.amount_fen,
    receiptRef: row.receipt_ref,
    note: row.note,
    operatorId: row.operator_id,
    createdAt: row.created_at,
    reversedById: row.reversed_by_id,
  };
}

function reversalView(db, depositId) {
  const row = db
    .prepare(
      `SELECT id, amount_fen, balance_after_fen, operator_id, note, created_at
         FROM ledger_entries WHERE reversal_of_id = ? AND type = 'REVERSAL'`,
    )
    .get(depositId);
  if (!row) return null;
  return {
    id: row.id,
    amountFen: row.amount_fen,
    balanceAfterFen: row.balance_after_fen,
    operatorId: row.operator_id,
    reason: row.note,
    createdAt: row.created_at,
  };
}

function depositResult(db, row) {
  return {
    deposit: depositView(row),
    reversal: reversalView(db, row.id),
    account: accountQuery(db, row.account_id),
  };
}

function requireOps(identity) {
  if (identity.role !== 'ops')
    throw new TradingError(403, 'FORBIDDEN', '到账登记与冲正仅限运营操作。');
}

// 登记到账：payment_ref 全局唯一幂等；首次 201、同键同载荷 200 原结果、
// 改金额/改企业 409 并提示原金额；疑似重复返回确认警示（200 + requiresConfirmation）。
function createDeposit(context, data) {
  const { db, identity, sendJson } = context;
  fields(data, ['buyerId', 'paymentRef', 'amountFen', 'receiptRef', 'note', 'confirmDuplicate']);
  const buyerId = text(data.buyerId, '买家企业');
  const paymentRef = text(data.paymentRef, '付款单号');
  // 输入格式类沿用底座 400；金额业务校验（≤ 0 / 非整数分）422。
  if (typeof data.amountFen !== 'number')
    throw new TradingError(422, 'VALIDATION_FAILED', '到账金额必须为大于 0 的整数分。');
  const amountFen = positiveFen(data.amountFen, '到账金额');
  const receiptRef = data.receiptRef == null ? null : text(data.receiptRef, '回单引用', 120);
  const note = data.note == null ? null : text(data.note, '备注', 200);
  if (data.confirmDuplicate != null && data.confirmDuplicate !== true)
    throw new TradingError(422, 'VALIDATION_FAILED', 'confirmDuplicate 只能为 true。');
  const payload = { buyerId, paymentRef, amountFen };

  const result = writeTransaction(db, () => {
    const existing = db.prepare('SELECT * FROM deposits WHERE payment_ref = ?').get(paymentRef);
    if (existing) {
      // 幂等重放：载荷（企业+单号+金额）一致回 200 原结果；不一致 409 并提示原金额。
      try {
        const replay = idempotentReply(
          {
            payload: {
              buyerId: existing.buyer_id,
              paymentRef: existing.payment_ref,
              amountFen: existing.amount_fen,
            },
            result: depositResult(db, existing),
          },
          payload,
          true,
        );
        if (replay) return replay;
      } catch (error) {
        if (error instanceof TradingError && error.code === 'IDEMPOTENCY_CONFLICT')
          throw new TradingError(
            409,
            'IDEMPOTENCY_CONFLICT',
            '该单号已登记为 ' + yuanText(existing.amount_fen) + ' 元，不能修改金额或企业后重提。',
          );
        throw error;
      }
    }
    const buyer = db.prepare('SELECT id FROM buyers WHERE id = ?').get(buyerId);
    if (!buyer) throw new TradingError(404, 'NOT_FOUND', '买家企业不存在。请刷新后重试。');
    const account = db.prepare('SELECT id, status FROM accounts WHERE buyer_id = ?').get(buyerId);
    if (!account) throw new TradingError(404, 'NOT_FOUND', '该企业未开立资金账户。');
    if (account.status !== 'ACTIVE')
      throw new TradingError(409, 'ACCOUNT_DISABLED', '账户已停用，不能登记到账。');

    // R2.5 疑似重复：同企业 + 同金额 + 10 分钟内已有其他单号登记 → 警示待确认。
    if (data.confirmDuplicate !== true) {
      const since = new Date(Date.now() - 10 * 60 * 1000).toISOString();
      const suspect = db
        .prepare(
          `SELECT id, payment_ref, created_at FROM deposits
            WHERE buyer_id = ? AND amount_fen = ? AND created_at >= ?
            ORDER BY created_at DESC LIMIT 1`,
        )
        .get(buyerId, amountFen, since);
      if (suspect)
        return {
          status: 200,
          body: {
            requiresConfirmation: true,
            message:
              '10 分钟内已有同企业同金额到账（单号 ' +
              suspect.payment_ref +
              '）。若确认是不同笔，请携带 confirmDuplicate=true 重新提交。',
            suspectedDuplicate: {
              id: suspect.id,
              paymentRef: suspect.payment_ref,
              createdAt: suspect.created_at,
            },
          },
        };
    }

    const id = randomUUID();
    db.prepare(
      `INSERT INTO deposits
         (id, payment_ref, buyer_id, account_id, amount_fen, receipt_ref, note, operator_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      paymentRef,
      buyerId,
      account.id,
      amountFen,
      receiptRef,
      note,
      identity.id,
      new Date().toISOString(),
    );
    appendLedger(db, {
      accountId: account.id,
      type: 'DEPOSIT',
      amountFen,
      operatorId: identity.id,
      paymentRef,
      note,
    });
    const row = db.prepare('SELECT * FROM deposits WHERE id = ?').get(id);
    return { status: 201, body: depositResult(db, row) };
  });
  sendJson(result.status, result.body);
}

// 红字冲正：等额反向、理由必填、原流水保留；可用不足 409、重复冲正 409；
// 不受账户停用限制（纠错优先）。冲正后可用新单号重新登记。
function reverseDeposit(context, depositId, data) {
  const { db, identity, sendJson } = context;
  fields(data, ['reason']);
  const reason = text(data.reason, '冲正理由', 200);
  const body = writeTransaction(db, () => {
    const deposit = db.prepare('SELECT * FROM deposits WHERE id = ?').get(depositId);
    if (!deposit) throw new TradingError(404, 'NOT_FOUND', '到账记录不存在。请刷新后重试。');
    if (deposit.reversed_by_id)
      throw new TradingError(409, 'ALREADY_REVERSED', '该笔到账已冲正，不能重复冲正。');
    const account = accountQuery(db, deposit.account_id);
    if (account.availableFen < deposit.amount_fen)
      throw new TradingError(
        409,
        'REVERSAL_INSUFFICIENT',
        '可用余额 ' +
          yuanText(account.availableFen) +
          ' 元不足冲正 ' +
          yuanText(deposit.amount_fen) +
          ' 元（已冻结或已扣款的资金不可冲正）。',
      );
    const { id: reversalId } = appendLedger(db, {
      accountId: deposit.account_id,
      type: 'REVERSAL',
      amountFen: deposit.amount_fen,
      operatorId: identity.id,
      reversalOfId: deposit.id,
      paymentRef: deposit.payment_ref,
      note: reason,
    });
    // 原到账与 DEPOSIT 流水保留不动，仅回填冲正关联并留审计。
    db.prepare('UPDATE deposits SET reversed_by_id = ? WHERE id = ?').run(reversalId, deposit.id);
    db.prepare(
      `INSERT INTO account_events (id, account_id, action, operator_id, reason, created_at)
       VALUES (?, ?, 'REVERSAL', ?, ?, ?)`,
    ).run(randomUUID(), deposit.account_id, identity.id, reason, new Date().toISOString());
    return depositResult(db, db.prepare('SELECT * FROM deposits WHERE id = ?').get(deposit.id));
  });
  sendJson(200, body);
}

export async function handle(context) {
  const { request, path, query, db, identity, sendJson } = context;
  if (!owns(path, request.method)) return null;
  requireOps(identity);
  if (path === '/api/deposits' && request.method === 'POST') {
    createDeposit(context, await readBody(request));
    return true;
  }
  if (path === '/api/deposits' && request.method === 'GET') {
    const paymentRef = text(query.get('paymentRef'), '付款单号');
    const row = db.prepare('SELECT * FROM deposits WHERE payment_ref = ?').get(paymentRef);
    if (!row) throw new TradingError(404, 'NOT_FOUND', '未找到该付款单号的到账记录。');
    sendJson(200, depositResult(db, row));
    return true;
  }
  const match = reversePath.exec(path);
  if (match && request.method === 'POST') {
    reverseDeposit(context, decodeURIComponent(match[1]), await readBody(request));
    return true;
  }
  return null;
}
