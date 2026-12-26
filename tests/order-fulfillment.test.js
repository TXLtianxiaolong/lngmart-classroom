// 任务 04 履约模块测试：报备/修改与开始履约、装货上限、买家卸货与验封、
// 版本化与撤回重提一次、结算量口径校验与派生标记（add-fulfillment-module tasks 1.1–3.2）。
// ADJUDICATED 例外含夹具单元预检与真实 HTTP 全链路联测（异议→裁决→撤回重提）。
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

import { findIdentity } from '../server/bootstrap.js';
import { openClassroomDatabase } from '../server/database.js';
import { createClassroomServer } from '../server/index.js';
import { appendLedger } from '../server/trading/funds.js';
import {
  currentFulfillment,
  expectedSettlementKg,
  fulfillmentVersions,
  handle,
  owns,
} from '../server/trading/fulfillment.js';
import { writeTransaction } from '../server/trading/helpers.js';
import { derivedFlags, handle as handleOrders } from '../server/trading/orders.js';

const tempDirectories = [];
// Windows 下 SQLite 文件关闭后才解锁，全部测试结束后再清理临时目录。
after(() => {
  for (const directory of tempDirectories)
    rmSync(directory, { force: true, recursive: true, maxRetries: 10, retryDelay: 100 });
});

function tempDbPath() {
  const directory = mkdtempSync(join(tmpdir(), 'lngmart-fulfillment-'));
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

// 课堂基准报价夹具：出厂 3,800 元/吨，source-01→address-01 运价 200 元/吨。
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

// 履约动作探针：成功返回响应，业务错误按 TradingError/CatalogError 抛出。
function act(db, orderId, action, { role = 'seller', body, method = 'POST', query = '' } = {}) {
  return callModule(db, handle, {
    method,
    path: '/api/orders/' + orderId + '/' + action,
    query,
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

function versions(db, orderId) {
  return db.prepare('SELECT * FROM fulfillments WHERE order_id = ? ORDER BY version').all(orderId);
}

function events(db, orderId) {
  return db
    .prepare('SELECT * FROM order_events WHERE order_id = ? ORDER BY created_at, rowid')
    .all(orderId);
}

function ledgerOf(db, orderId) {
  return db.prepare('SELECT * FROM ledger_entries WHERE order_id = ? ORDER BY rowid').all(orderId);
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

// 造数：入账→报价→下单→接单（默认配送 20,000 kg、允差 30bp、按装口径）。
async function acceptedOrder(db, overrides = {}) {
  deposit(db);
  const quote = insertQuote(db);
  const order = await placeOrder(db, quote.id, overrides);
  await accept(db, order.id);
  return order;
}

// 造数：已报备并开始履约（FULFILLING）的配送单。
async function fulfillingOrder(db, overrides = {}) {
  const order = await acceptedOrder(db, overrides);
  await ok(db, order.id, 'vehicle', { body: vehicleBody });
  await ok(db, order.id, 'dispatch');
  return order;
}

// 造数：已装货 20,000 kg 的配送单。
async function loadedOrder(db, overrides = {}) {
  const order = await fulfillingOrder(db, overrides);
  await ok(db, order.id, 'load', { body: loadBody() });
  return order;
}

// 第二个买家（归属 404 校验用）。
function addSecondBuyer(db) {
  db.exec("INSERT INTO buyers VALUES ('buyer-02', '课堂买家 B', 'APPROVED')");
  db.exec(
    "INSERT INTO identities VALUES ('user-buyer-2', 'buyer', 'buyer-02', '采购同学 B', 'classroom-buyer-2')",
  );
}

test('owns 纯函数：只认领履约端点，不认领订单/底座与他模块路径', () => {
  for (const [path, method] of [
    ['/api/orders/order-01/vehicle', 'POST'],
    ['/api/orders/order-01/vehicle', 'PUT'],
    ['/api/orders/order-01/dispatch', 'POST'],
    ['/api/orders/order-01/load', 'POST'],
    ['/api/orders/order-01/unload', 'POST'],
    ['/api/orders/order-01/fulfillment', 'POST'],
  ])
    assert.equal(owns(path, method), true, method + ' ' + path);
  for (const [path, method] of [
    ['/api/orders/order-01/vehicle', 'GET'],
    ['/api/orders/order-01/vehicle', 'DELETE'],
    ['/api/orders/order-01/dispatch', 'GET'],
    ['/api/orders/order-01/load', 'PUT'],
    ['/api/orders/order-01/accept', 'POST'],
    ['/api/orders/order-01/confirm-receipt', 'POST'],
    ['/api/orders/order-01', 'GET'],
    ['/api/orders', 'POST'],
    ['/api/quotes', 'POST'],
    ['/api/bootstrap', 'GET'],
    ['/api/orders/order-01/unknown', 'POST'],
  ])
    assert.equal(owns(path, method), false, method + ' ' + path);
});

test('1.1 配送报备：未报备 409、角色 403、报备可改留痕取最新、dispatch 与重放', async (t) => {
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  const order = await acceptedOrder(db);

  // 未报备直接开始配送 → 409 NOT_REGISTERED，状态不变。
  await fails(db, order.id, 'dispatch', {}, 409, 'NOT_REGISTERED');
  assert.equal(orderRow(db, order.id).status, 'ACCEPTED');
  // 修改前未报备 → 409 NOT_REGISTERED。
  await fails(db, order.id, 'vehicle', { method: 'PUT', body: vehicleBody }, 409, 'NOT_REGISTERED');
  // 配送单买家/运营报备 → 403。
  await fails(db, order.id, 'vehicle', { role: 'buyer', body: vehicleBody }, 403, 'FORBIDDEN');
  await fails(db, order.id, 'vehicle', { role: 'ops', body: vehicleBody }, 403, 'FORBIDDEN');
  // 字段缺失/多余 → 400。
  await fails(
    db,
    order.id,
    'vehicle',
    { body: { vehiclePlate: '冀A·LNG01', driverName: '张师傅' } },
    400,
    'INVALID_INPUT',
  );
  await fails(
    db,
    order.id,
    'vehicle',
    { body: { ...vehicleBody, extra: 1 } },
    400,
    'INVALID_INPUT',
  );

  // 卖家报备 → 201，生成版本 1，VEHICLE_REGISTERED 留痕（含版本引用）。
  const registered = await ok(db, order.id, 'vehicle', { body: vehicleBody });
  assert.equal(registered.status, 201);
  assert.equal(registered.payload.fulfillment.version, 1);
  assert.equal(registered.payload.fulfillment.vehiclePlate, '冀A·LNG01');
  assert.equal(registered.payload.fulfillment.registeredBy, 'user-seller');
  assert.equal(registered.payload.order.status, 'ACCEPTED');
  const registerEvent = events(db, order.id).find((e) => e.action === 'VEHICLE_REGISTERED');
  assert.equal(JSON.parse(registerEvent.detail_json).fulfillmentVersion, 1);
  // 重复报备 → 409，提示走修改。
  await fails(db, order.id, 'vehicle', { body: vehicleBody }, 409, 'ALREADY_REGISTERED');

  // 开始配送前修改车牌 → 200，VEHICLE_CHANGED 留痕含旧值；对单取最新，不追加版本。
  const changed = await ok(db, order.id, 'vehicle', {
    method: 'PUT',
    body: { ...vehicleBody, vehiclePlate: '冀A·LNG02' },
  });
  assert.equal(changed.status, 200);
  assert.equal(changed.payload.fulfillment.vehiclePlate, '冀A·LNG02');
  assert.equal(versions(db, order.id).length, 1);
  const changeEvent = events(db, order.id).find((e) => e.action === 'VEHICLE_CHANGED');
  const changeDetail = JSON.parse(changeEvent.detail_json);
  assert.equal(changeDetail.previous.vehiclePlate, '冀A·LNG01');
  assert.equal(changeDetail.vehiclePlate, '冀A·LNG02');
  // 买家详情读回最新报备。
  const buyerView = await detail(db, order.id, 'buyer');
  assert.equal(buyerView.fulfillments.at(-1).vehiclePlate, '冀A·LNG02');

  // 开始配送 → FULFILLING；重放 200 不重复写事件。
  const dispatched = await ok(db, order.id, 'dispatch');
  assert.equal(dispatched.payload.order.status, 'FULFILLING');
  const eventCount = events(db, order.id).length;
  const replay = await ok(db, order.id, 'dispatch');
  assert.equal(replay.payload.order.status, 'FULFILLING');
  assert.equal(events(db, order.id).length, eventCount);
  // 开始配送后不能再修改报备。
  await fails(db, order.id, 'vehicle', { method: 'PUT', body: vehicleBody }, 409, 'INVALID_STATE');
  // 非本主体买家 → 404。
  addSecondBuyer(db);
  await fails(db, order.id, 'vehicle', { role: 'buyer-2', body: vehicleBody }, 404, 'NOT_FOUND');
  // 本模块不动资金：全程仍只有一条 FREEZE。
  assert.deepEqual(
    ledgerOf(db, order.id).map((entry) => entry.type),
    ['FREEZE'],
  );
});

test('1.1 自提：买家报备（卖家 403）、开始提货同接口、仅装货凭证无卸货字段', async (t) => {
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  // 合同按卸口径 + 无线路货源地：自提仍强制按装（R8.5 快照）。
  db.exec("UPDATE contracts SET settlement_basis = 'UNLOADED_WEIGHT' WHERE id = 'contract-01'");
  deposit(db, 7600000);
  const quote = insertQuote(db, { source_site_id: 'source-05' });
  const order = await placeOrder(db, quote.id, { pickupMode: 'SELF_PICKUP' });
  await accept(db, order.id);

  await fails(db, order.id, 'vehicle', { body: vehicleBody }, 403, 'FORBIDDEN');
  const registered = await ok(db, order.id, 'vehicle', { role: 'buyer', body: vehicleBody });
  assert.equal(registered.status, 201);
  assert.equal(registered.payload.fulfillment.registeredBy, 'user-buyer');
  // 卖家可见买家报备并开始提货（同 dispatch 接口）。
  const sellerView = await detail(db, order.id, 'seller');
  assert.equal(sellerView.fulfillments.at(-1).vehiclePlate, '冀A·LNG01');
  const dispatched = await ok(db, order.id, 'dispatch');
  assert.equal(dispatched.payload.order.status, 'FULFILLING');
  await ok(db, order.id, 'load', { body: loadBody() });
  // 自提无卸货登记（deliveryOnly → 409），卸货字段保持 NULL。
  await fails(db, order.id, 'unload', { role: 'buyer', body: unloadBody() }, 409, 'INVALID_STATE');
  // 自提仅装货凭证即可提交（强制按装 20,000 kg）。
  const submitted = await ok(db, order.id, 'fulfillment', { body: { settlementKg: 20000 } });
  assert.equal(submitted.payload.order.status, 'PENDING_BUYER_CONFIRM');
  assert.equal(submitted.payload.order.settlementBasis, 'LOADED_WEIGHT');
  const current = currentFulfillment(db, order.id);
  assert.equal(current.unloadedKg, null);
  assert.equal(current.unloadSealNo, null);
  assert.equal(current.sealCheck, null);
  assert.equal(current.unloadRecordedBy, null);
  assert.equal(current.sealNoMatch, null);
});

test('2.1 装货：服务端算差、20,000 成功 / 20,500 拒 / 恰好上限 20,060 放行、凭证保存', async (t) => {
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  deposit(db, 16000000);
  const quote = insertQuote(db);
  const orderA = await placeOrder(db, quote.id);
  await accept(db, orderA.id);
  await ok(db, orderA.id, 'vehicle', { body: vehicleBody });
  // ACCEPTED 未开始履约不能装货；买家角色 403。
  await fails(db, orderA.id, 'load', { body: loadBody() }, 409, 'INVALID_STATE');
  await ok(db, orderA.id, 'dispatch');
  await fails(db, orderA.id, 'load', { role: 'buyer', body: loadBody() }, 403, 'FORBIDDEN');
  // 超上限 20,500 kg → 422，不生成履约版本。
  await fails(
    db,
    orderA.id,
    'load',
    { body: loadBody({ loadAfterKg: 35500 }) },
    422,
    'LOAD_EXCEEDS_CAP',
  );
  assert.equal(versions(db, orderA.id).length, 1);
  // 装后 ≤ 装前 → 422（净重须为正）。
  await fails(
    db,
    orderA.id,
    'load',
    { body: loadBody({ loadAfterKg: 15000 }) },
    422,
    'INVALID_INPUT',
  );
  // 非整数千克 → 422。
  await fails(
    db,
    orderA.id,
    'load',
    { body: loadBody({ loadAfterKg: 35000.5 }) },
    422,
    'INVALID_INPUT',
  );
  // 实装 20,000 kg 成功：loadedKg 服务端算差、生成版本 2、凭证与铅封保存。
  const loaded = await ok(db, orderA.id, 'load', { body: loadBody() });
  assert.equal(loaded.payload.fulfillment.version, 2);
  assert.equal(loaded.payload.fulfillment.loadedKg, 20000);
  assert.equal(loaded.payload.fulfillment.loadTicketNo, 'LB-2026-0001');
  assert.equal(loaded.payload.fulfillment.loadTicketPhotoRef, 'upload/load-ticket-0001.jpg');
  assert.equal(loaded.payload.fulfillment.sealNo, 'SEAL-0001');
  assert.equal(loaded.payload.fulfillment.sealPhotoRef, 'upload/seal-0001.jpg');
  assert.equal(loaded.payload.fulfillment.loadedAt, '2099-12-29T08:00:00.000Z');
  // 报备字段复制进新版本。
  assert.equal(loaded.payload.fulfillment.vehiclePlate, '冀A·LNG01');
  const loadEvent = events(db, orderA.id).find((e) => e.action === 'LOAD');
  assert.equal(JSON.parse(loadEvent.detail_json).fulfillmentVersion, 2);
  assert.equal(JSON.parse(loadEvent.detail_json).loadedKg, 20000);
  // 重复装货 → 409。
  await fails(db, orderA.id, 'load', { body: loadBody() }, 409, 'LOAD_ALREADY_RECORDED');

  // 恰好上限：20,000 × (10000 + 30) / 10000 = 20,060 kg 放行；20,061 kg 拒。
  const orderB = await placeOrder(db, quote.id, { requestId: 'req-order-02' });
  await accept(db, orderB.id);
  await ok(db, orderB.id, 'vehicle', { body: vehicleBody });
  await ok(db, orderB.id, 'dispatch');
  await fails(
    db,
    orderB.id,
    'load',
    { body: loadBody({ loadAfterKg: 35061 }) },
    422,
    'LOAD_EXCEEDS_CAP',
  );
  const atCap = await ok(db, orderB.id, 'load', { body: loadBody({ loadAfterKg: 35060 }) });
  assert.equal(atCap.payload.fulfillment.loadedKg, 20060);
});

test('2.2 卸货与验封：买家算差、封号比对、ABNORMAL 留证不阻断、新版本卖家可见', async (t) => {
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  deposit(db, 16000000);
  const quote = insertQuote(db);
  const orderA = await placeOrder(db, quote.id);
  await accept(db, orderA.id);
  await ok(db, orderA.id, 'vehicle', { body: vehicleBody });
  await ok(db, orderA.id, 'dispatch');
  // 未装货先卸货 → 409 LOAD_NOT_RECORDED。
  await fails(
    db,
    orderA.id,
    'unload',
    { role: 'buyer', body: unloadBody() },
    409,
    'LOAD_NOT_RECORDED',
  );
  await ok(db, orderA.id, 'load', { body: loadBody() });
  // 卖家不能卸货 → 403。
  await fails(db, orderA.id, 'unload', { body: unloadBody() }, 403, 'FORBIDDEN');
  // 验封结果非法 / ABNORMAL 缺照片说明 → 422。
  await fails(
    db,
    orderA.id,
    'unload',
    { role: 'buyer', body: unloadBody({ sealCheck: 'BROKEN' }) },
    422,
    'INVALID_INPUT',
  );
  await fails(
    db,
    orderA.id,
    'unload',
    { role: 'buyer', body: unloadBody({ sealCheck: 'ABNORMAL' }) },
    400,
    'INVALID_INPUT',
  );
  // 买家卸货 19,900 kg、封号一致、验封 OK → 新版本 3。
  const unloaded = await ok(db, orderA.id, 'unload', { role: 'buyer', body: unloadBody() });
  assert.equal(unloaded.payload.fulfillment.version, 3);
  assert.equal(unloaded.payload.fulfillment.unloadedKg, 19900);
  assert.equal(unloaded.payload.fulfillment.sealNoMatch, true);
  assert.equal(unloaded.payload.fulfillment.unloadRecordedBy, 'user-buyer');
  assert.equal(unloaded.payload.fulfillment.unloadTicketNo, 'UB-2026-0001');
  // 差 100 kg > 允差 60 kg（20,000 × 30bp）→ 超差派生只读。
  assert.equal(unloaded.payload.flags.over_tolerance, true);
  const unloadEvent = events(db, orderA.id).find((e) => e.action === 'UNLOAD');
  assert.equal(JSON.parse(unloadEvent.detail_json).fulfillmentVersion, 3);
  // 卖家可见装卸重量与凭证（复制装货字段进新版本）。
  const sellerView = await detail(db, orderA.id, 'seller');
  const latest = sellerView.fulfillments.at(-1);
  assert.equal(latest.loadedKg, 20000);
  assert.equal(latest.unloadedKg, 19900);
  assert.equal(latest.loadTicketPhotoRef, 'upload/load-ticket-0001.jpg');
  assert.equal(latest.unloadTicketPhotoRef, 'upload/unload-ticket-0001.jpg');
  // 重复卸货 → 409。
  await fails(
    db,
    orderA.id,
    'unload',
    { role: 'buyer', body: unloadBody() },
    409,
    'UNLOAD_ALREADY_RECORDED',
  );

  // 第二单：封号不一致 + ABNORMAL 留证（照片 + 说明），不阻断流程。
  const orderB = await placeOrder(db, quote.id, { requestId: 'req-order-02' });
  await accept(db, orderB.id);
  await ok(db, orderB.id, 'vehicle', { body: vehicleBody });
  await ok(db, orderB.id, 'dispatch');
  await ok(db, orderB.id, 'load', { body: loadBody() });
  const abnormal = await ok(db, orderB.id, 'unload', {
    role: 'buyer',
    body: unloadBody({
      unloadAfterKg: 15000,
      unloadSealNo: 'SEAL-9999',
      sealCheck: 'ABNORMAL',
      sealCheckPhotoRef: 'upload/seal-abnormal-0002.jpg',
      sealCheckNote: '到站封签断裂，现场拍照留证。',
    }),
  });
  assert.equal(abnormal.payload.fulfillment.unloadedKg, 20000);
  assert.equal(abnormal.payload.fulfillment.sealNoMatch, false);
  assert.equal(abnormal.payload.fulfillment.sealCheck, 'ABNORMAL');
  assert.equal(abnormal.payload.fulfillment.sealCheckNote, '到站封签断裂，现场拍照留证。');
  assert.equal(abnormal.payload.flags.seal_abnormal, true);
  assert.equal(abnormal.payload.order.status, 'FULFILLING');
});

test('2.3 版本化：装货/卸货/撤回重提各生成新版本、旧版本可回查、重提仅一次', async (t) => {
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  const order = await loadedOrder(db);
  await ok(db, order.id, 'unload', { role: 'buyer', body: unloadBody() });
  // 未提交先重提 → 409 INVALID_STATE。
  await fails(
    db,
    order.id,
    'fulfillment',
    { query: 'resubmit=1', body: { settlementKg: 20000 } },
    409,
    'INVALID_STATE',
  );
  // 首次提交在版本 3 上记录 submitted_by。
  const submitted = await ok(db, order.id, 'fulfillment', { body: { settlementKg: 20000 } });
  assert.equal(submitted.payload.order.status, 'PENDING_BUYER_CONFIRM');
  assert.equal(submitted.payload.fulfillment.version, 3);
  assert.equal(submitted.payload.fulfillment.submittedBy, 'user-seller');

  // 撤回重提 → 新版本 4，旧版本 3 完整留痕可回查。
  const resubmitted = await ok(db, order.id, 'fulfillment', {
    query: 'resubmit=1',
    body: { settlementKg: 20000 },
  });
  assert.equal(resubmitted.payload.fulfillment.version, 4);
  assert.equal(resubmitted.payload.order.status, 'PENDING_BUYER_CONFIRM');
  const all = versions(db, order.id);
  assert.deepEqual(
    all.map((row) => row.version),
    [1, 2, 3, 4],
  );
  assert.equal(all[2].unloaded_kg, 19900);
  assert.equal(all[2].submitted_by, 'user-seller');
  assert.equal(all[3].unloaded_kg, 19900);
  const resubmitEvent = events(db, order.id).find((e) => e.action === 'FULFILLMENT_RESUBMIT');
  const resubmitDetail = JSON.parse(resubmitEvent.detail_json);
  assert.equal(resubmitDetail.previousVersion, 3);
  assert.equal(resubmitDetail.fulfillmentVersion, 4);
  assert.equal(resubmitDetail.previousSettlementKg, 20000);
  // 买家详情可回查全部版本。
  const buyerView = await detail(db, order.id, 'buyer');
  assert.equal(buyerView.fulfillments.length, 4);
  assert.equal(buyerView.fulfillmentVersion, 4);
  assert.equal(buyerView.fulfillments[1].loadedKg, 20000);
  // 第二次重提 → 409，不再生成版本。
  await fails(
    db,
    order.id,
    'fulfillment',
    { query: 'resubmit=1', body: { settlementKg: 20000 } },
    409,
    'RESUBMIT_USED',
  );
  assert.equal(versions(db, order.id).length, 4);
  // 导出助手：当前版本 = max(version)，全部版本升序。
  assert.equal(currentFulfillment(db, order.id).version, 4);
  assert.deepEqual(
    fulfillmentVersions(db, order.id).map((row) => row.version),
    [1, 2, 3, 4],
  );
  assert.equal(currentFulfillment(db, 'order-x'), null);
});

test('3.1 口径校验：按装 20,000、缺卸货 409、口径不符 422、重复提交重放、按卸口径', async (t) => {
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  deposit(db, 16000000);
  const quote = insertQuote(db);
  const orderA = await placeOrder(db, quote.id);
  await accept(db, orderA.id);
  await ok(db, orderA.id, 'vehicle', { body: vehicleBody });
  await ok(db, orderA.id, 'dispatch');
  await ok(db, orderA.id, 'load', { body: loadBody() });
  // 配送缺卸货登记即提交 → 409 UNLOAD_NOT_RECORDED，状态与结算量不变。
  await fails(
    db,
    orderA.id,
    'fulfillment',
    { body: { settlementKg: 20000 } },
    409,
    'UNLOAD_NOT_RECORDED',
  );
  assert.equal(orderRow(db, orderA.id).status, 'FULFILLING');
  assert.equal(orderRow(db, orderA.id).settlement_kg, null);
  await ok(db, orderA.id, 'unload', { role: 'buyer', body: unloadBody() });
  // 买家不能提交 → 403；结算量非正整数 → 422。
  await fails(
    db,
    orderA.id,
    'fulfillment',
    { role: 'buyer', body: { settlementKg: 20000 } },
    403,
    'FORBIDDEN',
  );
  await fails(db, orderA.id, 'fulfillment', { body: { settlementKg: 0 } }, 422, 'INVALID_INPUT');
  // 按装口径提交卸货净重 19,900 → 422 SETTLEMENT_BASIS_MISMATCH，状态不变。
  await fails(
    db,
    orderA.id,
    'fulfillment',
    { body: { settlementKg: 19900 } },
    422,
    'SETTLEMENT_BASIS_MISMATCH',
  );
  assert.equal(orderRow(db, orderA.id).status, 'FULFILLING');
  // 应提结算量导出助手：按装取装货净重。
  assert.equal(expectedSettlementKg(db, orderRow(db, orderA.id)), 20000);
  // 提交装货净重 20,000 → PENDING_BUYER_CONFIRM。
  const submitted = await ok(db, orderA.id, 'fulfillment', { body: { settlementKg: 20000 } });
  assert.equal(submitted.payload.order.status, 'PENDING_BUYER_CONFIRM');
  assert.equal(submitted.payload.order.settlementKg, 20000);
  // 重复提交（无 resubmit）重放 200，不重复写事件、不改结算量。
  const eventCount = events(db, orderA.id).length;
  const replay = await ok(db, orderA.id, 'fulfillment', { body: { settlementKg: 20000 } });
  assert.equal(replay.payload.order.settlementKg, 20000);
  assert.equal(events(db, orderA.id).length, eventCount);
  // 资金不动：仍只有一条 FREEZE。
  assert.deepEqual(
    ledgerOf(db, orderA.id).map((entry) => entry.type),
    ['FREEZE'],
  );

  // 第二单按卸口径：应提 = 卸货净重 19,900；提交 20,000 → 422。
  db.exec("UPDATE contracts SET settlement_basis = 'UNLOADED_WEIGHT' WHERE id = 'contract-01'");
  const orderB = await placeOrder(db, quote.id, { requestId: 'req-order-02' });
  await accept(db, orderB.id);
  await ok(db, orderB.id, 'vehicle', { body: vehicleBody });
  await ok(db, orderB.id, 'dispatch');
  await ok(db, orderB.id, 'load', { body: loadBody() });
  await ok(db, orderB.id, 'unload', { role: 'buyer', body: unloadBody() });
  assert.equal(orderRow(db, orderB.id).settlement_basis, 'UNLOADED_WEIGHT');
  assert.equal(expectedSettlementKg(db, orderRow(db, orderB.id)), 19900);
  await fails(
    db,
    orderB.id,
    'fulfillment',
    { body: { settlementKg: 20000 } },
    422,
    'SETTLEMENT_BASIS_MISMATCH',
  );
  const byUnload = await ok(db, orderB.id, 'fulfillment', { body: { settlementKg: 19900 } });
  assert.equal(byUnload.payload.order.status, 'PENDING_BUYER_CONFIRM');
  assert.equal(byUnload.payload.order.settlementKg, 19900);
});

test('3.2 异常提交不自动争议；超时完成单 arrival_overdue 派生（配送/自提对照）', async (t) => {
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  deposit(db, 24000000);
  const quote = insertQuote(db, { supply_kg: 60000, remaining_kg: 60000 });
  // 单 A：验封 ABNORMAL + 超差（差 100 kg > 60 kg 阈值），提交仍到 PENDING_BUYER_CONFIRM。
  const orderA = await placeOrder(db, quote.id);
  await accept(db, orderA.id);
  await ok(db, orderA.id, 'vehicle', { body: vehicleBody });
  await ok(db, orderA.id, 'dispatch');
  await ok(db, orderA.id, 'load', { body: loadBody() });
  await ok(db, orderA.id, 'unload', {
    role: 'buyer',
    body: unloadBody({
      unloadSealNo: 'SEAL-9999',
      sealCheck: 'ABNORMAL',
      sealCheckPhotoRef: 'upload/seal-abnormal.jpg',
      sealCheckNote: '封签断裂留证。',
    }),
  });
  const submitted = await ok(db, orderA.id, 'fulfillment', { body: { settlementKg: 20000 } });
  assert.equal(submitted.payload.order.status, 'PENDING_BUYER_CONFIRM');
  assert.equal(submitted.payload.flags.seal_abnormal, true);
  assert.equal(submitted.payload.flags.over_tolerance, true);
  assert.notEqual(orderRow(db, orderA.id).status, 'DISPUTED');
  // 模拟后续确认完成（结算模块联测前的状态夹具）：卸货晚于要求到站 → arrival_overdue。
  db.prepare("UPDATE orders SET status = 'COMPLETED' WHERE id = ?").run(orderA.id);
  const lateFlags = derivedFlags(db, orderRow(db, orderA.id));
  assert.equal(lateFlags.arrival_overdue, true);
  const lateView = await detail(db, orderA.id, 'ops');
  assert.equal(lateView.flags.arrival_overdue, true);
  // 仅复盘标记，无违约处理与资金动作。
  assert.deepEqual(
    ledgerOf(db, orderA.id).map((entry) => entry.type),
    ['FREEZE'],
  );

  // 单 B：按时卸货完成 → 不带 arrival_overdue。
  const orderB = await placeOrder(db, quote.id, { requestId: 'req-order-02' });
  await accept(db, orderB.id);
  await ok(db, orderB.id, 'vehicle', { body: vehicleBody });
  await ok(db, orderB.id, 'dispatch');
  await ok(db, orderB.id, 'load', { body: loadBody() });
  await ok(db, orderB.id, 'unload', {
    role: 'buyer',
    body: unloadBody({ unloadedAt: '2099-12-30T07:00:00Z' }),
  });
  await ok(db, orderB.id, 'fulfillment', { body: { settlementKg: 20000 } });
  db.prepare("UPDATE orders SET status = 'COMPLETED' WHERE id = ?").run(orderB.id);
  assert.equal(derivedFlags(db, orderRow(db, orderB.id)).arrival_overdue, false);

  // 单 C：自提按实际提货（装货）时间比对（R8.7），晚于要求到站 → arrival_overdue。
  const orderC = await placeOrder(db, quote.id, {
    requestId: 'req-order-03',
    pickupMode: 'SELF_PICKUP',
  });
  await accept(db, orderC.id);
  await ok(db, orderC.id, 'vehicle', { role: 'buyer', body: vehicleBody });
  await ok(db, orderC.id, 'dispatch');
  await ok(db, orderC.id, 'load', { body: loadBody({ loadedAt: '2099-12-31T09:00:00Z' }) });
  await ok(db, orderC.id, 'fulfillment', { body: { settlementKg: 20000 } });
  db.prepare("UPDATE orders SET status = 'COMPLETED' WHERE id = ?").run(orderC.id);
  assert.equal(derivedFlags(db, orderRow(db, orderC.id)).arrival_overdue, true);
});

test('3.1 单元预检：ADJUDICATED 例外取复核量，夹具模拟裁决数据', async (t) => {
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  const order = await loadedOrder(db);
  await ok(db, order.id, 'unload', { role: 'buyer', body: unloadBody() });
  await ok(db, order.id, 'fulfillment', { body: { settlementKg: 20000 } });
  // 夹具模拟 add-dispute-module 裁决结果（真实链路见下方 HTTP 联测用例）：
  // 运营 ADJUST 复核结算量 19,950 kg，订单回到待买家确认、口径切 ADJUDICATED。
  db.prepare(
    `INSERT INTO disputes
       (id, order_id, raised_by, reason, status, resolver_id, resolution,
        resolved_settlement_kg, fulfillment_version, created_at, resolved_at)
     VALUES (?, ?, ?, ?, 'RESOLVED', ?, 'ADJUST', ?, ?, ?, ?)`,
  ).run(
    'dispute-fx-01',
    order.id,
    'user-buyer',
    '途损超差异议',
    'user-ops',
    19950,
    3,
    '2026-12-26T10:00:00Z',
    '2026-12-26T11:00:00Z',
  );
  db.prepare(
    "UPDATE orders SET settlement_source = 'ADJUDICATED', dispute_id = ? WHERE id = ?",
  ).run('dispute-fx-01', order.id);
  const row = orderRow(db, order.id);
  assert.equal(expectedSettlementKg(db, row), 19950);
  // 重提仍按旧合同量 20,000 → 422；按复核量 19,950 → 新版本。
  await fails(
    db,
    order.id,
    'fulfillment',
    { query: 'resubmit=1', body: { settlementKg: 20000 } },
    422,
    'SETTLEMENT_BASIS_MISMATCH',
  );
  const adjudicated = await ok(db, order.id, 'fulfillment', {
    query: 'resubmit=1',
    body: { settlementKg: 19950 },
  });
  assert.equal(adjudicated.payload.order.settlementKg, 19950);
  assert.equal(adjudicated.payload.order.settlementSource, 'ADJUDICATED');
  assert.equal(adjudicated.payload.fulfillment.version, 4);
  // 旧版本结算量留痕（事件 previousSettlementKg=20000）。
  const resubmitEvent = events(db, order.id).find((e) => e.action === 'FULFILLMENT_RESUBMIT');
  assert.equal(JSON.parse(resubmitEvent.detail_json).previousSettlementKg, 20000);
  // ADJUDICATED 但无裁决数据 → 助手返回 null（提交则 409 RESOLUTION_NOT_FOUND）。
  assert.equal(expectedSettlementKg(db, { ...row, id: 'order-x' }), null);
  // 无履约记录 → null。
  assert.equal(
    expectedSettlementKg(db, { ...row, id: 'order-x', settlement_source: 'CONTRACT' }),
    null,
  );
});

test('HTTP：报备→配送→装货→卸货→提交全链路，重启读回；READ_ONLY 403、无 token 401', async () => {
  const path = tempDbPath();
  let orderId;
  await withServer({ dbPath: path }, async (origin) => {
    const deposited = await api(origin, 'POST', '/api/deposits', {
      token: 'classroom-ops',
      body: { buyerId: 'buyer-01', paymentRef: 'PAY-FUL-01', amountFen: 8000000 },
    });
    assert.equal(deposited.status, 201);
    const quote = await api(origin, 'POST', '/api/quotes', {
      token: 'classroom-seller',
      body: {
        requestId: 'req-ful-quote',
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
      body: orderBody(quote.body.id, { requestId: 'req-ful-order' }),
    });
    assert.equal(created.status, 201);
    orderId = created.body.order.id;
    await api(origin, 'POST', '/api/orders/' + orderId + '/accept', { token: 'classroom-seller' });
    // 未报备开始配送 → 409。
    const early = await api(origin, 'POST', '/api/orders/' + orderId + '/dispatch', {
      token: 'classroom-seller',
    });
    assert.equal(early.status, 409);
    assert.equal(early.body.error.code, 'NOT_REGISTERED');
    const registered = await api(origin, 'POST', '/api/orders/' + orderId + '/vehicle', {
      token: 'classroom-seller',
      body: vehicleBody,
    });
    assert.equal(registered.status, 201);
    const changed = await api(origin, 'PUT', '/api/orders/' + orderId + '/vehicle', {
      token: 'classroom-seller',
      body: { ...vehicleBody, vehiclePlate: '冀A·LNG02' },
    });
    assert.equal(changed.status, 200);
    assert.equal(changed.body.fulfillment.vehiclePlate, '冀A·LNG02');
    const dispatched = await api(origin, 'POST', '/api/orders/' + orderId + '/dispatch', {
      token: 'classroom-seller',
    });
    assert.equal(dispatched.body.order.status, 'FULFILLING');
    const loaded = await api(origin, 'POST', '/api/orders/' + orderId + '/load', {
      token: 'classroom-seller',
      body: loadBody(),
    });
    assert.equal(loaded.body.fulfillment.loadedKg, 20000);
    const unloaded = await api(origin, 'POST', '/api/orders/' + orderId + '/unload', {
      token: 'classroom-buyer',
      body: unloadBody(),
    });
    assert.equal(unloaded.body.fulfillment.unloadedKg, 19900);
    assert.equal(unloaded.body.fulfillment.sealNoMatch, true);
    const submitted = await api(origin, 'POST', '/api/orders/' + orderId + '/fulfillment', {
      token: 'classroom-seller',
      body: { settlementKg: 20000 },
    });
    assert.equal(submitted.status, 200);
    assert.equal(submitted.body.order.status, 'PENDING_BUYER_CONFIRM');
    // 无 token 401。
    const anonymous = await api(origin, 'POST', '/api/orders/' + orderId + '/load', {
      body: loadBody(),
    });
    assert.equal(anonymous.status, 401);
  });
  // 重启后刷新读回：状态、履约版本与凭证持久化。
  await withServer({ dbPath: path }, async (origin) => {
    const view = await api(origin, 'GET', '/api/orders/' + orderId, { token: 'classroom-buyer' });
    assert.equal(view.status, 200);
    assert.equal(view.body.order.status, 'PENDING_BUYER_CONFIRM');
    assert.equal(view.body.order.settlementKg, 20000);
    assert.equal(view.body.fulfillmentVersion, 3);
    assert.equal(view.body.fulfillments.at(-1).vehiclePlate, '冀A·LNG02');
    assert.equal(view.body.fulfillments.at(-1).unloadTicketNo, 'UB-2026-0001');
    assert.equal(view.body.flags.over_tolerance, true);
  });
  await withServer({ dbPath: path, readOnly: true }, async (origin) => {
    const blocked = await api(origin, 'POST', '/api/orders/' + orderId + '/fulfillment', {
      token: 'classroom-seller',
      body: { settlementKg: 20000 },
    });
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.error.code, 'READ_ONLY');
  });
});

test('3.1 联测：异议→ADJUST 裁决→撤回重提取复核量（真实 HTTP 全链路，无夹具）', async () => {
  const path = tempDbPath();
  let orderId;
  await withServer({ dbPath: path }, async (origin) => {
    // 造数：到账→报价→下单→接单→报备→配送→装货 20,000 / 卸货 19,900→提交结算量。
    const deposited = await api(origin, 'POST', '/api/deposits', {
      token: 'classroom-ops',
      body: { buyerId: 'buyer-01', paymentRef: 'PAY-ADJ-01', amountFen: 8000000 },
    });
    assert.equal(deposited.status, 201);
    const quote = await api(origin, 'POST', '/api/quotes', {
      token: 'classroom-seller',
      body: {
        requestId: 'req-adj-quote',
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
      body: orderBody(quote.body.id, { requestId: 'req-adj-order' }),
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
    const loaded = await api(origin, 'POST', '/api/orders/' + orderId + '/load', {
      token: 'classroom-seller',
      body: loadBody(),
    });
    assert.equal(loaded.body.fulfillment.loadedKg, 20000);
    const unloaded = await api(origin, 'POST', '/api/orders/' + orderId + '/unload', {
      token: 'classroom-buyer',
      body: unloadBody(),
    });
    assert.equal(unloaded.body.fulfillment.unloadedKg, 19900);
    // 差 100 kg > 允差 60 kg：超差派生标记，买家据此发起重量异议。
    assert.equal(unloaded.body.flags.over_tolerance, true);
    const submitted = await api(origin, 'POST', '/api/orders/' + orderId + '/fulfillment', {
      token: 'classroom-seller',
      body: { settlementKg: 20000 },
    });
    assert.equal(submitted.body.order.status, 'PENDING_BUYER_CONFIRM');
    assert.equal(submitted.body.fulfillment.version, 3);

    // 买家重量异议（理由 + 证据必填）→ DISPUTED。
    const disputed = await api(origin, 'POST', '/api/orders/' + orderId + '/dispute', {
      token: 'classroom-buyer',
      body: {
        category: 'WEIGHT',
        reason: '途损偏差超过合同允差，申请复核磅单。',
        evidenceKind: 'PHOTO',
        evidenceRef: 'upload/dispute-weight-01.jpg',
        evidenceNote: '到站磅单与装货磅单对比照片。',
      },
    });
    assert.equal(disputed.status, 201);
    assert.equal(disputed.body.order.status, 'DISPUTED');
    assert.equal(disputed.body.dispute.status, 'OPEN');
    assert.equal(disputed.body.dispute.category, 'WEIGHT');

    // 复核量越界 [19,900, 20,000] → 422 RESOLUTION_OUT_OF_RANGE，争议保持待裁决。
    const outOfRange = await api(origin, 'POST', '/api/orders/' + orderId + '/resolve', {
      token: 'classroom-ops',
      body: {
        resolution: 'ADJUST',
        resolvedSettlementKg: 19800,
        reasonCategory: 'TICKET_ERROR',
        evidenceRef: 'upload/resolve-review-01.jpg',
        fulfillmentVersion: 3,
      },
    });
    assert.equal(outOfRange.status, 422);
    assert.equal(outOfRange.body.error.code, 'RESOLUTION_OUT_OF_RANGE');

    // 运营终局裁决 ADJUST 19,950 kg（区间内、理由类别 + 凭证引用 + 履约版本 3）。
    const resolved = await api(origin, 'POST', '/api/orders/' + orderId + '/resolve', {
      token: 'classroom-ops',
      body: {
        resolution: 'ADJUST',
        resolvedSettlementKg: 19950,
        reasonCategory: 'TICKET_ERROR',
        evidenceRef: 'upload/resolve-review-01.jpg',
        fulfillmentVersion: 3,
        resolutionNote: '复核确认磅单差错，按 19,950 kg 调整结算量。',
      },
    });
    assert.equal(resolved.status, 200);
    assert.equal(resolved.body.order.status, 'PENDING_BUYER_CONFIRM');
    assert.equal(resolved.body.order.settlementSource, 'ADJUDICATED');
    assert.equal(resolved.body.order.settlementKg, 19950);
    assert.equal(resolved.body.dispute.status, 'RESOLVED');
    assert.equal(resolved.body.dispute.resolvedSettlementKg, 19950);
    // 超差为原始磅单差值派生只读，裁决不消除（R4.5）。
    assert.equal(resolved.body.flags.over_tolerance, true);

    // 卖家撤回重提仍按旧合同量 20,000 → 422 SETTLEMENT_BASIS_MISMATCH。
    const stale = await api(origin, 'POST', '/api/orders/' + orderId + '/fulfillment?resubmit=1', {
      token: 'classroom-seller',
      body: { settlementKg: 20000 },
    });
    assert.equal(stale.status, 422);
    assert.equal(stale.body.error.code, 'SETTLEMENT_BASIS_MISMATCH');
    // 按复核量 19,950 重提 → 新版本 4，订单保持待买家确认。
    const resubmitted = await api(
      origin,
      'POST',
      '/api/orders/' + orderId + '/fulfillment?resubmit=1',
      { token: 'classroom-seller', body: { settlementKg: 19950 } },
    );
    assert.equal(resubmitted.status, 200);
    assert.equal(resubmitted.body.order.status, 'PENDING_BUYER_CONFIRM');
    assert.equal(resubmitted.body.order.settlementKg, 19950);
    assert.equal(resubmitted.body.order.settlementSource, 'ADJUDICATED');
    assert.equal(resubmitted.body.fulfillment.version, 4);
    assert.equal(resubmitted.body.fulfillment.submittedBy, 'user-seller');
  });
  // 重启读回：旧版本 3 留痕可回查、当前版本 4、口径与结算量持久化。
  await withServer({ dbPath: path }, async (origin) => {
    const view = await api(origin, 'GET', '/api/orders/' + orderId, { token: 'classroom-buyer' });
    assert.equal(view.status, 200);
    assert.equal(view.body.order.status, 'PENDING_BUYER_CONFIRM');
    assert.equal(view.body.settlement.settlementSource, 'ADJUDICATED');
    assert.equal(view.body.settlement.settlementKg, 19950);
    assert.equal(view.body.fulfillmentVersion, 4);
    assert.equal(view.body.fulfillments.length, 4);
    assert.equal(view.body.fulfillments[2].unloadedKg, 19900);
    assert.equal(view.body.fulfillments[2].loadedKg, 20000);
    assert.equal(view.body.flags.over_tolerance, true);
    const dispute = await api(origin, 'GET', '/api/orders/' + orderId + '/dispute', {
      token: 'classroom-seller',
    });
    assert.equal(dispute.status, 200);
    assert.equal(dispute.body.dispute.resolution, 'ADJUST');
    assert.equal(dispute.body.dispute.fulfillmentVersion, 3);
    assert.equal(dispute.body.dispute.reasonCategory, 'TICKET_ERROR');
  });
});
