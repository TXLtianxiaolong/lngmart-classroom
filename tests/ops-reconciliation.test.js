// 任务 06 对账模块测试（add-reconciliation-module tasks 1.1–3.2）：
// 流水三种过滤与冲正关联、CSV 导出逐行一致、I1/I2/I3 自动对账与流水重放、
// 拒单/撤单/冲正/封顶后的恒等式、账户停用/恢复口径与审计、停滞订单列表。
// 造数复用订单/履约/结算模块真实链路：入账→报价→下单→接单→报备→配送→装货→卸货→提交结算量。
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

import { findIdentity } from '../server/bootstrap.js';
import { openClassroomDatabase } from '../server/database.js';
import { createClassroomServer } from '../server/index.js';
import { accountQuery, appendLedger, handle as handleFunds } from '../server/trading/funds.js';
import { handle as handleFulfillment } from '../server/trading/fulfillment.js';
import { writeTransaction } from '../server/trading/helpers.js';
import { handle as handleOrders } from '../server/trading/orders.js';
import { handle, owns } from '../server/trading/reconciliation.js';
import { handle as handleSettlement } from '../server/trading/settlement.js';

const tempDirectories = [];
// Windows 下 SQLite 文件关闭后才解锁，全部测试结束后再清理临时目录。
after(() => {
  for (const directory of tempDirectories)
    rmSync(directory, { force: true, recursive: true, maxRetries: 10, retryDelay: 100 });
});

function tempDbPath() {
  const directory = mkdtempSync(join(tmpdir(), 'lngmart-reconciliation-'));
  tempDirectories.push(directory);
  return join(directory, 'classroom.sqlite');
}

async function withServer(options, run) {
  const server = createClassroomServer(options);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  try {
    await run(origin);
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
}

async function api(origin, method, path, { token, body } = {}) {
  const response = await fetch(origin + path, {
    method,
    headers: {
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

// 直接调用模块 handle 的探针上下文（横切 401/READ_ONLY 由 router 负责，HTTP 用例另行覆盖）。
function callModule(db, handler, { method = 'GET', path, query = '', body, role = 'buyer' } = {}) {
  const calls = [];
  const headers = { authorization: 'Bearer classroom-' + role };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const request = {
    method,
    headers,
    async *[Symbol.asyncIterator]() {
      if (body !== undefined) yield Buffer.from(JSON.stringify(body));
    },
  };
  const context = {
    db,
    request,
    response: {},
    path,
    query: new URLSearchParams(query),
    identity: findIdentity(db, headers.authorization),
    settings: { readOnly: false },
    sendJson: (status, payload) => calls.push({ status, payload }),
    sendError: (status, code, message) => calls.push({ status, error: { code, message } }),
  };
  return { calls, run: () => handler(context) };
}

// 本模块 GET 探针（默认运营身份）。
function ops(db, path, query = '') {
  return callModule(db, handle, { path, query, role: 'ops' });
}

// 课堂基准报价夹具：出厂 3,800 元/吨，source-01→address-01 运价 200 元/吨（到站 4,000 元/吨）。
function insertQuote(db, overrides = {}) {
  const row = {
    id: 'quote-fx-' + Math.random().toString(36).slice(2, 10),
    seller_id: 'seller-01',
    source_site_id: 'source-01',
    ex_works_fen_per_ton: 380000,
    supply_kg: 40000,
    remaining_kg: 40000,
    pickup_modes: 'BOTH',
    deliver_by: null,
    expires_at: '2099-12-31T00:00:00Z',
    status: 'ACTIVE',
    related_quote_id: null,
    request_id: null,
    created_at: '2026-12-26T08:00:00Z',
    ...overrides,
  };
  db.prepare(
    `INSERT INTO quotes
       (id, seller_id, source_site_id, ex_works_fen_per_ton, supply_kg, remaining_kg,
        pickup_modes, deliver_by, expires_at, status, related_quote_id, request_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    row.id,
    row.seller_id,
    row.source_site_id,
    row.ex_works_fen_per_ton,
    row.supply_kg,
    row.remaining_kg,
    row.pickup_modes,
    row.deliver_by,
    row.expires_at,
    row.status,
    row.related_quote_id,
    row.request_id,
    row.created_at,
  );
  return row;
}

// 复用 funds 助手直接入账（课堂基准 80,000 元 = 8,000,000 分）。
function deposit(db, amountFen = 8000000) {
  writeTransaction(db, () =>
    appendLedger(db, {
      accountId: 'account-01',
      type: 'DEPOSIT',
      amountFen,
      operatorId: 'user-ops',
      paymentRef: 'PAY-' + Math.random().toString(36).slice(2, 10),
    }),
  );
}

function orderBody(quoteId, overrides = {}) {
  return {
    requestId: 'req-order-01',
    quoteId,
    deliveryAddressId: 'address-01',
    quantityKg: 20000,
    requiredArrivalAt: '2099-12-30T08:00:00Z',
    pickupMode: 'DELIVERY',
    ...overrides,
  };
}

async function placeOrder(db, quoteId, overrides = {}) {
  const attempt = callModule(db, handleOrders, {
    method: 'POST',
    path: '/api/orders',
    body: orderBody(quoteId, overrides),
  });
  assert.equal(await attempt.run(), true);
  assert.equal(attempt.calls[0].status, 201);
  return attempt.calls[0].payload.order;
}

async function orderAction(db, orderId, action, role) {
  const attempt = callModule(db, handleOrders, {
    method: 'POST',
    path: '/api/orders/' + orderId + '/' + action,
    role,
  });
  assert.equal(await attempt.run(), true);
  assert.equal(attempt.calls[0].status, 200);
  return attempt.calls[0].payload.order;
}

const vehicleBody = {
  vehiclePlate: '冀A·LNG01',
  driverName: '张师傅',
  driverPhone: '13800000001',
};

function loadBody(overrides = {}) {
  return {
    loadBeforeKg: 15000,
    loadAfterKg: 35000,
    loadTicketNo: 'LB-2026-0001',
    loadTicketPhotoRef: 'upload/load-ticket-0001.jpg',
    loadedAt: '2099-12-29T08:00:00Z',
    sealNo: 'SEAL-0001',
    sealPhotoRef: 'upload/seal-0001.jpg',
    ...overrides,
  };
}

function unloadBody(overrides = {}) {
  return {
    unloadBeforeKg: 35000,
    unloadAfterKg: 15100,
    unloadTicketNo: 'UB-2026-0001',
    unloadTicketPhotoRef: 'upload/unload-ticket-0001.jpg',
    unloadedAt: '2099-12-31T08:00:00Z',
    unloadSealNo: 'SEAL-0001',
    sealCheck: 'OK',
    ...overrides,
  };
}

async function okF(db, orderId, action, { role = 'seller', body } = {}) {
  const attempt = callModule(db, handleFulfillment, {
    method: 'POST',
    path: '/api/orders/' + orderId + '/' + action,
    body,
    role,
  });
  assert.equal(await attempt.run(), true);
  return attempt.calls[0];
}

// 造数：入账→报价→下单→接单→报备→配送→装货→卸货→提交结算量（PENDING_BUYER_CONFIRM）。
async function pendingBuyerOrder(db, options = {}) {
  const {
    settlementKg = 20000,
    loadOverrides = {},
    unloadOverrides = {},
    depositFen = 8000000,
    orderOverrides = {},
  } = options;
  deposit(db, depositFen);
  const quote = insertQuote(db);
  const order = await placeOrder(db, quote.id, orderOverrides);
  await orderAction(db, order.id, 'accept', 'seller');
  await okF(db, order.id, 'vehicle', { body: vehicleBody });
  await okF(db, order.id, 'dispatch');
  await okF(db, order.id, 'load', { body: loadBody(loadOverrides) });
  await okF(db, order.id, 'unload', { role: 'buyer', body: unloadBody(unloadOverrides) });
  await okF(db, order.id, 'fulfillment', { body: { settlementKg } });
  return order;
}

// 结算动作探针。
function settleAct(db, orderId, action, { role = 'seller', body } = {}) {
  return callModule(db, handleSettlement, {
    method: 'POST',
    path: '/api/orders/' + orderId + '/' + action,
    body,
    role,
  });
}

async function confirmReceipt(db, orderId) {
  const attempt = settleAct(db, orderId, 'confirm-receipt', { role: 'buyer' });
  assert.equal(await attempt.run(), true);
  assert.equal(attempt.calls[0].status, 200);
}

async function confirmSettlement(db, orderId, body) {
  const attempt = settleAct(db, orderId, 'confirm-settlement', { body });
  assert.equal(await attempt.run(), true);
  assert.equal(attempt.calls[0].status, 200);
  return attempt.calls[0].payload;
}

// 对账探针：返回 200 载荷。
async function reconciliation(db, buyerId = 'buyer-01') {
  const attempt = ops(db, '/api/reconciliation', 'buyerId=' + buyerId);
  assert.equal(await attempt.run(), true);
  assert.equal(attempt.calls[0].status, 200);
  return attempt.calls[0].payload;
}

// 到账/冲正探针（funds 模块真实端点）。
async function createDeposit(db, body) {
  const attempt = callModule(db, handleFunds, {
    method: 'POST',
    path: '/api/deposits',
    role: 'ops',
    body,
  });
  assert.equal(await attempt.run(), true);
  return attempt.calls[0];
}

async function reverseDeposit(db, depositId, reason = '登记错误，红字冲正') {
  const attempt = callModule(db, handleFunds, {
    method: 'POST',
    path: '/api/deposits/' + depositId + '/reverse',
    role: 'ops',
    body: { reason },
  });
  assert.equal(await attempt.run(), true);
  return attempt.calls[0];
}

// ---------- 1.1 流水查询 ----------

test('1.1 按订单号：完成单恰一 FREEZE 一 DEDUCT，金额与订单一致、含余额快照；只增不改', async () => {
  const db = openClassroomDatabase(':memory:');
  const order = await pendingBuyerOrder(db);

  // 结算前：仅一条 FREEZE。
  const before = ops(db, '/api/ledger', 'orderId=' + order.id);
  assert.equal(await before.run(), true);
  const beforeEntries = before.calls[0].payload.entries;
  assert.deepEqual(
    beforeEntries.map((entry) => entry.type),
    ['FREEZE'],
  );
  assert.equal(beforeEntries[0].amountFen, order.frozenFen);

  await confirmReceipt(db, order.id);
  const settled = await confirmSettlement(db, order.id);

  const after = ops(db, '/api/ledger', 'orderId=' + order.id);
  assert.equal(await after.run(), true);
  const body = after.calls[0].payload;
  assert.deepEqual(
    body.entries.map((entry) => entry.type),
    ['FREEZE', 'DEDUCT'],
  );
  const [freeze, deduct] = body.entries;
  assert.equal(freeze.amountFen, order.frozenFen);
  assert.equal(deduct.amountFen, order.frozenFen);
  assert.equal(deduct.amountFen, settled.order.settledFen);
  assert.equal(deduct.releasedFen, order.frozenFen);
  assert.equal(deduct.settlementKg, 20000);
  assert.equal(deduct.unitPriceFenPerTon, order.unitPriceFenPerTon);
  assert.equal(deduct.balanceAfterFen, 0);
  assert.equal(freeze.balanceAfterFen, 8000000);
  assert.equal(body.order.settledFen, deduct.amountFen);
  assert.equal(body.order.waivedFen, 0);
  // 结算后本单不占用冻结，账户三值全 0。
  assert.deepEqual(body.account, { totalFen: 0, reservedFen: 0, availableFen: 0 });
  // 追加式只增不改不删：既有 FREEZE 原样保留，仅追加 DEDUCT。
  assert.deepEqual(body.entries[0], beforeEntries[0]);
  for (const entry of body.entries) assert.ok(entry.amountFen > 0);
  db.close();
});

test('1.1 按订单号：撤单/拒单恰一 FREEZE 一 RELEASE，释放后不占冻结', async () => {
  const db = openClassroomDatabase(':memory:');
  deposit(db);
  const quote = insertQuote(db);
  const cancelled = await placeOrder(db, quote.id, { requestId: 'req-cancel' });
  await orderAction(db, cancelled.id, 'cancel', 'buyer');
  const rejected = await placeOrder(db, quote.id, { requestId: 'req-reject' });
  await orderAction(db, rejected.id, 'reject', 'seller');

  for (const order of [cancelled, rejected]) {
    const attempt = ops(db, '/api/ledger', 'orderId=' + order.id);
    assert.equal(await attempt.run(), true);
    const entries = attempt.calls[0].payload.entries;
    assert.deepEqual(
      entries.map((entry) => entry.type),
      ['FREEZE', 'RELEASE'],
    );
    assert.equal(entries[0].amountFen, order.frozenFen);
    assert.equal(entries[1].amountFen, order.frozenFen);
    assert.equal(entries[1].balanceAfterFen, 8000000);
  }
  assert.deepEqual(accountQuery(db, 'account-01'), {
    totalFen: 8000000,
    reservedFen: 0,
    availableFen: 8000000,
  });
  db.close();
});

test('1.1 按付款单号：一笔到账含冲正双向关联；按企业查全部流水', async () => {
  const db = openClassroomDatabase(':memory:');
  const created = await createDeposit(db, {
    buyerId: 'buyer-01',
    paymentRef: 'PAY-REC-01',
    amountFen: 8000000,
  });
  assert.equal(created.status, 201);
  const depositId = created.payload.deposit.id;
  const reversed = await reverseDeposit(db, depositId);
  assert.equal(reversed.status, 200);

  const byRef = ops(db, '/api/ledger', 'paymentRef=PAY-REC-01');
  assert.equal(await byRef.run(), true);
  const body = byRef.calls[0].payload;
  assert.deepEqual(
    body.entries.map((entry) => entry.type),
    ['DEPOSIT', 'REVERSAL'],
  );
  const [depositEntry, reversalEntry] = body.entries;
  assert.equal(depositEntry.amountFen, 8000000);
  assert.equal(reversalEntry.amountFen, 8000000);
  assert.equal(depositEntry.balanceAfterFen, 8000000);
  assert.equal(reversalEntry.balanceAfterFen, 0);
  // 冲正双向关联：DEPOSIT.reversedByLedgerId ↔ REVERSAL.reversalOfId。
  assert.equal(reversalEntry.reversalOfId, depositId);
  assert.equal(depositEntry.reversedByLedgerId, reversalEntry.id);
  assert.equal(body.deposit.reversedById, reversalEntry.id);
  assert.equal(reversalEntry.note, '登记错误，红字冲正');

  const byBuyer = ops(db, '/api/ledger', 'buyerId=buyer-01');
  assert.equal(await byBuyer.run(), true);
  assert.equal(byBuyer.calls[0].payload.entries.length, 2);
  assert.deepEqual(byBuyer.calls[0].payload.account, {
    totalFen: 0,
    reservedFen: 0,
    availableFen: 0,
  });
  db.close();
});

test('1.1 校验与权限：过滤缺失/多选 422、未知单号 404、非运营 403', async () => {
  const db = openClassroomDatabase(':memory:');
  const missing = ops(db, '/api/ledger');
  await assert.rejects(missing.run(), { status: 422, code: 'VALIDATION_FAILED' });
  const multiple = ops(db, '/api/ledger', 'buyerId=buyer-01&orderId=order-x');
  await assert.rejects(multiple.run(), { status: 422, code: 'VALIDATION_FAILED' });
  const unknownOrder = ops(db, '/api/ledger', 'orderId=order-x');
  await assert.rejects(unknownOrder.run(), { status: 404, code: 'NOT_FOUND' });
  const unknownRef = ops(db, '/api/ledger', 'paymentRef=PAY-NONE');
  await assert.rejects(unknownRef.run(), { status: 404, code: 'NOT_FOUND' });
  const unknownBuyer = ops(db, '/api/ledger', 'buyerId=buyer-x');
  await assert.rejects(unknownBuyer.run(), { status: 404, code: 'NOT_FOUND' });
  for (const role of ['buyer', 'seller']) {
    const attempt = callModule(db, handle, {
      path: '/api/ledger',
      query: 'buyerId=buyer-01',
      role,
    });
    await assert.rejects(attempt.run(), { status: 403, code: 'FORBIDDEN' });
  }
  db.close();
});

// ---------- 1.2 CSV 导出 ----------

// 简易 CSV 解析（含引号转义），用于与页面 JSON 逐行比对。
function parseCsv(textBody) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < textBody.length; i += 1) {
    const char = textBody[i];
    if (quoted) {
      if (char === '"' && textBody[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"') quoted = true;
    else if (char === ',') {
      row.push(cell);
      cell = '';
    } else if (char === '\r' && textBody[i + 1] === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      i += 1;
    } else cell += char;
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

test('1.2 CSV 导出：与页面查询逐行一致，含表头与类型列（HTTP）', async () => {
  const path = tempDbPath();
  const db = openClassroomDatabase(path);
  const order = await pendingBuyerOrder(db);
  await confirmReceipt(db, order.id);
  await confirmSettlement(db, order.id);
  // 含逗号与引号的中文备注，覆盖 CSV 转义。
  const extra = await createDeposit(db, {
    buyerId: 'buyer-01',
    paymentRef: 'PAY-CSV-01',
    amountFen: 100000,
    note: '备注,含"引号"与逗号',
  });
  await reverseDeposit(db, extra.payload.deposit.id, '冲正,复核后恢复');
  db.close();

  await withServer({ dbPath: path }, async (origin) => {
    const page = await api(origin, 'GET', '/api/ledger?buyerId=buyer-01', {
      token: 'classroom-ops',
    });
    assert.equal(page.status, 200);
    const response = await fetch(origin + '/api/ledger/export?buyerId=buyer-01', {
      headers: { Authorization: 'Bearer classroom-ops' },
    });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /text\/csv/);
    assert.match(response.headers.get('content-disposition'), /ledger-buyer-01\.csv/);
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
    const rows = parseCsv(bytes.toString('utf8').replace(/^\uFEFF/, ''));
    const columns = [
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
    assert.deepEqual(rows[0], columns);
    assert.equal(rows.length - 1, page.body.entries.length);
    page.body.entries.forEach((entry, index) => {
      assert.deepEqual(
        rows[index + 1],
        columns.map((column) => String(entry[column] ?? '')),
      );
    });
    // 类型列覆盖 DEPOSIT/FREEZE/DEDUCT/REVERSAL 且金额恒正。
    const types = rows.slice(1).map((row) => row[1]);
    for (const type of ['DEPOSIT', 'FREEZE', 'DEDUCT', 'REVERSAL']) assert.ok(types.includes(type));
    for (const row of rows.slice(1)) assert.ok(Number(row[2]) > 0);
    // 非运营 403。
    const forbidden = await api(origin, 'GET', '/api/ledger/export?buyerId=buyer-01', {
      token: 'classroom-buyer',
    });
    assert.equal(forbidden.status, 403);
    assert.equal(forbidden.body.error.code, 'FORBIDDEN');
  });
});

// ---------- 2.1 对账自动校验 ----------

test('2.1 课堂基准：到账 80,000 → 冻结 → 按装结算后三值全 0，I1/I2/I3 与流水重放通过', async () => {
  const db = openClassroomDatabase(':memory:');
  const order = await pendingBuyerOrder(db);
  await confirmReceipt(db, order.id);
  await confirmSettlement(db, order.id);

  const body = await reconciliation(db);
  assert.deepEqual(body.account, { totalFen: 0, reservedFen: 0, availableFen: 0 });
  assert.equal(body.sums.depositFen, 8000000);
  assert.equal(body.sums.freezeFen, 8000000);
  assert.equal(body.sums.deductFen, 8000000);
  assert.equal(body.sums.deductReleasedFen, 8000000);
  assert.equal(body.sums.inFlightFrozenFen, 0);
  assert.deepEqual(body.checks.I1, { expectedFen: 0, actualFen: 0, differenceFen: 0, pass: true });
  assert.equal(body.checks.I2.expectedFen, 0);
  assert.equal(body.checks.I2.inFlightFrozenFen, 0);
  assert.equal(body.checks.I2.actualFen, 0);
  assert.equal(body.checks.I2.pass, true);
  assert.equal(body.checks.I3.pass, true);
  // 流水重放：逐条快照一致，终值 = 账户三值。
  assert.equal(body.replay.pass, true);
  assert.deepEqual(
    {
      totalFen: body.replay.totalFen,
      reservedFen: body.replay.reservedFen,
      availableFen: body.replay.availableFen,
    },
    body.account,
  );
  assert.deepEqual(
    body.replay.entries.map((entry) => entry.type),
    ['DEPOSIT', 'FREEZE', 'DEDUCT'],
  );
  for (const entry of body.replay.entries) assert.equal(entry.balanceMatch, true);
  assert.equal(body.pass, true);
  db.close();
});

test('2.1 在途冻结与人为差额：I2 计入在途订单，账实不一致返回期望/实际/差额供标红', async () => {
  const db = openClassroomDatabase(':memory:');
  await pendingBuyerOrder(db);
  // 在途：冻结 8,000,000 = Σ在途订单 frozen_fen，恒等式全部通过。
  const inFlight = await reconciliation(db);
  assert.equal(inFlight.checks.I2.expectedFen, 8000000);
  assert.equal(inFlight.checks.I2.inFlightFrozenFen, 8000000);
  assert.equal(inFlight.checks.I2.actualFen, 8000000);
  assert.equal(inFlight.pass, true);

  // 人为构造差额（绕过流水直改账户）：总 +100 分、冻结 +50 分。
  db.prepare(
    'UPDATE accounts SET total_fen = total_fen + 100, reserved_fen = reserved_fen + 50 WHERE id = ?',
  ).run('account-01');
  const broken = await reconciliation(db);
  assert.equal(broken.pass, false);
  assert.deepEqual(broken.checks.I1, {
    expectedFen: 8000000,
    actualFen: 8000100,
    differenceFen: 100,
    pass: false,
  });
  assert.equal(broken.checks.I2.expectedFen, 8000000);
  assert.equal(broken.checks.I2.actualFen, 8000050);
  assert.equal(broken.checks.I2.differenceFen, 50);
  assert.equal(broken.checks.I2.inFlightDifferenceFen, 0);
  assert.equal(broken.checks.I2.pass, false);
  assert.equal(broken.checks.I3.pass, true);
  // 重放终值仍等于流水期望，但与账户实际不一致 → replay.pass=false。
  assert.equal(broken.replay.totalFen, 8000000);
  assert.equal(broken.replay.reservedFen, 8000000);
  assert.equal(broken.replay.pass, false);
  db.close();
});

// ---------- 2.2 拒单/撤单/冲正/封顶后的恒等式 ----------

test('2.2 拒单/撤单 RELEASE 计入 I2、冲正 REVERSAL 计入 I1 后对账通过', async () => {
  const db = openClassroomDatabase(':memory:');
  deposit(db);
  // 第二笔到账后冲正：I1 = 9,000,000 − 1,000,000 = 8,000,000。
  const extra = await createDeposit(db, {
    buyerId: 'buyer-01',
    paymentRef: 'PAY-REV-01',
    amountFen: 1000000,
  });
  await reverseDeposit(db, extra.payload.deposit.id);
  const afterReversal = await reconciliation(db);
  assert.equal(afterReversal.sums.reversalFen, 1000000);
  assert.equal(afterReversal.checks.I1.expectedFen, 8000000);
  assert.equal(afterReversal.pass, true);

  // 拒单 + 撤单：两笔 RELEASE 全额计入 I2，冻结归 0。
  const quote = insertQuote(db);
  const rejected = await placeOrder(db, quote.id, { requestId: 'req-rej' });
  await orderAction(db, rejected.id, 'reject', 'seller');
  const cancelled = await placeOrder(db, quote.id, { requestId: 'req-can' });
  await orderAction(db, cancelled.id, 'cancel', 'buyer');
  const body = await reconciliation(db);
  assert.equal(body.sums.freezeFen, 16000000);
  assert.equal(body.sums.releaseFen, 16000000);
  assert.equal(body.sums.inFlightFrozenFen, 0);
  assert.equal(body.checks.I2.expectedFen, 0);
  assert.equal(body.checks.I2.actualFen, 0);
  assert.deepEqual(body.account, {
    totalFen: 8000000,
    reservedFen: 0,
    availableFen: 8000000,
  });
  assert.equal(body.pass, true);
  db.close();
});

test('2.2 封顶结算：DEDUCT=frozen、waived 留痕，settled+waived=目标结算额，对账通过', async () => {
  const db = openClassroomDatabase(':memory:');
  // 装 20,050 kg（允差 30bp 内）、按装结算 8,020,000 分 > 冻结 8,000,000 分，可用 0。
  const order = await pendingBuyerOrder(db, {
    settlementKg: 20050,
    loadOverrides: { loadAfterKg: 35050 },
    unloadOverrides: { unloadBeforeKg: 35050, unloadAfterKg: 15100 },
  });
  await confirmReceipt(db, order.id);
  // 带详情的业务错误经 sendJson 返回（settlement 模块约定），探针按载荷断言。
  const blocked = settleAct(db, order.id, 'confirm-settlement');
  assert.equal(await blocked.run(), true);
  assert.equal(blocked.calls[0].status, 422);
  assert.equal(blocked.calls[0].payload.error.code, 'INSUFFICIENT_BALANCE');
  await confirmSettlement(db, order.id, { mode: 'CAP' });

  const ledger = ops(db, '/api/ledger', 'orderId=' + order.id);
  assert.equal(await ledger.run(), true);
  const deduct = ledger.calls[0].payload.entries.find((entry) => entry.type === 'DEDUCT');
  const view = ledger.calls[0].payload.order;
  assert.equal(deduct.amountFen, view.frozenFen);
  assert.equal(deduct.releasedFen, view.frozenFen);
  assert.equal(view.settledFen, 8000000);
  assert.equal(view.waivedFen, 20000);
  assert.equal(view.settledFen + view.waivedFen, 8020000);

  const body = await reconciliation(db);
  assert.deepEqual(body.account, { totalFen: 0, reservedFen: 0, availableFen: 0 });
  assert.equal(body.checks.I1.expectedFen, 0);
  assert.equal(body.checks.I2.expectedFen, 0);
  assert.equal(body.pass, true);
  db.close();
});

// ---------- 3.1 账户停用/恢复 ----------

test('3.1 停用禁新单/新到账 409、存量可完结、冲正不受限；理由审计；恢复后可新增', async () => {
  const db = openClassroomDatabase(':memory:');
  const order = await pendingBuyerOrder(db);
  await confirmReceipt(db, order.id);
  const spare = await createDeposit(db, {
    buyerId: 'buyer-01',
    paymentRef: 'PAY-DIS-01',
    amountFen: 500000,
  });
  const quote = insertQuote(db);

  // 停用：理由必填 + DISABLE 审计。
  const disabled = callModule(db, handle, {
    method: 'POST',
    path: '/api/accounts/account-01/status',
    role: 'ops',
    body: { status: 'DISABLED', reason: '风控核查，暂停新增' },
  });
  assert.equal(await disabled.run(), true);
  assert.equal(disabled.calls[0].status, 200);
  const disabledBody = disabled.calls[0].payload;
  assert.equal(disabledBody.account.status, 'DISABLED');
  assert.equal(disabledBody.event.action, 'DISABLE');
  assert.equal(disabledBody.event.reason, '风控核查，暂停新增');
  const audit = db.prepare('SELECT * FROM account_events WHERE account_id = ?').all('account-01');
  assert.equal(audit.length, 1);
  assert.equal(audit[0].action, 'DISABLE');
  assert.equal(audit[0].operator_id, 'user-ops');

  // 新单 409 ACCOUNT_DISABLED。
  const newOrder = callModule(db, handleOrders, {
    method: 'POST',
    path: '/api/orders',
    body: orderBody(quote.id, { requestId: 'req-disabled' }),
  });
  await assert.rejects(newOrder.run(), { status: 409, code: 'ACCOUNT_DISABLED' });
  // 新到账 409 ACCOUNT_DISABLED。
  const newDeposit = callModule(db, handleFunds, {
    method: 'POST',
    path: '/api/deposits',
    role: 'ops',
    body: { buyerId: 'buyer-01', paymentRef: 'PAY-DIS-02', amountFen: 100000 },
  });
  await assert.rejects(newDeposit.run(), { status: 409, code: 'ACCOUNT_DISABLED' });
  // 冲正不受停用限制。
  const reversed = await reverseDeposit(db, spare.payload.deposit.id);
  assert.equal(reversed.status, 200);
  // 存量订单可完结。
  await confirmSettlement(db, order.id);
  assert.deepEqual(accountQuery(db, 'account-01'), {
    totalFen: 0,
    reservedFen: 0,
    availableFen: 0,
  });

  // 恢复：ENABLE 审计后可新增。
  const enabled = callModule(db, handle, {
    method: 'POST',
    path: '/api/accounts/account-01/status',
    role: 'ops',
    body: { status: 'ENABLED', reason: '核查通过，恢复使用' },
  });
  assert.equal(await enabled.run(), true);
  assert.equal(enabled.calls[0].payload.account.status, 'ACTIVE');
  assert.equal(enabled.calls[0].payload.event.action, 'ENABLE');
  // 冲正也写 account_events(REVERSAL)，此处只数 DISABLE/ENABLE 两条状态审计。
  assert.equal(
    db
      .prepare(
        "SELECT COUNT(*) AS n FROM account_events WHERE account_id = ? AND action IN ('DISABLE', 'ENABLE')",
      )
      .get('account-01').n,
    2,
  );
  const depositOk = await createDeposit(db, {
    buyerId: 'buyer-01',
    paymentRef: 'PAY-DIS-03',
    amountFen: 8000000,
  });
  assert.equal(depositOk.status, 201);
  const orderOk = await placeOrder(db, quote.id, { requestId: 'req-enabled' });
  assert.equal(orderOk.status, 'PENDING_ACCEPT');
  db.close();
});

test('3.1 校验与幂等：理由必填、status 非法 422、未知账户 404、重复提交不重复审计、非运营 403', async () => {
  const db = openClassroomDatabase(':memory:');
  const missingReason = callModule(db, handle, {
    method: 'POST',
    path: '/api/accounts/account-01/status',
    role: 'ops',
    body: { status: 'DISABLED' },
  });
  await assert.rejects(missingReason.run(), { status: 400, code: 'INVALID_INPUT' });
  const badStatus = callModule(db, handle, {
    method: 'POST',
    path: '/api/accounts/account-01/status',
    role: 'ops',
    body: { status: 'FROZEN', reason: '测试' },
  });
  await assert.rejects(badStatus.run(), { status: 422, code: 'VALIDATION_FAILED' });
  const unknown = callModule(db, handle, {
    method: 'POST',
    path: '/api/accounts/account-x/status',
    role: 'ops',
    body: { status: 'DISABLED', reason: '测试' },
  });
  await assert.rejects(unknown.run(), { status: 404, code: 'NOT_FOUND' });
  const forbidden = callModule(db, handle, {
    method: 'POST',
    path: '/api/accounts/account-01/status',
    role: 'buyer',
    body: { status: 'DISABLED', reason: '测试' },
  });
  await assert.rejects(forbidden.run(), { status: 403, code: 'FORBIDDEN' });

  // 重复停用：返回当前结果，不重复写审计。
  for (let i = 0; i < 2; i += 1) {
    const attempt = callModule(db, handle, {
      method: 'POST',
      path: '/api/accounts/account-01/status',
      role: 'ops',
      body: { status: 'DISABLED', reason: '重复提交' },
    });
    assert.equal(await attempt.run(), true);
    assert.equal(attempt.calls[0].payload.account.status, 'DISABLED');
    if (i === 1) assert.equal(attempt.calls[0].payload.event, null);
  }
  assert.equal(
    db.prepare('SELECT COUNT(*) AS n FROM account_events WHERE account_id = ?').get('account-01').n,
    1,
  );

  // GET /api/accounts：三值与 accountQuery 同源。
  const list = ops(db, '/api/accounts');
  assert.equal(await list.run(), true);
  const account = list.calls[0].payload.accounts.find((row) => row.id === 'account-01');
  assert.equal(account.buyerId, 'buyer-01');
  assert.equal(account.buyerName, '课堂买家 A');
  assert.equal(account.status, 'DISABLED');
  const values = accountQuery(db, 'account-01');
  assert.equal(account.totalFen, values.totalFen);
  assert.equal(account.reservedFen, values.reservedFen);
  assert.equal(account.availableFen, values.availableFen);
  db.close();
});

// ---------- 3.2 停滞订单可见 ----------

test('3.2 停滞列表：两个确认态 + 停留时长（updated_at 派生）+ 处置动作标记；非运营 403', async () => {
  const db = openClassroomDatabase(':memory:');
  const stalledBuyer = await pendingBuyerOrder(db);
  const stalledSeller = await pendingBuyerOrder(db, {
    orderOverrides: { requestId: 'req-order-02' },
  });
  await confirmReceipt(db, stalledSeller.id);
  // 固定停留起点：待买家确认单已停留远超 1 小时。
  db.prepare('UPDATE orders SET updated_at = ? WHERE id = ?').run(
    '2026-01-01T00:00:00Z',
    stalledBuyer.id,
  );

  const attempt = ops(db, '/api/stalled-orders');
  assert.equal(await attempt.run(), true);
  const body = attempt.calls[0].payload;
  assert.equal(body.orders.length, 2);
  // 停留最久的排前面。
  assert.deepEqual(
    body.orders.map((row) => row.id),
    [stalledBuyer.id, stalledSeller.id],
  );
  const [buyerRow, sellerRow] = body.orders;
  assert.equal(buyerRow.status, 'PENDING_BUYER_CONFIRM');
  assert.equal(buyerRow.stalledSince, '2026-01-01T00:00:00Z');
  const expectedMs = Date.now() - Date.parse('2026-01-01T00:00:00Z');
  assert.ok(Math.abs(buyerRow.stalledMs - expectedMs) < 60000);
  assert.equal(buyerRow.stalledMinutes, Math.floor(buyerRow.stalledMs / 60000));
  assert.ok(buyerRow.stalledMinutes > 60);
  assert.deepEqual(buyerRow.actions, { proxyConfirm: true, forceSettle: false });
  assert.equal(buyerRow.buyerName, '课堂买家 A');
  assert.equal(buyerRow.sellerName, '课堂卖家 A');
  assert.equal(sellerRow.status, 'PENDING_SELLER_CONFIRM');
  assert.deepEqual(sellerRow.actions, { proxyConfirm: false, forceSettle: true });
  assert.ok(sellerRow.stalledMs >= 0);

  // 处置后离开停滞列表：代确认 → 强制结算完结。
  const proxy = settleAct(db, stalledBuyer.id, 'proxy-confirm', { role: 'ops' });
  assert.equal(await proxy.run(), true);
  const force = settleAct(db, stalledBuyer.id, 'force-settle', { role: 'ops' });
  assert.equal(await force.run(), true);
  const after = ops(db, '/api/stalled-orders');
  assert.equal(await after.run(), true);
  assert.deepEqual(
    after.calls[0].payload.orders.map((row) => row.id),
    [stalledSeller.id],
  );

  for (const role of ['buyer', 'seller']) {
    const forbidden = callModule(db, handle, { path: '/api/stalled-orders', role });
    await assert.rejects(forbidden.run(), { status: 403, code: 'FORBIDDEN' });
  }
  db.close();
});

// ---------- HTTP 横切与路由 ----------

test('HTTP：无 token 401、READ_ONLY 403、owns 认领范围正确', async () => {
  assert.equal(owns('/api/ledger', 'GET'), true);
  assert.equal(owns('/api/ledger/export', 'GET'), true);
  assert.equal(owns('/api/reconciliation', 'GET'), true);
  assert.equal(owns('/api/accounts', 'GET'), true);
  assert.equal(owns('/api/stalled-orders', 'GET'), true);
  assert.equal(owns('/api/accounts/account-01/status', 'POST'), true);
  assert.equal(owns('/api/accounts/account-01/status', 'GET'), false);
  assert.equal(owns('/api/ledger', 'POST'), false);
  assert.equal(owns('/api/orders', 'GET'), false);

  const path = tempDbPath();
  await withServer({ dbPath: path }, async (origin) => {
    const anonymous = await api(origin, 'GET', '/api/ledger?buyerId=buyer-01');
    assert.equal(anonymous.status, 401);
    const buyer = await api(origin, 'GET', '/api/reconciliation?buyerId=buyer-01', {
      token: 'classroom-buyer',
    });
    assert.equal(buyer.status, 403);
    assert.equal(buyer.body.error.code, 'FORBIDDEN');
    const empty = await api(origin, 'GET', '/api/ledger?buyerId=buyer-01', {
      token: 'classroom-ops',
    });
    assert.equal(empty.status, 200);
    assert.deepEqual(empty.body.entries, []);
    const fresh = await api(origin, 'GET', '/api/reconciliation?buyerId=buyer-01', {
      token: 'classroom-ops',
    });
    assert.equal(fresh.status, 200);
    assert.equal(fresh.body.pass, true);
  });
  await withServer({ dbPath: path, readOnly: true }, async (origin) => {
    const blocked = await api(origin, 'POST', '/api/accounts/account-01/status', {
      token: 'classroom-ops',
      body: { status: 'DISABLED', reason: '只读实例' },
    });
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.error.code, 'READ_ONLY');
    // 只读实例对账查询仍可用。
    const view = await api(origin, 'GET', '/api/reconciliation?buyerId=buyer-01', {
      token: 'classroom-ops',
    });
    assert.equal(view.status, 200);
  });
});
