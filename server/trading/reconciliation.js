// 任务 06 对账模块（add-reconciliation-module）：
//   GET  /api/ledger?orderId=/?paymentRef=/?buyerId=   流水查询（五类型，含余额快照与冲正关联）
//   GET  /api/ledger/export?buyerId=                   CSV 导出（与页面查询同源数据）
//   GET  /api/reconciliation?buyerId=                  I1/I2/I3 自动对账 + 流水重放核验
//   GET  /api/accounts                                 账户三值列表
//   POST /api/accounts/:id/status                      停用/恢复（理由必填 + account_events 审计）
//   GET  /api/stalled-orders                           停滞订单列表（停留时长 + 处置动作标记）
// 横切（READ_ONLY 403 / 401）由 router 统一完成；本模块只管角色 403、归属 404、
// 状态 409、业务 422。金额一律整数分；流水与对账只读不写，账户状态写用 BEGIN IMMEDIATE。
//
// 对账口径（S6，与 settlement/funds 落账规则同式）：
//   I1 总余额 = ΣDEPOSIT − ΣDEDUCT − ΣREVERSAL；
//   I2 冻结 = ΣFREEZE − ΣDEDUCT.released_fen − ΣRELEASE.amount_fen = Σ在途订单 frozen_fen；
//   I3 0 ≤ 冻结 ≤ 总余额。
// 流水重放：按 rowid 追加序逐条重算总/冻结，与每条 balance_after_fen 快照及账户三值比对。

import { randomUUID } from 'node:crypto';

import { fields, readBody, text } from '../catalog.js';
import { accountQuery } from './funds.js';
import { TradingError, writeTransaction } from './helpers.js';
import { derivedFlags, findOrderForParty, orderStatuses, orderView } from './orders.js';

const statusPath = /^\/api\/accounts\/([a-zA-Z0-9_-]+)\/status$/;

export function owns(path, method) {
  if (method === 'GET')
    return [
      '/api/ledger',
      '/api/ledger/export',
      '/api/reconciliation',
      '/api/accounts',
      '/api/stalled-orders',
    ].includes(path);
  return method === 'POST' && statusPath.test(path);
}

function requireOps(identity) {
  if (identity.role !== 'ops')
    throw new TradingError(403, 'FORBIDDEN', '流水、对账与账户管理仅限运营操作。');
}

// 终态订单不再占用冻结；其余状态（含 DISPUTED）均为在途。
const terminalStatuses = ['COMPLETED', 'REJECTED', 'CANCELLED'];
const inFlightStatuses = orderStatuses.filter((status) => !terminalStatuses.includes(status));

// ---------- 流水视图与查询（任务 1.1） ----------

// 单条流水对外视图：金额恒正、方向由 type 表达；含交易后总余额快照、
// 订单号冗余、操作者名称与冲正双向关联（DEPOSIT→reversedByLedgerId、REVERSAL→reversalOfId）。
function ledgerView(db, row) {
  const order = row.order_id
    ? db.prepare('SELECT order_no FROM orders WHERE id = ?').get(row.order_id)
    : null;
  const operator = db
    .prepare('SELECT display_name FROM identities WHERE id = ?')
    .get(row.operator_id);
  const deposit =
    row.type === 'DEPOSIT'
      ? db.prepare('SELECT reversed_by_id FROM deposits WHERE payment_ref = ?').get(row.payment_ref)
      : null;
  return {
    id: row.id,
    accountId: row.account_id,
    buyerId: row.buyer_id,
    type: row.type,
    amountFen: row.amount_fen,
    releasedFen: row.released_fen ?? null,
    balanceAfterFen: row.balance_after_fen,
    paymentRef: row.payment_ref ?? null,
    orderId: row.order_id ?? null,
    orderNo: order?.order_no ?? null,
    reversalOfId: row.reversal_of_id ?? null,
    reversedByLedgerId: deposit?.reversed_by_id ?? null,
    settlementKg: row.settlement_kg ?? null,
    unitPriceFenPerTon: row.unit_price_fen_per_ton ?? null,
    operatorId: row.operator_id,
    operatorName: operator?.display_name ?? null,
    note: row.note ?? null,
    createdAt: row.created_at,
  };
}

function buyerLedger(db, buyerId) {
  const buyer = db.prepare('SELECT id, name FROM buyers WHERE id = ?').get(buyerId);
  if (!buyer) throw new TradingError(404, 'NOT_FOUND', '买家企业不存在。请刷新后重试。');
  const account = db.prepare('SELECT id FROM accounts WHERE buyer_id = ?').get(buyerId);
  if (!account) throw new TradingError(404, 'NOT_FOUND', '该企业未开立资金账户。');
  const entries = db
    .prepare('SELECT * FROM ledger_entries WHERE buyer_id = ? ORDER BY rowid')
    .all(buyerId)
    .map((row) => ledgerView(db, row));
  return {
    buyerId,
    buyerName: buyer.name,
    account: accountQuery(db, account.id),
    entries,
  };
}

function queryLedger({ db, query, identity, sendJson }) {
  const keys = ['orderId', 'paymentRef', 'buyerId'];
  const provided = keys.filter((key) => query.get(key) != null);
  if (provided.length !== 1)
    throw new TradingError(
      422,
      'VALIDATION_FAILED',
      '请指定 orderId / paymentRef / buyerId 之一查询流水。',
    );
  const key = provided[0];
  const value = text(query.get(key), key, 80);

  if (key === 'orderId') {
    // 运营全量可见；缺失/越权统一 404（复用订单模块归属守卫）。
    const order = findOrderForParty(db, value, identity);
    const account = db.prepare('SELECT id FROM accounts WHERE buyer_id = ?').get(order.buyer_id);
    const entries = db
      .prepare('SELECT * FROM ledger_entries WHERE order_id = ? ORDER BY rowid')
      .all(order.id)
      .map((row) => ledgerView(db, row));
    sendJson(200, {
      filter: { orderId: order.id },
      order: orderView(order),
      account: account ? accountQuery(db, account.id) : null,
      entries,
    });
    return true;
  }

  if (key === 'paymentRef') {
    const deposit = db.prepare('SELECT * FROM deposits WHERE payment_ref = ?').get(value);
    if (!deposit) throw new TradingError(404, 'NOT_FOUND', '未找到该付款单号的到账记录。');
    // DEPOSIT 与 REVERSAL 均带付款单号；再按冲正关联兜底，保证成对返回。
    const entries = db
      .prepare(
        `SELECT * FROM ledger_entries
          WHERE payment_ref = ? OR reversal_of_id = ? ORDER BY rowid`,
      )
      .all(value, deposit.id)
      .map((row) => ledgerView(db, row));
    sendJson(200, {
      filter: { paymentRef: value },
      deposit: {
        id: deposit.id,
        paymentRef: deposit.payment_ref,
        buyerId: deposit.buyer_id,
        accountId: deposit.account_id,
        amountFen: deposit.amount_fen,
        receiptRef: deposit.receipt_ref ?? null,
        note: deposit.note ?? null,
        operatorId: deposit.operator_id,
        createdAt: deposit.created_at,
        reversedById: deposit.reversed_by_id ?? null,
      },
      account: accountQuery(db, deposit.account_id),
      entries,
    });
    return true;
  }

  sendJson(200, { filter: { buyerId: value }, ...buyerLedger(db, value) });
  return true;
}

// ---------- CSV 导出（任务 1.2） ----------

// 列顺序与流水视图字段一一对应，页面查询与导出共用 buyerLedger 同一数据源。
const csvColumns = [
  'id',
  'type',
  'amountFen',
  'releasedFen',
  'balanceAfterFen',
  'paymentRef',
  'orderId',
  'orderNo',
  'reversalOfId',
  'reversedByLedgerId',
  'settlementKg',
  'unitPriceFenPerTon',
  'operatorId',
  'operatorName',
  'note',
  'createdAt',
];

function csvCell(value) {
  const cell = value == null ? '' : String(value);
  return /[",\r\n]/.test(cell) ? '"' + cell.replaceAll('"', '""') + '"' : cell;
}

function exportLedger({ db, query, response }) {
  const buyerId = text(query.get('buyerId'), 'buyerId', 80);
  const { entries } = buyerLedger(db, buyerId);
  const lines = [csvColumns.join(',')];
  for (const entry of entries)
    lines.push(csvColumns.map((column) => csvCell(entry[column])).join(','));
  // BOM 便于 Excel 正确识别中文备注；CRLF 行结束符兼容表格软件。
  const csv = '\uFEFF' + lines.join('\r\n') + '\r\n';
  response.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': 'attachment; filename="ledger-' + buyerId + '.csv"',
    'Cache-Control': 'no-store',
  });
  response.end(csv);
  return true;
}

// ---------- 对账自动校验（任务 2.1–2.2） ----------

function reconcile({ db, query, sendJson }) {
  const buyerId = text(query.get('buyerId'), 'buyerId', 80);
  const accountRow = db.prepare('SELECT id FROM accounts WHERE buyer_id = ?').get(buyerId);
  if (!accountRow) throw new TradingError(404, 'NOT_FOUND', '该企业未开立资金账户。');
  const account = accountQuery(db, accountRow.id);

  // 恒等式重算：released 缺省 = 金额，与 appendLedger 落账规则同式。
  const sums = db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN type = 'DEPOSIT' THEN amount_fen END), 0) AS depositFen,
         COALESCE(SUM(CASE WHEN type = 'DEDUCT' THEN amount_fen END), 0) AS deductFen,
         COALESCE(SUM(CASE WHEN type = 'REVERSAL' THEN amount_fen END), 0) AS reversalFen,
         COALESCE(SUM(CASE WHEN type = 'FREEZE' THEN amount_fen END), 0) AS freezeFen,
         COALESCE(SUM(CASE WHEN type = 'DEDUCT'
                           THEN COALESCE(released_fen, amount_fen) END), 0) AS deductReleasedFen,
         COALESCE(SUM(CASE WHEN type = 'RELEASE' THEN amount_fen END), 0) AS releaseFen
       FROM ledger_entries WHERE buyer_id = ?`,
    )
    .get(buyerId);
  const { inFlightFrozenFen } = db
    .prepare(
      `SELECT COALESCE(SUM(frozen_fen), 0) AS inFlightFrozenFen
         FROM orders WHERE buyer_id = ?
          AND status IN (${inFlightStatuses.map(() => '?').join(', ')})`,
    )
    .get(buyerId, ...inFlightStatuses);

  const expectedTotalFen = sums.depositFen - sums.deductFen - sums.reversalFen;
  const expectedReservedFen = sums.freezeFen - sums.deductReleasedFen - sums.releaseFen;

  // 差额 = 账户实际 − 流水期望（非 0 即账实不一致，供页面标红）。
  const checks = {
    I1: {
      expectedFen: expectedTotalFen,
      actualFen: account.totalFen,
      differenceFen: account.totalFen - expectedTotalFen,
      pass: account.totalFen === expectedTotalFen,
    },
    I2: {
      expectedFen: expectedReservedFen,
      inFlightFrozenFen,
      actualFen: account.reservedFen,
      differenceFen: account.reservedFen - expectedReservedFen,
      inFlightDifferenceFen: inFlightFrozenFen - expectedReservedFen,
      pass:
        account.reservedFen === expectedReservedFen && expectedReservedFen === inFlightFrozenFen,
    },
    I3: {
      totalFen: account.totalFen,
      reservedFen: account.reservedFen,
      pass:
        account.totalFen >= 0 &&
        account.reservedFen >= 0 &&
        account.reservedFen <= account.totalFen,
    },
  };

  // 流水重放：从 0 起按追加序逐条重算，快照与账户三值双重比对；只读不写。
  let total = 0;
  let reserved = 0;
  const entries = db
    .prepare('SELECT * FROM ledger_entries WHERE buyer_id = ? ORDER BY rowid')
    .all(buyerId)
    .map((row) => {
      const released = row.released_fen ?? row.amount_fen;
      if (row.type === 'DEPOSIT') total += row.amount_fen;
      else if (row.type === 'REVERSAL' || row.type === 'DEDUCT') total -= row.amount_fen;
      if (row.type === 'FREEZE') reserved += row.amount_fen;
      else if (row.type === 'RELEASE' || row.type === 'DEDUCT') reserved -= released;
      return {
        id: row.id,
        type: row.type,
        amountFen: row.amount_fen,
        balanceAfterFen: row.balance_after_fen,
        replayedBalanceAfterFen: total,
        replayedReservedFen: reserved,
        balanceMatch: total === row.balance_after_fen,
      };
    });
  const replay = {
    totalFen: total,
    reservedFen: reserved,
    availableFen: total - reserved,
    pass:
      total === account.totalFen &&
      reserved === account.reservedFen &&
      entries.every((entry) => entry.balanceMatch),
    entries,
  };

  sendJson(200, {
    buyerId,
    accountId: accountRow.id,
    account,
    sums: { ...sums, inFlightFrozenFen },
    checks,
    replay,
    pass: checks.I1.pass && checks.I2.pass && checks.I3.pass && replay.pass,
  });
  return true;
}

// ---------- 账户三值与停用/恢复（任务 3.1） ----------

function accountView(db, row) {
  return {
    id: row.id,
    buyerId: row.buyer_id,
    status: row.status,
    ...accountQuery(db, row.id),
  };
}

function accountEvents(db, accountId) {
  return db
    .prepare(
      'SELECT * FROM account_events WHERE account_id = ? ORDER BY created_at DESC, rowid DESC',
    )
    .all(accountId)
    .map((row) => ({
      id: row.id,
      action: row.action,
      operatorId: row.operator_id,
      reason: row.reason ?? null,
      createdAt: row.created_at,
    }));
}

function listAccounts({ db, sendJson }) {
  const rows = db
    .prepare(
      `SELECT a.*, b.name AS buyer_name
         FROM accounts a JOIN buyers b ON b.id = a.buyer_id ORDER BY a.id`,
    )
    .all();
  sendJson(200, {
    accounts: rows.map((row) => ({ ...accountView(db, row), buyerName: row.buyer_name })),
  });
  return true;
}

// 停用/恢复：理由必填 + account_events(DISABLE/ENABLE) 审计。
// 停用口径由 funds/orders/settlement 既有守卫执行：禁新单/新到账（409 ACCOUNT_DISABLED）、
// 存量订单可完结、冲正不受限；本端点只切换状态并留痕。
async function changeAccountStatus({ db, request, identity, sendJson }, accountId) {
  const data = await readBody(request);
  fields(data, ['status', 'reason']);
  if (!['DISABLED', 'ENABLED'].includes(data.status))
    throw new TradingError(422, 'VALIDATION_FAILED', 'status 仅支持 DISABLED / ENABLED。');
  const reason = text(data.reason, '理由', 200);
  const targetStatus = data.status === 'DISABLED' ? 'DISABLED' : 'ACTIVE';
  const action = data.status === 'DISABLED' ? 'DISABLE' : 'ENABLE';
  const body = writeTransaction(db, () => {
    const account = db.prepare('SELECT * FROM accounts WHERE id = ?').get(accountId);
    if (!account) throw new TradingError(404, 'NOT_FOUND', '资金账户不存在。请刷新后重试。');
    // 重复提交同目标状态：返回当前结果，不重复写审计事件。
    if (account.status === targetStatus)
      return {
        account: accountView(db, account),
        event: null,
        events: accountEvents(db, accountId),
      };
    db.prepare('UPDATE accounts SET status = ? WHERE id = ?').run(targetStatus, accountId);
    const id = randomUUID();
    const createdAt = new Date().toISOString();
    db.prepare(
      `INSERT INTO account_events (id, account_id, action, operator_id, reason, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(id, accountId, action, identity.id, reason, createdAt);
    const updated = db.prepare('SELECT * FROM accounts WHERE id = ?').get(accountId);
    return {
      account: accountView(db, updated),
      event: { id, action, operatorId: identity.id, reason, createdAt },
      events: accountEvents(db, accountId),
    };
  });
  sendJson(200, body);
  return true;
}

// ---------- 停滞订单可见（任务 3.2） ----------

// 停留时长由 updated_at 派生（进入当前确认态即刷新 updated_at）；
// 处置动作标记：待买家确认 → 可代确认（proxy-confirm）；待卖家确认 → 可强制结算（force-settle）。
// 执行端点在 settlement 模块，本列表只读。
function listStalledOrders({ db, sendJson }) {
  const now = new Date();
  const rows = db
    .prepare(
      `SELECT * FROM orders
        WHERE status IN ('PENDING_BUYER_CONFIRM', 'PENDING_SELLER_CONFIRM')
        ORDER BY updated_at, id`,
    )
    .all();
  const orders = rows.map((row) => {
    const names = db
      .prepare(
        `SELECT b.name AS buyer_name, s.name AS seller_name
           FROM orders o JOIN buyers b ON b.id = o.buyer_id
           JOIN sellers s ON s.id = o.seller_id WHERE o.id = ?`,
      )
      .get(row.id);
    const stalledMs = Math.max(0, now.getTime() - Date.parse(row.updated_at));
    return {
      ...orderView(row),
      buyerName: names.buyer_name,
      sellerName: names.seller_name,
      stalledSince: row.updated_at,
      stalledMs,
      stalledMinutes: Math.floor(stalledMs / 60000),
      flags: derivedFlags(db, row),
      actions: {
        proxyConfirm: row.status === 'PENDING_BUYER_CONFIRM',
        forceSettle: row.status === 'PENDING_SELLER_CONFIRM',
      },
    };
  });
  sendJson(200, { now: now.toISOString(), orders });
  return true;
}

export async function handle(context) {
  const { request, path } = context;
  if (!owns(path, request.method)) return null;
  requireOps(context.identity);
  if (request.method === 'GET') {
    if (path === '/api/ledger') return queryLedger(context);
    if (path === '/api/ledger/export') return exportLedger(context);
    if (path === '/api/reconciliation') return reconcile(context);
    if (path === '/api/accounts') return listAccounts(context);
    if (path === '/api/stalled-orders') return listStalledOrders(context);
    return null;
  }
  const match = statusPath.exec(path);
  if (match && request.method === 'POST')
    return changeAccountStatus(context, decodeURIComponent(match[1]));
  return null;
}
