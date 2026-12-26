// 任务 05 结算模块测试：买家确认收货与补差授权、最终确认单事务扣款、
// 角色隔离与幂等（含并发）、补差三路径（自动补差/封顶/等待补款）、
// 运营代确认与强制结算（add-settlement-module tasks 1.1–3.2）。
// 造数复用订单/履约模块真实链路：入账→报价→下单→接单→报备→配送→装货→卸货→提交结算量。
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

import { findIdentity } from '../server/bootstrap.js';
import { openClassroomDatabase } from '../server/database.js';
import { createClassroomServer } from '../server/index.js';
import { accountQuery, appendLedger } from '../server/trading/funds.js';
import { handle as handleFulfillment } from '../server/trading/fulfillment.js';
import { writeTransaction } from '../server/trading/helpers.js';
import { handle as handleOrders } from '../server/trading/orders.js';
import { handle, owns } from '../server/trading/settlement.js';

const tempDirectories = [];
// Windows 下 SQLite 文件关闭后才解锁，全部测试结束后再清理临时目录。
after(() => {
  for (const directory of tempDirectories)
    rmSync(directory, { force: true, recursive: true, maxRetries: 10, retryDelay: 100 });
});

function tempDbPath() {
  const directory = mkdtempSync(join(tmpdir(), 'lngmart-settlement-'));
  tempDirectories.push(directory);
  return join(directory, 'classroom.sqlite');
}

async function withServer(options, run) {
  const server = createClassroomServer(options);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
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

async function accept(db, orderId) {
  const attempt = callModule(db, handleOrders, {
    method: 'POST',
    path: '/api/orders/' + orderId + '/accept',
    role: 'seller',
  });
  assert.equal(await attempt.run(), true);
  assert.equal(attempt.calls[0].status, 200);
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

// 履约动作探针（造数用）。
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
// 默认配送 20,000 kg、允差 30bp、按装口径、装 20,000 / 卸 19,900。
async function pendingBuyerOrder(db, options = {}) {
  const {
    basis = 'LOADED_WEIGHT',
    settlementKg = 20000,
    loadOverrides = {},
    unloadOverrides = {},
    depositFen = 8000000,
    orderOverrides = {},
  } = options;
  if (basis !== 'LOADED_WEIGHT')
    db.prepare('UPDATE contracts SET settlement_basis = ? WHERE id = ?').run(basis, 'contract-01');
  deposit(db, depositFen);
  const quote = insertQuote(db);
  const order = await placeOrder(db, quote.id, orderOverrides);
  await accept(db, order.id);
  await okF(db, order.id, 'vehicle', { body: vehicleBody });
  await okF(db, order.id, 'dispatch');
  await okF(db, order.id, 'load', { body: loadBody(loadOverrides) });
  await okF(db, order.id, 'unload', { role: 'buyer', body: unloadBody(unloadOverrides) });
  await okF(db, order.id, 'fulfillment', { body: { settlementKg } });
  return order;
}

// 超装补差夹具：装 20,050 kg（上限 20,060 内）、卸 19,950 kg；
// 按装结算 20,050 kg → 8,020,000 分，冻结 8,000,000 分，补差 20,000 分（200 元）。
const overloadOptions = {
  settlementKg: 20050,
  loadOverrides: { loadAfterKg: 35050 },
  unloadOverrides: { unloadBeforeKg: 35050, unloadAfterKg: 15100 },
};

// 结算动作探针：成功与带详情的业务错误都经 sendJson 返回；
// 403/404/409 等 TradingError 由 router 转换，探针中按抛出断言。
function act(db, orderId, action, { role = 'seller', body } = {}) {
  return callModule(db, handle, {
    method: 'POST',
    path: '/api/orders/' + orderId + '/' + action,
    body,
    role,
  });
}

async function ok(db, orderId, action, options = {}) {
  const attempt = act(db, orderId, action, options);
  assert.equal(await attempt.run(), true);
  return attempt.calls[0];
}

async function fails(db, orderId, action, options, status, code) {
  const attempt = act(db, orderId, action, options);
  await assert.rejects(
    attempt.run(),
    (error) => error.status === status && error.code === code,
    action + ' 应 ' + status + ' ' + code,
  );
}

async function detail(db, orderId, role = 'buyer') {
  const attempt = callModule(db, handleOrders, { path: '/api/orders/' + orderId, role });
  assert.equal(await attempt.run(), true);
  return attempt.calls[0].payload;
}

function orderRow(db, orderId) {
  return db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
}

function events(db, orderId) {
  return db
    .prepare('SELECT * FROM order_events WHERE order_id = ? ORDER BY created_at, rowid')
    .all(orderId);
}

function ledgerOf(db, orderId) {
  return db.prepare('SELECT * FROM ledger_entries WHERE order_id = ? ORDER BY rowid').all(orderId);
}

function deducts(db, orderId) {
  return ledgerOf(db, orderId).filter((entry) => entry.type === 'DEDUCT');
}

// 第二个买家（归属 404 校验用）。
function addSecondBuyer(db) {
  db.exec("INSERT INTO buyers VALUES ('buyer-02', '课堂买家 B', 'APPROVED')");
  db.exec(
    "INSERT INTO identities VALUES ('user-buyer-2', 'buyer', 'buyer-02', '采购同学 B', 'classroom-buyer-2')",
  );
}

test('owns 纯函数：只认领四个结算端点，不认领订单/履约/底座路径', () => {
  for (const action of ['confirm-receipt', 'confirm-settlement', 'proxy-confirm', 'force-settle'])
    assert.equal(owns('/api/orders/order-01/' + action, 'POST'), true, action);
  for (const [path, method] of [
    ['/api/orders/order-01/confirm-receipt', 'GET'],
    ['/api/orders/order-01/confirm-settlement', 'PUT'],
    ['/api/orders/order-01/proxy-confirm', 'DELETE'],
    ['/api/orders/order-01/force-settle', 'GET'],
    ['/api/orders/order-01/accept', 'POST'],
    ['/api/orders/order-01/fulfillment', 'POST'],
    ['/api/orders/order-01', 'GET'],
    ['/api/orders', 'POST'],
    ['/api/deposits', 'POST'],
    ['/api/bootstrap', 'GET'],
    ['/api/orders/order-01/unknown', 'POST'],
  ])
    assert.equal(owns(path, method), false, method + ' ' + path);
});

test('1.1 确认收货：口径对照/预计扣款/超差二次确认，冻结不变、授权记录、重放与读回', async (t) => {
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  const order = await pendingBuyerOrder(db);

  // 卖家/运营替买家确认 → 403 FORBIDDEN_ROLE，状态与资金不变。
  await fails(db, order.id, 'confirm-receipt', { role: 'seller' }, 403, 'FORBIDDEN_ROLE');
  await fails(db, order.id, 'confirm-receipt', { role: 'ops' }, 403, 'FORBIDDEN_ROLE');
  assert.equal(orderRow(db, order.id).status, 'PENDING_BUYER_CONFIRM');

  const confirmed = await ok(db, order.id, 'confirm-receipt', { role: 'buyer' });
  assert.equal(confirmed.status, 200);
  assert.equal(confirmed.payload.order.status, 'PENDING_SELLER_CONFIRM');
  // 口径对照：按装 80,000 元 / 按卸 79,600 元；预计扣款 = 结算金额。
  const confirmation = confirmed.payload.confirmation;
  assert.equal(confirmation.loadedKg, 20000);
  assert.equal(confirmation.unloadedKg, 19900);
  assert.equal(confirmation.loadedAmountFen, 8000000);
  assert.equal(confirmation.unloadedAmountFen, 7960000);
  assert.equal(confirmation.settlementAmountFen, 8000000);
  assert.equal(confirmation.expectedDeductFen, 8000000);
  assert.equal(confirmation.differenceKg, 100);
  assert.equal(confirmation.differenceBp, 50);
  assert.equal(confirmation.overTolerance, true);
  assert.equal(confirmation.secondConfirmationRequired, true);
  assert.equal(confirmation.topUpFen, 0);
  assert.equal(confirmed.payload.order.topUpAuthorizedFen, 0);
  // 冻结与资金不变。
  assert.deepEqual(accountQuery(db, 'account-01'), {
    totalFen: 8000000,
    reservedFen: 8000000,
    availableFen: 0,
  });
  const receiptEvents = events(db, order.id).filter((e) => e.action === 'CONFIRM_RECEIPT');
  assert.equal(receiptEvents.length, 1);
  assert.equal(JSON.parse(receiptEvents[0].detail_json).settlementAmountFen, 8000000);

  // 重复确认重放：200 当前结果，不重复写事件。
  const replay = await ok(db, order.id, 'confirm-receipt', { role: 'buyer' });
  assert.equal(replay.status, 200);
  assert.equal(replay.payload.order.status, 'PENDING_SELLER_CONFIRM');
  assert.equal(events(db, order.id).filter((e) => e.action === 'CONFIRM_RECEIPT').length, 1);

  // 刷新读回：详情含状态与授权额。
  const view = await detail(db, order.id);
  assert.equal(view.order.status, 'PENDING_SELLER_CONFIRM');
  assert.equal(view.settlement.topUpAuthorizedFen, 0);

  // 偏差内订单（卸 19,990，差 10 kg ≤ 30bp×20,000=60 kg）：不要求二次确认。
  deposit(db);
  const quote2 = insertQuote(db);
  const calm = await placeOrder(db, quote2.id, { requestId: 'req-order-02' });
  await accept(db, calm.id);
  await okF(db, calm.id, 'vehicle', { body: vehicleBody });
  await okF(db, calm.id, 'dispatch');
  await okF(db, calm.id, 'load', { body: loadBody() });
  await okF(db, calm.id, 'unload', { role: 'buyer', body: unloadBody({ unloadAfterKg: 15010 }) });
  await okF(db, calm.id, 'fulfillment', { body: { settlementKg: 20000 } });
  const calmConfirmed = await ok(db, calm.id, 'confirm-receipt', { role: 'buyer' });
  assert.equal(calmConfirmed.payload.confirmation.overTolerance, false);
  assert.equal(calmConfirmed.payload.confirmation.secondConfirmationRequired, false);
});

test('1.2 最终确认按装：DEDUCT 8,000,000 分、total=0/reserved=0/可用 0，冗余与快照齐全', async (t) => {
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  const order = await pendingBuyerOrder(db);
  await ok(db, order.id, 'confirm-receipt', { role: 'buyer' });

  const settled = await ok(db, order.id, 'confirm-settlement', { role: 'seller' });
  assert.equal(settled.status, 200);
  assert.equal(settled.payload.order.status, 'COMPLETED');
  assert.equal(settled.payload.order.settledFen, 8000000);
  assert.equal(settled.payload.order.waivedFen, 0);
  assert.equal(settled.payload.settlement.settlementKg, 20000);
  assert.equal(settled.payload.settlement.deduct.amountFen, 8000000);
  assert.equal(settled.payload.settlement.deduct.releasedFen, 8000000);
  assert.equal(settled.payload.settlement.deduct.balanceAfterFen, 0);
  assert.deepEqual(accountQuery(db, 'account-01'), {
    totalFen: 0,
    reservedFen: 0,
    availableFen: 0,
  });
  const rows = deducts(db, order.id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].amount_fen, 8000000);
  assert.equal(rows[0].released_fen, 8000000);
  assert.equal(rows[0].settlement_kg, 20000);
  assert.equal(rows[0].unit_price_fen_per_ton, 400000);
  assert.equal(rows[0].balance_after_fen, 0);
  const settleEvent = events(db, order.id).find((e) => e.action === 'CONFIRM_SETTLEMENT');
  assert.equal(JSON.parse(settleEvent.detail_json).settledFen, 8000000);
  // 完成后本单不再占用冻结，待补款标记撤下。
  assert.equal(settled.payload.flags.top_up_pending, false);
});

test('1.2 最终确认按卸 19,900：DEDUCT 7,960,000 分、total=40,000 分、差额 400 元回可用', async (t) => {
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  const order = await pendingBuyerOrder(db, { basis: 'UNLOADED_WEIGHT', settlementKg: 19900 });
  const confirmed = await ok(db, order.id, 'confirm-receipt', { role: 'buyer' });
  assert.equal(confirmed.payload.confirmation.settlementAmountFen, 7960000);
  assert.equal(confirmed.payload.confirmation.topUpFen, 0);

  const settled = await ok(db, order.id, 'confirm-settlement', { role: 'seller' });
  assert.equal(settled.payload.order.settledFen, 7960000);
  assert.equal(settled.payload.order.waivedFen, 0);
  assert.equal(settled.payload.settlement.deduct.releasedFen, 8000000);
  assert.deepEqual(accountQuery(db, 'account-01'), {
    totalFen: 40000,
    reservedFen: 0,
    availableFen: 40000,
  });
  const rows = deducts(db, order.id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].amount_fen, 7960000);
  assert.equal(rows[0].settlement_kg, 19900);
});

test('1.3 隔离与幂等：替确认 403、跳确认 409、归属 404、并发重复只扣一次返回首次结果', async (t) => {
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  addSecondBuyer(db);
  const order = await pendingBuyerOrder(db);

  // 卖家跳过买家确认直接最终确认 → 409 INVALID_STATE。
  await fails(db, order.id, 'confirm-settlement', { role: 'seller' }, 409, 'INVALID_STATE');
  // 买家/运营替卖家最终确认 → 403 FORBIDDEN_ROLE。
  await fails(db, order.id, 'confirm-settlement', { role: 'buyer' }, 403, 'FORBIDDEN_ROLE');
  await fails(db, order.id, 'confirm-settlement', { role: 'ops' }, 403, 'FORBIDDEN_ROLE');
  // 非本主体买家 → 404。
  await fails(db, order.id, 'confirm-receipt', { role: 'buyer-2' }, 404, 'NOT_FOUND');
  assert.equal(orderRow(db, order.id).status, 'PENDING_BUYER_CONFIRM');
  assert.deepEqual(accountQuery(db, 'account-01'), {
    totalFen: 8000000,
    reservedFen: 8000000,
    availableFen: 0,
  });

  await ok(db, order.id, 'confirm-receipt', { role: 'buyer' });
  // 并发重复最终确认：只扣一次款、一条 DEDUCT，两个响应一致。
  const first = act(db, order.id, 'confirm-settlement', { role: 'seller' });
  const second = act(db, order.id, 'confirm-settlement', { role: 'seller' });
  assert.equal(await first.run(), true);
  assert.equal(await second.run(), true);
  assert.equal(first.calls[0].status, 200);
  assert.equal(second.calls[0].status, 200);
  assert.deepEqual(second.calls[0].payload, first.calls[0].payload);
  assert.equal(deducts(db, order.id).length, 1);
  assert.deepEqual(accountQuery(db, 'account-01'), {
    totalFen: 0,
    reservedFen: 0,
    availableFen: 0,
  });
  // 完成后串行重复：仍返回首次结果；运营 force-settle 重放同样不重复扣款。
  const again = await ok(db, order.id, 'confirm-settlement', { role: 'seller' });
  assert.deepEqual(again.payload, first.calls[0].payload);
  const forceReplay = await ok(db, order.id, 'force-settle', { role: 'ops' });
  assert.deepEqual(forceReplay.payload, first.calls[0].payload);
  assert.equal(deducts(db, order.id).length, 1);
  assert.equal(events(db, order.id).filter((e) => e.action === 'CONFIRM_SETTLEMENT').length, 1);
});

test('2.1 自动补差：授权且可用足，扣结算全额 8,020,000 分，DEDUCT 留痕补差 20,000 分', async (t) => {
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  const order = await pendingBuyerOrder(db, overloadOptions);
  deposit(db, 100000); // 追加 1,000 元可用余额。
  const confirmed = await ok(db, order.id, 'confirm-receipt', { role: 'buyer' });
  assert.equal(confirmed.payload.confirmation.settlementAmountFen, 8020000);
  assert.equal(confirmed.payload.confirmation.topUpFen, 20000);
  assert.equal(confirmed.payload.order.topUpAuthorizedFen, 20000);
  assert.match(confirmed.payload.confirmation.authorizationNote, /补差 200 元/);
  assert.equal(confirmed.payload.flags.top_up_pending, true);

  const settled = await ok(db, order.id, 'confirm-settlement', { role: 'seller' });
  assert.equal(settled.payload.order.status, 'COMPLETED');
  assert.equal(settled.payload.order.settledFen, 8020000);
  assert.equal(settled.payload.order.waivedFen, 0);
  assert.equal(settled.payload.settlement.topUpFen, 20000);
  const rows = deducts(db, order.id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].amount_fen, 8020000);
  assert.equal(rows[0].released_fen, 8000000);
  assert.match(rows[0].note, /补差 200 元/);
  const detailJson = JSON.parse(
    events(db, order.id).find((e) => e.action === 'CONFIRM_SETTLEMENT').detail_json,
  );
  assert.equal(detailJson.topUpFen, 20000);
  assert.equal(detailJson.branch, 'AUTO_TOP_UP');
  assert.deepEqual(accountQuery(db, 'account-01'), {
    totalFen: 80000,
    reservedFen: 0,
    availableFen: 80000,
  });
});

test('2.1 余额不足：未选 CAP → 422 附缺口与选项资金不变；mode=CAP → 封顶 waived 留痕', async (t) => {
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  const order = await pendingBuyerOrder(db, overloadOptions);
  await ok(db, order.id, 'confirm-receipt', { role: 'buyer' });

  // 未选 CAP：422 INSUFFICIENT_BALANCE，附缺口与封顶/补款选项；资金与冻结不变。
  const blocked = await ok(db, order.id, 'confirm-settlement', { role: 'seller' });
  assert.equal(blocked.status, 422);
  assert.equal(blocked.payload.error.code, 'INSUFFICIENT_BALANCE');
  assert.equal(blocked.payload.error.shortfallFen, 20000);
  assert.equal(blocked.payload.error.topUpFen, 20000);
  assert.equal(blocked.payload.error.availableFen, 0);
  assert.deepEqual(blocked.payload.error.options, ['CAP', 'WAIT_TOP_UP']);
  assert.equal(orderRow(db, order.id).status, 'PENDING_SELLER_CONFIRM');
  assert.deepEqual(accountQuery(db, 'account-01'), {
    totalFen: 8000000,
    reservedFen: 8000000,
    availableFen: 0,
  });
  assert.equal(deducts(db, order.id).length, 0);
  // 待补款派生标记与缺口展示。
  const view = await detail(db, order.id, 'seller');
  assert.equal(view.flags.top_up_pending, true);
  assert.equal(view.flags.topUpPendingFen, 20000);

  // 非法 mode → 422；多余字段 → 400。
  await fails(
    db,
    order.id,
    'confirm-settlement',
    { role: 'seller', body: { mode: 'FULL' } },
    422,
    'VALIDATION_FAILED',
  );
  await fails(
    db,
    order.id,
    'confirm-settlement',
    { role: 'seller', body: { mode: 'CAP', extra: 1 } },
    400,
    'INVALID_INPUT',
  );

  // mode=CAP：settled=frozen、waived=结算−冻结留痕，订单完成。
  const capped = await ok(db, order.id, 'confirm-settlement', {
    role: 'seller',
    body: { mode: 'CAP' },
  });
  assert.equal(capped.status, 200);
  assert.equal(capped.payload.order.status, 'COMPLETED');
  assert.equal(capped.payload.order.settledFen, 8000000);
  assert.equal(capped.payload.order.waivedFen, 20000);
  assert.equal(capped.payload.settlement.settlementAmountFen, 8020000);
  const rows = deducts(db, order.id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].amount_fen, 8000000);
  assert.equal(rows[0].released_fen, 8000000);
  assert.match(rows[0].note, /放弃超额 200 元/);
  assert.deepEqual(accountQuery(db, 'account-01'), {
    totalFen: 0,
    reservedFen: 0,
    availableFen: 0,
  });
  // 重放返回首次封顶结果。
  const replay = await ok(db, order.id, 'confirm-settlement', { role: 'seller' });
  assert.deepEqual(replay.payload, capped.payload);
  assert.equal(orderRow(db, order.id).waived_fen, 20000);
});

test('2.2 等待补款：阻断后保持待卖家确认，运营补款后重试成功；19,950 kg 非整吨无假性补差', async (t) => {
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  const order = await pendingBuyerOrder(db, overloadOptions);
  await ok(db, order.id, 'confirm-receipt', { role: 'buyer' });
  const blocked = await ok(db, order.id, 'confirm-settlement', { role: 'seller' });
  assert.equal(blocked.status, 422);
  assert.equal(orderRow(db, order.id).status, 'PENDING_SELLER_CONFIRM');
  assert.match(blocked.payload.error.guidance, /补款/);

  // 运营登记补款 200 元后重试：自动补差成功，账务不为负。
  deposit(db, 20000);
  const settled = await ok(db, order.id, 'confirm-settlement', { role: 'seller' });
  assert.equal(settled.status, 200);
  assert.equal(settled.payload.order.status, 'COMPLETED');
  assert.equal(settled.payload.order.settledFen, 8020000);
  assert.deepEqual(accountQuery(db, 'account-01'), {
    totalFen: 0,
    reservedFen: 0,
    availableFen: 0,
  });
  assert.equal(deducts(db, order.id).length, 1);

  // 19,950 kg 非整吨（按卸口径）：U3 精确 7,980,000 分 ≤ 冻结，无假性补差。
  deposit(db);
  const quote2 = insertQuote(db);
  db.prepare(
    "UPDATE contracts SET settlement_basis = 'UNLOADED_WEIGHT' WHERE id = 'contract-01'",
  ).run();
  const odd = await placeOrder(db, quote2.id, { requestId: 'req-order-02' });
  await accept(db, odd.id);
  await okF(db, odd.id, 'vehicle', { body: vehicleBody });
  await okF(db, odd.id, 'dispatch');
  await okF(db, odd.id, 'load', { body: loadBody() });
  await okF(db, odd.id, 'unload', { role: 'buyer', body: unloadBody({ unloadAfterKg: 15050 }) });
  await okF(db, odd.id, 'fulfillment', { body: { settlementKg: 19950 } });
  const confirmed = await ok(db, odd.id, 'confirm-receipt', { role: 'buyer' });
  assert.equal(confirmed.payload.confirmation.settlementAmountFen, 7980000);
  assert.equal(confirmed.payload.confirmation.topUpFen, 0);
  assert.equal(confirmed.payload.flags.top_up_pending, false);
  const oddSettled = await ok(db, odd.id, 'confirm-settlement', { role: 'seller' });
  assert.equal(oddSettled.payload.order.settledFen, 7980000);
  assert.equal(oddSettled.payload.order.waivedFen, 0);
  assert.deepEqual(accountQuery(db, 'account-01'), {
    totalFen: 20000,
    reservedFen: 0,
    availableFen: 20000,
  });
});

test('3.1 代确认：PROXY_CONFIRM 留痕、无补差授权，可用充足也不自动补差，只能 CAP 或等待', async (t) => {
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  const order = await pendingBuyerOrder(db, overloadOptions);
  deposit(db, 100000); // 可用充足，但代确认不产生授权。

  // 买家/卖家不能走代确认通道 → 403。
  await fails(db, order.id, 'proxy-confirm', { role: 'buyer' }, 403, 'FORBIDDEN_ROLE');
  await fails(db, order.id, 'proxy-confirm', { role: 'seller' }, 403, 'FORBIDDEN_ROLE');

  const proxied = await ok(db, order.id, 'proxy-confirm', { role: 'ops' });
  assert.equal(proxied.status, 200);
  assert.equal(proxied.payload.order.status, 'PENDING_SELLER_CONFIRM');
  assert.equal(proxied.payload.order.topUpAuthorizedFen, null);
  assert.equal(orderRow(db, order.id).top_up_authorized_fen, null);
  const proxyEvent = events(db, order.id).find((e) => e.action === 'PROXY_CONFIRM');
  assert.equal(proxyEvent.actor_role, 'ops');
  assert.equal(JSON.parse(proxyEvent.detail_json).topUpAuthorizedFen, null);
  // 冻结不变。
  assert.deepEqual(accountQuery(db, 'account-01'), {
    totalFen: 8100000,
    reservedFen: 8000000,
    availableFen: 100000,
  });

  // 可用充足但未授权：不自动补差 → 422 TOP_UP_NOT_AUTHORIZED，资金不变。
  const blocked = await ok(db, order.id, 'confirm-settlement', { role: 'seller' });
  assert.equal(blocked.status, 422);
  assert.equal(blocked.payload.error.code, 'TOP_UP_NOT_AUTHORIZED');
  assert.deepEqual(blocked.payload.error.options, ['CAP', 'WAIT_TOP_UP']);
  assert.equal(orderRow(db, order.id).status, 'PENDING_SELLER_CONFIRM');
  assert.equal(deducts(db, order.id).length, 0);
  assert.deepEqual(accountQuery(db, 'account-01'), {
    totalFen: 8100000,
    reservedFen: 8000000,
    availableFen: 100000,
  });

  // 只能封顶结算。
  const capped = await ok(db, order.id, 'confirm-settlement', {
    role: 'seller',
    body: { mode: 'CAP' },
  });
  assert.equal(capped.payload.order.settledFen, 8000000);
  assert.equal(capped.payload.order.waivedFen, 20000);
  assert.deepEqual(accountQuery(db, 'account-01'), {
    totalFen: 100000,
    reservedFen: 0,
    availableFen: 100000,
  });
  assert.equal(deducts(db, order.id).length, 1);

  // 买家已亲自确认后运营重复 proxy-confirm：重放不覆盖既有授权。
  const db2 = openClassroomDatabase(':memory:');
  t.after(() => db2.close());
  const order2 = await pendingBuyerOrder(db2, overloadOptions);
  await ok(db2, order2.id, 'confirm-receipt', { role: 'buyer' });
  const replay = await ok(db2, order2.id, 'proxy-confirm', { role: 'ops' });
  assert.equal(replay.status, 200);
  assert.equal(orderRow(db2, order2.id).top_up_authorized_fen, 20000);
  assert.equal(events(db2, order2.id).filter((e) => e.action === 'PROXY_CONFIRM').length, 0);
});

test('3.2 强制结算：按买家已确认结算量、账务与最终确认一致、FORCE_SETTLE 留痕、一单一 DEDUCT', async (t) => {
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  const order = await pendingBuyerOrder(db, { basis: 'UNLOADED_WEIGHT', settlementKg: 19900 });

  // 买家未确认（PENDING_BUYER_CONFIRM）不能强制结算 → 409。
  await fails(db, order.id, 'force-settle', { role: 'ops' }, 409, 'INVALID_STATE');
  await fails(db, order.id, 'force-settle', { role: 'seller' }, 403, 'FORBIDDEN_ROLE');
  await ok(db, order.id, 'confirm-receipt', { role: 'buyer' });

  const forced = await ok(db, order.id, 'force-settle', { role: 'ops' });
  assert.equal(forced.status, 200);
  assert.equal(forced.payload.order.status, 'COMPLETED');
  assert.equal(forced.payload.order.settlementKg, 19900);
  assert.equal(forced.payload.order.settledFen, 7960000);
  assert.equal(forced.payload.settlement.deduct.releasedFen, 8000000);
  // 账务与正常最终确认一致：DEDUCT 7,960,000、total=40,000、差额回可用。
  assert.deepEqual(accountQuery(db, 'account-01'), {
    totalFen: 40000,
    reservedFen: 0,
    availableFen: 40000,
  });
  const rows = deducts(db, order.id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].amount_fen, 7960000);
  assert.equal(rows[0].settlement_kg, 19900);
  const forceEvent = events(db, order.id).find((e) => e.action === 'FORCE_SETTLE');
  assert.equal(forceEvent.actor_role, 'ops');
  assert.equal(JSON.parse(forceEvent.detail_json).settledFen, 7960000);
  // 重复强制结算/卖家最终确认：重放首次结果，仍一条 DEDUCT。
  const replay = await ok(db, order.id, 'force-settle', { role: 'ops' });
  assert.deepEqual(replay.payload, forced.payload);
  const sellerReplay = await ok(db, order.id, 'confirm-settlement', { role: 'seller' });
  assert.deepEqual(sellerReplay.payload, forced.payload);
  assert.equal(deducts(db, order.id).length, 1);

  // 补差不足场景强制结算可 mode=CAP：waived 留痕、账务不为负。
  const db2 = openClassroomDatabase(':memory:');
  t.after(() => db2.close());
  const over = await pendingBuyerOrder(db2, overloadOptions);
  await ok(db2, over.id, 'confirm-receipt', { role: 'buyer' });
  const blocked = await ok(db2, over.id, 'force-settle', { role: 'ops' });
  assert.equal(blocked.status, 422);
  assert.equal(blocked.payload.error.code, 'INSUFFICIENT_BALANCE');
  const capped = await ok(db2, over.id, 'force-settle', { role: 'ops', body: { mode: 'CAP' } });
  assert.equal(capped.payload.order.settledFen, 8000000);
  assert.equal(capped.payload.order.waivedFen, 20000);
  assert.deepEqual(accountQuery(db2, 'account-01'), {
    totalFen: 0,
    reservedFen: 0,
    availableFen: 0,
  });
  assert.equal(deducts(db2, over.id).length, 1);
});

test('HTTP：确认收货→最终确认全链路，重启读回；READ_ONLY 403、无 token 401', async () => {
  const path = tempDbPath();
  let orderId;
  await withServer({ dbPath: path }, async (origin) => {
    const deposited = await api(origin, 'POST', '/api/deposits', {
      token: 'classroom-ops',
      body: { buyerId: 'buyer-01', paymentRef: 'PAY-SET-01', amountFen: 8000000 },
    });
    assert.equal(deposited.status, 201);
    const quote = await api(origin, 'POST', '/api/quotes', {
      token: 'classroom-seller',
      body: {
        requestId: 'req-set-quote',
        sourceSiteId: 'source-01',
        exWorksFenPerTon: 380000,
        supplyKg: 40000,
        pickupModes: 'BOTH',
        expiresAt: '2099-12-31T00:00:00Z',
      },
    });
    assert.equal(quote.status, 201);
    const created = await api(origin, 'POST', '/api/orders', {
      token: 'classroom-buyer',
      body: orderBody(quote.body.id, { requestId: 'req-set-order' }),
    });
    assert.equal(created.status, 201);
    orderId = created.body.order.id;
    await api(origin, 'POST', '/api/orders/' + orderId + '/accept', { token: 'classroom-seller' });
    await api(origin, 'POST', '/api/orders/' + orderId + '/vehicle', {
      token: 'classroom-seller',
      body: vehicleBody,
    });
    await api(origin, 'POST', '/api/orders/' + orderId + '/dispatch', {
      token: 'classroom-seller',
    });
    await api(origin, 'POST', '/api/orders/' + orderId + '/load', {
      token: 'classroom-seller',
      body: loadBody(),
    });
    await api(origin, 'POST', '/api/orders/' + orderId + '/unload', {
      token: 'classroom-buyer',
      body: unloadBody(),
    });
    await api(origin, 'POST', '/api/orders/' + orderId + '/fulfillment', {
      token: 'classroom-seller',
      body: { settlementKg: 20000 },
    });
    // 卖家替买家确认 → 403 FORBIDDEN_ROLE。
    const forbidden = await api(origin, 'POST', '/api/orders/' + orderId + '/confirm-receipt', {
      token: 'classroom-seller',
    });
    assert.equal(forbidden.status, 403);
    assert.equal(forbidden.body.error.code, 'FORBIDDEN_ROLE');
    const confirmed = await api(origin, 'POST', '/api/orders/' + orderId + '/confirm-receipt', {
      token: 'classroom-buyer',
    });
    assert.equal(confirmed.status, 200);
    assert.equal(confirmed.body.order.status, 'PENDING_SELLER_CONFIRM');
    assert.equal(confirmed.body.confirmation.loadedAmountFen, 8000000);
    assert.equal(confirmed.body.confirmation.unloadedAmountFen, 7960000);
    const settled = await api(origin, 'POST', '/api/orders/' + orderId + '/confirm-settlement', {
      token: 'classroom-seller',
    });
    assert.equal(settled.status, 200);
    assert.equal(settled.body.order.status, 'COMPLETED');
    assert.equal(settled.body.settlement.deduct.amountFen, 8000000);
    // 重复最终确认：返回首次结果。
    const again = await api(origin, 'POST', '/api/orders/' + orderId + '/confirm-settlement', {
      token: 'classroom-seller',
    });
    assert.equal(again.status, 200);
    assert.deepEqual(again.body, settled.body);
    // 无 token 401。
    const anonymous = await api(
      origin,
      'POST',
      '/api/orders/' + orderId + '/confirm-settlement',
      {},
    );
    assert.equal(anonymous.status, 401);
  });
  // 重启后刷新读回：完成状态、结算金额与 DEDUCT 流水持久化。
  await withServer({ dbPath: path }, async (origin) => {
    const view = await api(origin, 'GET', '/api/orders/' + orderId, { token: 'classroom-buyer' });
    assert.equal(view.status, 200);
    assert.equal(view.body.order.status, 'COMPLETED');
    assert.equal(view.body.order.settledFen, 8000000);
    assert.equal(view.body.settlement.waivedFen, 0);
    const deduct = view.body.ledger.filter((entry) => entry.type === 'DEDUCT');
    assert.equal(deduct.length, 1);
    assert.equal(deduct[0].releasedFen, 8000000);
    assert.equal(deduct[0].balanceAfterFen, 0);
  });
  await withServer({ dbPath: path, readOnly: true }, async (origin) => {
    const blocked = await api(origin, 'POST', '/api/orders/' + orderId + '/force-settle', {
      token: 'classroom-ops',
    });
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.error.code, 'READ_ONLY');
  });
});
