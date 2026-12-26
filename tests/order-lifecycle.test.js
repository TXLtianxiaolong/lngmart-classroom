// 任务 03 订单模块测试：下单单事务冻结、失败边界、幂等并发、撤单/拒单逆事务、
// 接单承诺、列表/详情聚合与自提快照（add-order-module tasks 1.1–2.3）。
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
import { TradingError, moneyFen, writeTransaction } from '../server/trading/helpers.js';
import { derivedFlags, handle, orderStatuses, owns } from '../server/trading/orders.js';

const tempDirectories = [];
// Windows 下 SQLite 文件关闭后才解锁，全部测试结束后再清理临时目录。
after(() => {
  for (const directory of tempDirectories)
    rmSync(directory, { force: true, recursive: true, maxRetries: 10, retryDelay: 100 });
});

function tempDbPath() {
  const directory = mkdtempSync(join(tmpdir(), 'lngmart-orders-'));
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

// 直接调用模块 handle 的探针上下文（横切 401/READ_ONLY 由 router 负责，不在本文件重复）。
function callModule(db, { method = 'GET', path, query = '', body, role = 'buyer' } = {}) {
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
  return { calls, run: () => handle(context) };
}

// 课堂基准报价夹具：出厂 3,800 元/吨，source-01→address-01 运价 200 元/吨，
// 到站价 4,000 元/吨（400,000 分/吨）。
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

async function placeOrder(db, quoteId, overrides = {}, role = 'buyer') {
  const attempt = callModule(db, {
    method: 'POST',
    path: '/api/orders',
    role,
    body: orderBody(quoteId, overrides),
  });
  assert.equal(await attempt.run(), true);
  return attempt.calls[0];
}

async function act(db, orderId, action, role) {
  const attempt = callModule(db, {
    method: 'POST',
    path: '/api/orders/' + orderId + '/' + action,
    role,
  });
  assert.equal(await attempt.run(), true);
  return attempt.calls[0];
}

async function detail(db, orderId, role = 'buyer') {
  const attempt = callModule(db, { path: '/api/orders/' + orderId, role });
  assert.equal(await attempt.run(), true);
  return attempt.calls[0];
}

function remainingKg(db, quoteId) {
  return db.prepare('SELECT remaining_kg FROM quotes WHERE id = ?').get(quoteId).remaining_kg;
}

function ledgerOf(db, orderId) {
  return db.prepare('SELECT * FROM ledger_entries WHERE order_id = ? ORDER BY rowid').all(orderId);
}

// 第二个买家（跨买家幂等键与归属校验用）。
function addSecondBuyer(db) {
  db.exec("INSERT INTO buyers VALUES ('buyer-02', '课堂买家 B', 'APPROVED')");
  db.exec(
    "INSERT INTO identities VALUES ('user-buyer-2', 'buyer', 'buyer-02', '采购同学 B', 'classroom-buyer-2')",
  );
}

test('owns 纯函数：只认领订单端点，不认领底座与他模块路径', () => {
  for (const [path, method] of [
    ['/api/orders', 'POST'],
    ['/api/orders', 'GET'],
    ['/api/orders/order-01', 'GET'],
    ['/api/orders/order-01/cancel', 'POST'],
    ['/api/orders/order-01/accept', 'POST'],
    ['/api/orders/order-01/reject', 'POST'],
  ])
    assert.equal(owns(path, method), true, method + ' ' + path);
  for (const [path, method] of [
    ['/api/orders', 'DELETE'],
    ['/api/orders/order-01', 'POST'],
    ['/api/orders/order-01/cancel', 'GET'],
    ['/api/orders/order-01/dispatch', 'POST'],
    ['/api/quotes', 'POST'],
    ['/api/deposits', 'POST'],
    ['/api/bootstrap', 'GET'],
    ['/api/other', 'GET'],
  ])
    assert.equal(owns(path, method), false, method + ' ' + path);
  assert.equal(orderStatuses.length, 9);
});

test('1.1 课堂基准：到账 80,000 元下单 20 吨×4,000 元/吨，冻结 8,000,000 分、总不变、可用 0', async (t) => {
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  deposit(db);
  const quote = insertQuote(db);

  const created = await placeOrder(db, quote.id);
  assert.equal(created.status, 201);
  const order = created.payload.order;
  assert.match(order.orderNo, /^LNG-\d{8}-\d{2,}$/);
  assert.equal(order.status, 'PENDING_ACCEPT');
  assert.equal(order.buyerId, 'buyer-01');
  assert.equal(order.sellerId, 'seller-01');
  assert.equal(order.pickupMode, 'DELIVERY');
  assert.equal(order.quantityKg, 20000);
  // R3.6 快照：价格三字段、口径、允差、单车载量。
  assert.equal(order.exWorksFenPerTon, 380000);
  assert.equal(order.freightFenPerTon, 20000);
  assert.equal(order.unitPriceFenPerTon, 400000);
  assert.equal(order.truckCapacityKg, 22000);
  assert.equal(order.settlementBasis, 'LOADED_WEIGHT');
  assert.equal(order.toleranceBp, 30);
  assert.equal(order.estimatedFen, 8000000);
  assert.equal(order.frozenFen, 8000000);
  assert.equal(order.requiredArrivalAt, '2099-12-30T08:00:00.000Z');

  // 三值：冻结 8,000,000、总不变、可用 0；恰好一条 FREEZE。
  assert.deepEqual(accountQuery(db, 'account-01'), {
    totalFen: 8000000,
    reservedFen: 8000000,
    availableFen: 0,
  });
  const ledger = ledgerOf(db, order.id);
  assert.equal(ledger.length, 1);
  assert.equal(ledger[0].type, 'FREEZE');
  assert.equal(ledger[0].amount_fen, 8000000);
  assert.equal(ledger[0].balance_after_fen, 8000000);
  assert.equal(ledger[0].operator_id, 'user-buyer');
  assert.equal(remainingKg(db, quote.id), 20000);

  // 双方读回同一 order_no、状态待接单；CREATE 事件留痕。
  const buyerView = await detail(db, order.id, 'buyer');
  assert.equal(buyerView.status, 200);
  assert.equal(buyerView.payload.order.orderNo, order.orderNo);
  assert.equal(buyerView.payload.order.status, 'PENDING_ACCEPT');
  assert.equal(buyerView.payload.events[0].action, 'CREATE');
  assert.equal(buyerView.payload.events[0].toStatus, 'PENDING_ACCEPT');
  const sellerList = callModule(db, { path: '/api/orders', role: 'seller' });
  assert.equal(await sellerList.run(), true);
  assert.equal(sellerList.calls[0].payload.orders[0].orderNo, order.orderNo);
  assert.equal(sellerList.calls[0].payload.orders[0].status, 'PENDING_ACCEPT');

  // 第二单序号递增（补到账 400,000 分覆盖 1 吨货款）。
  deposit(db, 400000);
  const second = await placeOrder(db, quote.id, { requestId: 'req-order-02', quantityKg: 1000 });
  assert.equal(second.status, 201);
  assert.notEqual(second.payload.order.orderNo, order.orderNo);
  assert.ok(second.payload.order.orderNo.endsWith('-02'));
});

test('1.2 余额不足 422：附可用/缺口/补款指引，无订单、三值与可供量不变', async (t) => {
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  deposit(db, 7000000);
  const quote = insertQuote(db);
  const attempt = callModule(db, {
    method: 'POST',
    path: '/api/orders',
    body: orderBody(quote.id),
  });
  assert.equal(await attempt.run(), true);
  assert.equal(attempt.calls[0].status, 422);
  const { error } = attempt.calls[0].payload;
  assert.equal(error.code, 'INSUFFICIENT_BALANCE');
  assert.equal(error.availableFen, 7000000);
  assert.equal(error.estimatedFen, 8000000);
  assert.equal(error.shortfallFen, 1000000);
  assert.ok(error.guidance.includes('运营'));
  assert.ok(error.message.includes('缺口'));
  assert.deepEqual(accountQuery(db, 'account-01'), {
    totalFen: 7000000,
    reservedFen: 0,
    availableFen: 7000000,
  });
  assert.equal(remainingKg(db, quote.id), 40000);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orders').get().n, 0);
  assert.equal(
    db.prepare('SELECT COUNT(*) AS n FROM ledger_entries WHERE type = ?').get('FREEZE').n,
    0,
  );
});

test('1.2 失败边界：超载量/过期/作废/停用/无线路/合同失效/账户停用，资金与可供量不变', async (t) => {
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  deposit(db, 20000000);
  const before = accountQuery(db, 'account-01');

  const cases = [
    [{ quantityKg: 50000 }, {}, 422, 'TRUCK_CAPACITY_EXCEEDED'],
    [{}, { expires_at: '2020-01-01T00:00:00Z' }, 409, 'QUOTE_EXPIRED'],
    [{}, { status: 'VOIDED' }, 409, 'QUOTE_VOIDED'],
    [{}, { source_site_id: 'source-08' }, 409, 'SOURCE_DISABLED'],
    [{}, { source_site_id: 'source-02' }, 409, 'ROUTE_UNAVAILABLE'],
    [{ quantityKg: 0 }, {}, 422, 'VALIDATION_FAILED'],
    [{ quantityKg: -1 }, {}, 422, 'VALIDATION_FAILED'],
    [{ quantityKg: 1.5 }, {}, 422, 'VALIDATION_FAILED'],
    [{ quantityKg: '20000' }, {}, 422, 'VALIDATION_FAILED'],
    [{ requiredArrivalAt: '2020-01-01T00:00:00Z' }, {}, 422, 'VALIDATION_FAILED'],
    [{ requiredArrivalAt: '不是时刻' }, {}, 422, 'VALIDATION_FAILED'],
    [{ pickupMode: 'AIR' }, {}, 422, 'VALIDATION_FAILED'],
    [{ pickupMode: 'SELF_PICKUP' }, { pickup_modes: 'DELIVERY' }, 422, 'VALIDATION_FAILED'],
    [{ deliveryAddressId: 'address-x' }, {}, 404, 'NOT_FOUND'],
    [{ quoteId: 'quote-x' }, {}, 404, 'NOT_FOUND'],
  ];
  for (const [overrides, quoteOverrides, status, code] of cases) {
    const quote = insertQuote(db, { supply_kg: 60000, remaining_kg: 60000, ...quoteOverrides });
    const attempt = callModule(db, {
      method: 'POST',
      path: '/api/orders',
      body: orderBody(quote.id, overrides),
    });
    await assert.rejects(
      attempt.run(),
      (error) => error instanceof TradingError && error.status === status && error.code === code,
      JSON.stringify(overrides) + JSON.stringify(quoteOverrides) + ' 应 ' + status + ' ' + code,
    );
    assert.deepEqual(accountQuery(db, 'account-01'), before);
    assert.equal(remainingKg(db, quote.id), 60000);
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orders').get().n, 0);

  // 合同失效（派生 EXPIRED，禁止直读 status 列）→ 409 CONTRACT_INACTIVE。
  const quote = insertQuote(db);
  db.exec("UPDATE contracts SET expires_at = '2020-01-01' WHERE id = 'contract-01'");
  const expiredContract = callModule(db, {
    method: 'POST',
    path: '/api/orders',
    body: orderBody(quote.id),
  });
  await assert.rejects(
    expiredContract.run(),
    (error) => error.status === 409 && error.code === 'CONTRACT_INACTIVE',
  );
  db.exec("UPDATE contracts SET expires_at = '2099-12-31' WHERE id = 'contract-01'");

  // 合同卖家 ≠ 报价卖家 → 409 CONTRACT_INACTIVE。
  db.exec("INSERT INTO sellers VALUES ('seller-b', '其他卖家')");
  const foreignQuote = insertQuote(db, { seller_id: 'seller-b' });
  const foreignContract = callModule(db, {
    method: 'POST',
    path: '/api/orders',
    body: orderBody(foreignQuote.id),
  });
  await assert.rejects(
    foreignContract.run(),
    (error) => error.status === 409 && error.code === 'CONTRACT_INACTIVE',
  );

  // 账户停用 → 409 ACCOUNT_DISABLED。
  db.exec("UPDATE accounts SET status = 'DISABLED' WHERE id = 'account-01'");
  const disabled = callModule(db, {
    method: 'POST',
    path: '/api/orders',
    body: orderBody(quote.id),
  });
  await assert.rejects(
    disabled.run(),
    (error) => error.status === 409 && error.code === 'ACCOUNT_DISABLED',
  );
  db.exec("UPDATE accounts SET status = 'ACTIVE' WHERE id = 'account-01'");
  assert.deepEqual(accountQuery(db, 'account-01'), before);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orders').get().n, 0);

  // 卖家/运营不能下单（角色 403）。
  for (const role of ['seller', 'ops']) {
    const attempt = callModule(db, {
      method: 'POST',
      path: '/api/orders',
      role,
      body: orderBody(quote.id),
    });
    await assert.rejects(attempt.run(), (error) => error.status === 403);
  }
});

test('1.2 非整吨 19,950 kg：下单金额与结算同式（U3）一致', async (t) => {
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  deposit(db);
  const quote = insertQuote(db);
  const created = await placeOrder(db, quote.id, { quantityKg: 19950 });
  assert.equal(created.status, 201);
  const order = created.payload.order;
  assert.equal(order.estimatedFen, moneyFen(order.unitPriceFenPerTon, 19950));
  assert.equal(order.estimatedFen, 7980000);
  assert.equal(order.frozenFen, order.estimatedFen);
  assert.equal(accountQuery(db, 'account-01').availableFen, 20000);
});

test('1.3 幂等：同键重放只一单一冻结、跨买家 404、同键改数量 409、并发只记一次账', async (t) => {
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  deposit(db);
  const quote = insertQuote(db);
  const first = await placeOrder(db, quote.id);
  assert.equal(first.status, 201);

  // 同键同载荷重放 → 200 首次结果；订单已接单也不漂移（首次创建快照）。
  db.prepare('UPDATE orders SET status = ? WHERE id = ?').run('ACCEPTED', first.payload.order.id);
  const replay = await placeOrder(db, quote.id);
  assert.equal(replay.status, 200);
  assert.deepEqual(replay.payload, first.payload);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orders').get().n, 1);
  assert.equal(ledgerOf(db, first.payload.order.id).length, 1);

  // 同键改数量 → 409 IDEMPOTENCY_CONFLICT，不产生新订单。
  const conflict = callModule(db, {
    method: 'POST',
    path: '/api/orders',
    body: orderBody(quote.id, { quantityKg: 10000 }),
  });
  await assert.rejects(
    conflict.run(),
    (error) => error.status === 409 && error.code === 'IDEMPOTENCY_CONFLICT',
  );

  // 跨买家复用他人 requestId → 404。
  addSecondBuyer(db);
  const crossBuyer = callModule(db, {
    method: 'POST',
    path: '/api/orders',
    role: 'buyer-2',
    body: orderBody(quote.id),
  });
  await assert.rejects(crossBuyer.run(), (error) => error.status === 404);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orders').get().n, 1);

  // 并发 Promise.all 同键下单：一次 201 一次 200，只一单一 FREEZE。
  const concurrentDb = openClassroomDatabase(':memory:');
  t.after(() => concurrentDb.close());
  deposit(concurrentDb);
  const concurrentQuote = insertQuote(concurrentDb);
  const attempts = [0, 1].map(() =>
    callModule(concurrentDb, {
      method: 'POST',
      path: '/api/orders',
      body: orderBody(concurrentQuote.id, { requestId: 'req-concurrent' }),
    }),
  );
  await Promise.all(attempts.map((attempt) => attempt.run()));
  const statuses = attempts.map((attempt) => attempt.calls[0].status).sort();
  assert.deepEqual(statuses, [200, 201]);
  assert.equal(concurrentDb.prepare('SELECT COUNT(*) AS n FROM orders').get().n, 1);
  assert.equal(
    concurrentDb.prepare('SELECT COUNT(*) AS n FROM ledger_entries WHERE type = ?').get('FREEZE').n,
    1,
  );
  assert.deepEqual(accountQuery(concurrentDb, 'account-01'), {
    totalFen: 8000000,
    reservedFen: 8000000,
    availableFen: 0,
  });
});

test('2.1 撤单/拒单逆事务：一 FREEZE 一 RELEASE、冻结与可供量复原；接单后撤单 409', async (t) => {
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  deposit(db);
  const quote = insertQuote(db);

  // 买家撤单：CANCELLED、可用恢复、可供量回补、事件留痕。
  const first = await placeOrder(db, quote.id);
  const cancelled = await act(db, first.payload.order.id, 'cancel', 'buyer');
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.payload.order.status, 'CANCELLED');
  assert.deepEqual(accountQuery(db, 'account-01'), {
    totalFen: 8000000,
    reservedFen: 0,
    availableFen: 8000000,
  });
  assert.equal(remainingKg(db, quote.id), 40000);
  const ledger = ledgerOf(db, first.payload.order.id);
  assert.deepEqual(
    ledger.map((entry) => entry.type),
    ['FREEZE', 'RELEASE'],
  );
  assert.equal(ledger[1].amount_fen, 8000000);
  const cancelledDetail = await detail(db, first.payload.order.id);
  assert.ok(cancelledDetail.payload.events.some((event) => event.action === 'CANCEL'));
  // 重复撤单按重放返回 200，不重复释放/回补。
  const replay = await act(db, first.payload.order.id, 'cancel', 'buyer');
  assert.equal(replay.status, 200);
  assert.equal(replay.payload.order.status, 'CANCELLED');
  assert.equal(ledgerOf(db, first.payload.order.id).length, 2);
  assert.equal(remainingKg(db, quote.id), 40000);

  // 卖家拒单：REJECTED，效果与撤单相同。
  const second = await placeOrder(db, quote.id, { requestId: 'req-order-02' });
  const rejected = await act(db, second.payload.order.id, 'reject', 'seller');
  assert.equal(rejected.status, 200);
  assert.equal(rejected.payload.order.status, 'REJECTED');
  assert.deepEqual(
    ledgerOf(db, second.payload.order.id).map((entry) => entry.type),
    ['FREEZE', 'RELEASE'],
  );
  assert.deepEqual(accountQuery(db, 'account-01'), {
    totalFen: 8000000,
    reservedFen: 0,
    availableFen: 8000000,
  });
  assert.equal(remainingKg(db, quote.id), 40000);

  // 接单后撤单 → 409 INVALID_STATE，订单与资金不变。
  const third = await placeOrder(db, quote.id, { requestId: 'req-order-03' });
  await act(db, third.payload.order.id, 'accept', 'seller');
  const lateCancel = callModule(db, {
    method: 'POST',
    path: '/api/orders/' + third.payload.order.id + '/cancel',
  });
  await assert.rejects(
    lateCancel.run(),
    (error) => error.status === 409 && error.code === 'INVALID_STATE',
  );
  assert.equal(accountQuery(db, 'account-01').reservedFen, 8000000);
  assert.equal(remainingKg(db, quote.id), 20000);
  // 接单后拒单同样 409。
  const lateReject = callModule(db, {
    method: 'POST',
    path: '/api/orders/' + third.payload.order.id + '/reject',
    role: 'seller',
  });
  await assert.rejects(lateReject.run(), (error) => error.status === 409);

  // 角色 403：卖家不能撤单、买家不能接单/拒单、运营均不可。
  for (const [action, role] of [
    ['cancel', 'seller'],
    ['accept', 'buyer'],
    ['reject', 'buyer'],
    ['cancel', 'ops'],
    ['accept', 'ops'],
  ]) {
    const attempt = callModule(db, {
      method: 'POST',
      path: '/api/orders/' + third.payload.order.id + '/' + action,
      role,
    });
    await assert.rejects(attempt.run(), (error) => error.status === 403);
  }

  // 归属 404：他买家撤单、他卖家接单、未知订单。
  addSecondBuyer(db);
  const foreignCancel = callModule(db, {
    method: 'POST',
    path: '/api/orders/' + third.payload.order.id + '/cancel',
    role: 'buyer-2',
  });
  await assert.rejects(foreignCancel.run(), (error) => error.status === 404);
  db.exec("INSERT INTO sellers VALUES ('seller-b', '其他卖家')");
  db.exec(
    "INSERT INTO identities VALUES ('user-seller-b', 'seller', 'seller-b', '销售同学 B', 'classroom-seller-b')",
  );
  const foreignAccept = callModule(db, {
    method: 'POST',
    path: '/api/orders/' + third.payload.order.id + '/accept',
    role: 'seller-b',
  });
  await assert.rejects(foreignAccept.run(), (error) => error.status === 404);
  const missing = callModule(db, { method: 'POST', path: '/api/orders/order-x/cancel' });
  await assert.rejects(missing.run(), (error) => error.status === 404);
});

test('2.2 接单：卖家详情含收货站/数量/提货方式/要求到站时间/报价时效，接单后双方读回已接单', async (t) => {
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  deposit(db);
  const quote = insertQuote(db, { deliver_by: '2099-12-30T12:00:00Z' });
  const created = await placeOrder(db, quote.id);
  const orderId = created.payload.order.id;

  // 接单前卖家详情：承诺决策所需数据齐全（P4 限制仅约束下单前目录查询）。
  const sellerView = await detail(db, orderId, 'seller');
  assert.equal(sellerView.status, 200);
  assert.equal(sellerView.payload.order.deliveryAddressName, '太仓课堂收货站');
  assert.equal(sellerView.payload.order.quantityKg, 20000);
  assert.equal(sellerView.payload.order.pickupMode, 'DELIVERY');
  assert.equal(sellerView.payload.order.requiredArrivalAt, '2099-12-30T08:00:00.000Z');
  assert.equal(sellerView.payload.quote.expiresAt, '2099-12-31T00:00:00Z');
  assert.equal(sellerView.payload.quote.deliverBy, '2099-12-30T12:00:00Z');

  const accepted = await act(db, orderId, 'accept', 'seller');
  assert.equal(accepted.status, 200);
  assert.equal(accepted.payload.order.status, 'ACCEPTED');
  // 接单不产生资金流水（仍只有一条 FREEZE）。
  assert.deepEqual(
    ledgerOf(db, orderId).map((entry) => entry.type),
    ['FREEZE'],
  );
  // 双方刷新均为已接单，事件留痕含要求到站时间。
  const buyerView = await detail(db, orderId, 'buyer');
  assert.equal(buyerView.payload.order.status, 'ACCEPTED');
  const acceptEvent = buyerView.payload.events.find((event) => event.action === 'ACCEPT');
  assert.equal(acceptEvent.fromStatus, 'PENDING_ACCEPT');
  assert.equal(acceptEvent.toStatus, 'ACCEPTED');
  assert.equal(acceptEvent.detail.requiredArrivalAt, '2099-12-30T08:00:00.000Z');
  // 重复接单重放 200，不重复写事件。
  const eventCount = buyerView.payload.events.length;
  const replay = await act(db, orderId, 'accept', 'seller');
  assert.equal(replay.status, 200);
  assert.equal(replay.payload.order.status, 'ACCEPTED');
  assert.equal((await detail(db, orderId)).payload.events.length, eventCount);
});

test('2.3 自提快照：运价 0、到站价=出厂价、强制按装（忽略合同按卸）、收货站仅记录', async (t) => {
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  deposit(db, 7600000);
  // 合同按卸口径 + 无线路的货源地：自提仍强制按装、不依赖线路核价。
  db.exec("UPDATE contracts SET settlement_basis = 'UNLOADED_WEIGHT' WHERE id = 'contract-01'");
  const quote = insertQuote(db, { source_site_id: 'source-05' });
  const created = await placeOrder(db, quote.id, { pickupMode: 'SELF_PICKUP' });
  assert.equal(created.status, 201);
  const order = created.payload.order;
  assert.equal(order.pickupMode, 'SELF_PICKUP');
  assert.equal(order.freightFenPerTon, 0);
  assert.equal(order.unitPriceFenPerTon, order.exWorksFenPerTon);
  assert.equal(order.estimatedFen, 7600000);
  assert.equal(order.settlementBasis, 'LOADED_WEIGHT');
  assert.equal(order.deliveryAddressId, 'address-01');
  assert.deepEqual(accountQuery(db, 'account-01'), {
    totalFen: 7600000,
    reservedFen: 7600000,
    availableFen: 0,
  });
  // 三端详情正确区分提货方式。
  for (const role of ['buyer', 'seller', 'ops']) {
    const view = await detail(db, order.id, role);
    assert.equal(view.payload.order.pickupMode, 'SELF_PICKUP');
    assert.equal(view.payload.order.freightFenPerTon, 0);
    assert.equal(view.payload.settlement.settlementBasis, 'LOADED_WEIGHT');
  }
});

test('2.3 列表/详情：本主体过滤、状态筛选、事件/履约版本/流水与派生标记聚合', async (t) => {
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  deposit(db);
  const quote = insertQuote(db);
  const created = await placeOrder(db, quote.id);
  const orderId = created.payload.order.id;

  // 履约版本化夹具：v1 超差 + 验封异常，v2 修正重量（旧值留痕）。
  const insertFulfillment = db.prepare(
    `INSERT INTO fulfillments
       (order_id, version, loaded_kg, unloaded_kg, seal_check, loaded_at, unloaded_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  insertFulfillment.run(
    orderId,
    1,
    20000,
    19900,
    'ABNORMAL',
    '2099-12-29T08:00:00Z',
    '2099-12-31T08:00:00Z',
    '2026-12-26T09:00:00Z',
  );
  insertFulfillment.run(
    orderId,
    2,
    20000,
    19990,
    'OK',
    '2099-12-29T08:00:00Z',
    '2099-12-31T08:00:00Z',
    '2026-12-26T10:00:00Z',
  );
  // 待买家确认 + 结算量 20,100 kg：待补款 = U3(20,100×400,000) − 8,000,000 = 40,000 分。
  db.prepare('UPDATE orders SET status = ?, settlement_kg = ? WHERE id = ?').run(
    'PENDING_BUYER_CONFIRM',
    20100,
    orderId,
  );
  const row = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
  const flags = derivedFlags(db, row);
  // 超差按原始磅单差值派生（v2 差 10 kg ≤ 60 kg 阈值 → 偏差内），验封取最近结论 OK。
  assert.equal(flags.over_tolerance, false);
  assert.equal(flags.seal_abnormal, false);
  assert.equal(flags.top_up_pending, true);
  assert.equal(flags.topUpPendingFen, 40000);
  assert.equal(flags.settlementAmountFen, 8040000);
  assert.equal(flags.arrival_overdue, false);

  // 详情聚合：事件、履约版本（append 不覆盖）、订单流水、结算信息。
  const view = await detail(db, orderId);
  assert.equal(view.payload.fulfillmentVersion, 2);
  assert.equal(view.payload.fulfillments.length, 2);
  assert.equal(view.payload.fulfillments[0].unloadedKg, 19900);
  assert.equal(view.payload.fulfillments[1].unloadedKg, 19990);
  assert.equal(view.payload.ledger.length, 1);
  assert.equal(view.payload.ledger[0].type, 'FREEZE');
  assert.equal(view.payload.settlement.settlementKg, 20100);
  assert.equal(view.payload.flags.top_up_pending, true);
  assert.ok(view.payload.events.some((event) => event.action === 'CREATE'));

  // 完成后超时复盘：实际卸货晚于要求到站 → arrival_overdue。
  db.prepare('UPDATE orders SET status = ? WHERE id = ?').run('COMPLETED', orderId);
  const completed = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
  assert.equal(derivedFlags(db, completed).arrival_overdue, true);
  assert.equal(derivedFlags(db, completed).top_up_pending, false);

  // 超差与验封异常标记（v1 数据单独构造一单验证；补到账覆盖小额货款）。
  deposit(db, 400000);
  const second = await placeOrder(db, quote.id, { requestId: 'req-order-02', quantityKg: 1000 });
  insertFulfillment.run(
    second.payload.order.id,
    1,
    1000,
    900,
    'ABNORMAL',
    '2099-12-29T08:00:00Z',
    '2099-12-30T07:00:00Z',
    '2026-12-26T09:00:00Z',
  );
  const abnormalRow = db.prepare('SELECT * FROM orders WHERE id = ?').get(second.payload.order.id);
  const abnormalFlags = derivedFlags(db, abnormalRow);
  assert.equal(abnormalFlags.over_tolerance, true);
  assert.equal(abnormalFlags.seal_abnormal, true);

  // 列表：买家/卖家只见本主体，运营全量；状态筛选。
  addSecondBuyer(db);
  const buyerList = callModule(db, { path: '/api/orders' });
  assert.equal(await buyerList.run(), true);
  assert.equal(buyerList.calls[0].payload.orders.length, 2);
  const otherList = callModule(db, { path: '/api/orders', role: 'buyer-2' });
  assert.equal(await otherList.run(), true);
  assert.equal(otherList.calls[0].payload.orders.length, 0);
  const opsList = callModule(db, { path: '/api/orders', role: 'ops' });
  assert.equal(await opsList.run(), true);
  assert.equal(opsList.calls[0].payload.orders.length, 2);
  const filtered = callModule(db, { path: '/api/orders', query: 'status=COMPLETED' });
  assert.equal(await filtered.run(), true);
  assert.equal(filtered.calls[0].payload.orders.length, 1);
  assert.equal(filtered.calls[0].payload.orders[0].id, orderId);
  const badFilter = callModule(db, { path: '/api/orders', query: 'status=UNKNOWN' });
  await assert.rejects(badFilter.run(), (error) => error.status === 400);
  // 列表行含双方名称与派生标记。
  const listRow = opsList.calls[0].payload.orders.find((order) => order.id === orderId);
  assert.equal(listRow.buyerName, '课堂买家 A');
  assert.equal(listRow.sellerName, '课堂卖家 A');
  assert.equal(listRow.flags.arrival_overdue, true);

  // 非本主体详情 404。
  const foreign = callModule(db, { path: '/api/orders/' + orderId, role: 'buyer-2' });
  await assert.rejects(foreign.run(), (error) => error.status === 404);
});

test('HTTP：下单→幂等→接单全链路，重启读回；READ_ONLY 403、无 token 401、未知子路径 404', async () => {
  const path = tempDbPath();
  let orderId;
  await withServer({ dbPath: path }, async (origin) => {
    const deposited = await api(origin, 'POST', '/api/deposits', {
      token: 'classroom-ops',
      body: { buyerId: 'buyer-01', paymentRef: 'PAY-HTTP-01', amountFen: 8000000 },
    });
    assert.equal(deposited.status, 201);
    const quote = await api(origin, 'POST', '/api/quotes', {
      token: 'classroom-seller',
      body: {
        requestId: 'req-http-quote',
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
      body: orderBody(quote.body.id, { requestId: 'req-http-order' }),
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.order.estimatedFen, 8000000);
    orderId = created.body.order.id;
    const replay = await api(origin, 'POST', '/api/orders', {
      token: 'classroom-buyer',
      body: orderBody(quote.body.id, { requestId: 'req-http-order' }),
    });
    assert.equal(replay.status, 200);
    assert.deepEqual(replay.body, created.body);
    // 余额不足走真实 HTTP：附加字段随错误体返回。
    const poor = await api(origin, 'POST', '/api/orders', {
      token: 'classroom-buyer',
      body: orderBody(quote.body.id, { requestId: 'req-http-order-2' }),
    });
    assert.equal(poor.status, 422);
    assert.equal(poor.body.error.code, 'INSUFFICIENT_BALANCE');
    assert.equal(poor.body.error.availableFen, 0);
    assert.equal(poor.body.error.shortfallFen, 8000000);
    const accepted = await api(origin, 'POST', '/api/orders/' + orderId + '/accept', {
      token: 'classroom-seller',
    });
    assert.equal(accepted.status, 200);
    assert.equal(accepted.body.order.status, 'ACCEPTED');
    // 无 token 401、未知子路径不认领 → 底座 404。
    const anonymous = await api(origin, 'GET', '/api/orders');
    assert.equal(anonymous.status, 401);
    const unknown = await api(origin, 'POST', '/api/orders/' + orderId + '/unknown-action', {
      token: 'classroom-seller',
    });
    assert.equal(unknown.status, 404);
  });
  // 重启后刷新读回（持久化）。
  await withServer({ dbPath: path }, async (origin) => {
    const buyer = await api(origin, 'GET', '/api/orders/' + orderId, { token: 'classroom-buyer' });
    assert.equal(buyer.status, 200);
    assert.equal(buyer.body.order.status, 'ACCEPTED');
    const seller = await api(origin, 'GET', '/api/orders', { token: 'classroom-seller' });
    assert.equal(seller.body.orders[0].id, orderId);
  });
  await withServer({ dbPath: path, readOnly: true }, async (origin) => {
    const blocked = await api(origin, 'POST', '/api/orders', {
      token: 'classroom-buyer',
      body: orderBody('quote-x'),
    });
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.error.code, 'READ_ONLY');
    const read = await api(origin, 'GET', '/api/orders', { token: 'classroom-buyer' });
    assert.equal(read.status, 200);
  });
});
