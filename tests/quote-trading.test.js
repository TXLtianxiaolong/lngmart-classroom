import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

import { findIdentity } from '../server/bootstrap.js';
import { openClassroomDatabase } from '../server/database.js';
import { createClassroomServer } from '../server/index.js';
import { TradingError, writeTransaction } from '../server/trading/helpers.js';
import { deductSupply, handle, owns, restoreSupply } from '../server/trading/quotes.js';

const tempDirectories = [];
// Windows keeps SQLite files locked until close; remove temp dirs after all test hooks ran.
after(() => {
  for (const directory of tempDirectories) {
    rmSync(directory, { force: true, recursive: true, maxRetries: 10, retryDelay: 100 });
  }
});

function tempDbPath(prefix) {
  const directory = mkdtempSync(join(tmpdir(), prefix));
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

const validQuote = {
  requestId: 'req-quote-01',
  sourceSiteId: 'source-01',
  exWorksFenPerTon: 380000,
  supplyKg: 20000,
  pickupModes: 'BOTH',
  expiresAt: '2099-12-31T00:00:00Z',
};

async function publish(db, overrides = {}) {
  const attempt = callModule(db, {
    method: 'POST',
    path: '/api/quotes',
    role: 'seller',
    body: { ...validQuote, ...overrides },
  });
  assert.equal(await attempt.run(), true);
  return attempt.calls[0];
}

// SQL 夹具：直接落一条报价（用于构造停用货源地、已过期等 API 无法产生的状态）。
function insertQuote(db, overrides = {}) {
  const row = {
    id: 'quote-fx-' + Math.random().toString(36).slice(2, 10),
    seller_id: 'seller-01',
    source_site_id: 'source-01',
    ex_works_fen_per_ton: 380000,
    supply_kg: 20000,
    remaining_kg: 20000,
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

async function buyerList(db, deliveryAddressId = 'address-01') {
  const attempt = callModule(db, {
    path: '/api/quotes',
    query: 'deliveryAddressId=' + deliveryAddressId,
    role: 'buyer',
  });
  assert.equal(await attempt.run(), true);
  assert.equal(attempt.calls[0].status, 200);
  return attempt.calls[0].payload;
}

test('owns 纯函数：只认领本模块四个端点，不认领底座与他模块路径', () => {
  assert.equal(owns('/api/quotes', 'POST'), true);
  assert.equal(owns('/api/quotes', 'GET'), true);
  assert.equal(owns('/api/quotes/quote-01/void', 'POST'), true);
  assert.equal(owns('/api/contract', 'GET'), true);
  for (const [path, method] of [
    ['/api/quotes', 'PUT'],
    ['/api/quotes/quote-01', 'PUT'],
    ['/api/quotes/quote-01/void', 'GET'],
    ['/api/contract', 'POST'],
    ['/api/bootstrap', 'GET'],
    ['/api/routes', 'POST'],
    ['/api/orders', 'POST'],
    ['/api/other', 'GET'],
  ])
    assert.equal(owns(path, method), false, method + ' ' + path);
});

test('1.1 发布成功：201 快照正确，幂等重放 200 首次结果，同键异载荷 409', async (t) => {
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  const first = await publish(db);
  assert.equal(first.status, 201);
  assert.equal(first.payload.sellerId, 'seller-01');
  assert.equal(first.payload.sourceSiteId, 'source-01');
  assert.equal(first.payload.exWorksFenPerTon, 380000);
  assert.equal(first.payload.supplyKg, 20000);
  assert.equal(first.payload.remainingKg, 20000);
  assert.equal(first.payload.status, 'ACTIVE');
  assert.equal(first.payload.pickupModes, 'BOTH');

  // 同键同载荷 → 200 返回首次结果；即使余量已被扣减/状态已作废也不漂移。
  db.prepare('UPDATE quotes SET remaining_kg = 0 WHERE id = ?').run(first.payload.id);
  const replay = await publish(db);
  assert.equal(replay.status, 200);
  assert.deepEqual(replay.payload, first.payload);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM quotes').get().n, 1);

  // 同键改载荷 → 409 IDEMPOTENCY_CONFLICT，不产生新记录。
  const conflict = callModule(db, {
    method: 'POST',
    path: '/api/quotes',
    role: 'seller',
    body: { ...validQuote, supplyKg: 30000 },
  });
  await assert.rejects(
    conflict.run(),
    (error) =>
      error instanceof TradingError &&
      error.status === 409 &&
      error.code === 'IDEMPOTENCY_CONFLICT',
  );
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM quotes').get().n, 1);

  // 卖家刷新回读自己的报价（R1.3）。
  const list = callModule(db, { path: '/api/quotes', role: 'seller' });
  assert.equal(await list.run(), true);
  assert.equal(list.calls[0].payload.quotes.length, 1);
  assert.equal(list.calls[0].payload.quotes[0].id, first.payload.id);
});

test('1.1 发布校验：价格/供量/有效期 422，货源地归属 403、停用 409，角色 403', async (t) => {
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  const badBodies = [
    [{ exWorksFenPerTon: 0 }, 422],
    [{ exWorksFenPerTon: -1 }, 422],
    [{ exWorksFenPerTon: 1.5 }, 422],
    [{ supplyKg: 0 }, 422],
    [{ supplyKg: -5 }, 422],
    [{ supplyKg: 100.5 }, 422],
    [{ expiresAt: '2020-01-01T00:00:00Z' }, 422],
    [{ expiresAt: '不是时刻' }, 422],
    [{ pickupModes: 'AIR_DROP' }, 422],
    [{ deliverBy: '不是时刻' }, 422],
    [{ sourceSiteId: 'address-01' }, 403],
    [{ sourceSiteId: 'source-unknown' }, 403],
    [{ sourceSiteId: 'source-08' }, 409],
  ];
  for (const [overrides, status] of badBodies) {
    const attempt = callModule(db, {
      method: 'POST',
      path: '/api/quotes',
      role: 'seller',
      body: { ...validQuote, ...overrides },
    });
    await assert.rejects(
      attempt.run(),
      (error) => error.status === status,
      JSON.stringify(overrides) + ' 应 ' + status,
    );
  }
  // 停用货源地错误码固定 SOURCE_DISABLED。
  const disabled = callModule(db, {
    method: 'POST',
    path: '/api/quotes',
    role: 'seller',
    body: { ...validQuote, sourceSiteId: 'source-08' },
  });
  await assert.rejects(disabled.run(), (error) => error.code === 'SOURCE_DISABLED');
  // 买家/运营不能发价。
  for (const role of ['buyer', 'ops']) {
    const attempt = callModule(db, {
      method: 'POST',
      path: '/api/quotes',
      role,
      body: validQuote,
    });
    await assert.rejects(
      attempt.run(),
      (error) => error instanceof TradingError && error.status === 403,
    );
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM quotes').get().n, 0);
});

test('1.2 作废与作废并重发：关联保留、买家灰显、重复作废重放、越权 404/403', async (t) => {
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  const { payload: original } = await publish(db);

  const voidOnce = callModule(db, {
    method: 'POST',
    path: '/api/quotes/' + original.id + '/void',
    role: 'seller',
  });
  assert.equal(await voidOnce.run(), true);
  assert.equal(voidOnce.calls[0].status, 200);
  assert.equal(voidOnce.calls[0].payload.quote.status, 'VOIDED');
  // 作废时间：首次作废写入 UTC ISO 时刻（R1.4 买家端展示作废状态与时间）。
  const voidedAt = voidOnce.calls[0].payload.quote.voidedAt;
  assert.ok(voidedAt, '作废后 voidedAt 非空');
  assert.equal(new Date(voidedAt).toISOString(), voidedAt, 'voidedAt 为规范化 ISO 时刻');
  assert.ok(Math.abs(Date.parse(voidedAt) - Date.now()) < 60000, 'voidedAt 接近当前时刻');
  // 重复作废按重放返回同一结果，voided_at 不被改写。
  const voidAgain = callModule(db, {
    method: 'POST',
    path: '/api/quotes/' + original.id + '/void',
    role: 'seller',
  });
  assert.equal(await voidAgain.run(), true);
  assert.deepEqual(voidAgain.calls[0].payload, voidOnce.calls[0].payload);
  assert.equal(voidAgain.calls[0].payload.quote.voidedAt, voidedAt, '重放作废 voidedAt 不变');
  assert.equal(
    db.prepare('SELECT voided_at FROM quotes WHERE id = ?').get(original.id).voided_at,
    voidedAt,
  );

  // 买家端仍展示该报价，灰显 QUOTE_VOIDED（R1.4 不隐藏）。
  const list = await buyerList(db);
  const item = list.quotes.find((q) => q.id === original.id);
  assert.equal(item.status, 'VOIDED');
  assert.equal(item.selectable, false);
  assert.equal(item.unavailableReason, 'QUOTE_VOIDED');
  assert.ok(item.unavailableMessage.includes('作废'));
  assert.equal(item.voidedAt, voidedAt, '买家视图读回作废时间');

  // reissue=1 返回原参数预填与 relatedQuoteId。
  const reissue = callModule(db, {
    method: 'POST',
    path: '/api/quotes/' + original.id + '/void',
    query: 'reissue=1',
    role: 'seller',
  });
  assert.equal(await reissue.run(), true);
  assert.deepEqual(reissue.calls[0].payload.reissue, {
    sourceSiteId: 'source-01',
    exWorksFenPerTon: 380000,
    supplyKg: 20000,
    pickupModes: 'BOTH',
    deliverBy: null,
    expiresAt: '2099-12-31T00:00:00.000Z',
    relatedQuoteId: original.id,
  });

  // 携关联改价重发 → 201，related_quote_id 保留。
  const reissued = await publish(db, {
    requestId: 'req-quote-02',
    exWorksFenPerTon: 375000,
    relatedQuoteId: reissue.calls[0].payload.reissue.relatedQuoteId,
  });
  assert.equal(reissued.status, 201);
  assert.equal(reissued.payload.relatedQuoteId, original.id);
  assert.equal(reissued.payload.exWorksFenPerTon, 375000);
  assert.equal(reissued.payload.voidedAt, null, '未作废报价 voidedAt 为 null');
  const sellerList = callModule(db, { path: '/api/quotes', role: 'seller' });
  assert.equal(await sellerList.run(), true);
  const sellerRows = Object.fromEntries(sellerList.calls[0].payload.quotes.map((q) => [q.id, q]));
  assert.equal(sellerRows[original.id].voidedAt, voidedAt, '卖家列表读回作废时间');
  assert.equal(sellerRows[reissued.payload.id].voidedAt, null);

  // 关联未作废报价 → 409；关联他人报价 → 404。
  const activeRelated = callModule(db, {
    method: 'POST',
    path: '/api/quotes',
    role: 'seller',
    body: { ...validQuote, requestId: 'req-quote-03', relatedQuoteId: reissued.payload.id },
  });
  await assert.rejects(
    activeRelated.run(),
    (error) => error instanceof TradingError && error.status === 409,
  );
  db.exec("INSERT INTO sellers VALUES ('seller-b', '其他卖家')");
  const foreign = insertQuote(db, { seller_id: 'seller-b' });
  const foreignRelated = callModule(db, {
    method: 'POST',
    path: '/api/quotes',
    role: 'seller',
    body: { ...validQuote, requestId: 'req-quote-04', relatedQuoteId: foreign.id },
  });
  await assert.rejects(
    foreignRelated.run(),
    (error) => error instanceof TradingError && error.status === 404,
  );
  // 作废他人报价 → 404；买家作废 → 403。
  const foreignVoid = callModule(db, {
    method: 'POST',
    path: '/api/quotes/' + foreign.id + '/void',
    role: 'seller',
  });
  await assert.rejects(
    foreignVoid.run(),
    (error) => error instanceof TradingError && error.status === 404,
  );
  const buyerVoid = callModule(db, {
    method: 'POST',
    path: '/api/quotes/' + original.id + '/void',
    role: 'buyer',
  });
  await assert.rejects(
    buyerVoid.run(),
    (error) => error instanceof TradingError && error.status === 403,
  );
});

test('1.2/R1.6 作废与过期仅约束新下单：已生成订单快照不受影响', async (t) => {
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  const quote = insertQuote(db, { id: 'quote-01' });
  const now = '2026-12-26T08:00:00Z';
  db.prepare(
    `INSERT INTO orders
       (id, order_no, buyer_id, seller_id, quote_id, contract_id, request_id,
        source_site_id, delivery_address_id, pickup_mode, quantity_kg, required_arrival_at,
        ex_works_fen_per_ton, freight_fen_per_ton, unit_price_fen_per_ton, truck_capacity_kg,
        estimated_fen, frozen_fen, settlement_basis, tolerance_bp, status, created_at, updated_at)
     VALUES ('order-01', 'LNG-20261226-01', 'buyer-01', 'seller-01', 'quote-01', 'contract-01',
             'req-01', 'source-01', 'address-01', 'DELIVERY', 20000, '2026-12-27T08:00:00Z',
             380000, 20000, 400000, 22000, 8000000, 8000000, 'LOADED_WEIGHT', 30,
             'PENDING_ACCEPT', ?, ?)`,
  ).run(now, now);
  const before = db.prepare('SELECT * FROM orders WHERE id = ?').get('order-01');

  const voided = callModule(db, {
    method: 'POST',
    path: '/api/quotes/quote-01/void',
    role: 'seller',
  });
  assert.equal(await voided.run(), true);
  db.prepare("UPDATE quotes SET expires_at = '2020-01-01T00:00:00Z' WHERE id = ?").run(quote.id);

  const after = db.prepare('SELECT * FROM orders WHERE id = ?').get('order-01');
  assert.deepEqual(after, before);
  assert.equal(after.status, 'PENDING_ACCEPT');
  assert.equal(after.unit_price_fen_per_ton, 400000);
});

test('2.1 按站核价：三行价格 3,800+200=4,000、到站价升序、换站重新核价、未选站 400', async (t) => {
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  const q1 = insertQuote(db, { source_site_id: 'source-01', ex_works_fen_per_ton: 380000 });
  const q2 = insertQuote(db, { source_site_id: 'source-02', ex_works_fen_per_ton: 390000 });
  const q3 = insertQuote(db, { source_site_id: 'source-03', ex_works_fen_per_ton: 385000 });
  const q7 = insertQuote(db, { source_site_id: 'source-07', ex_works_fen_per_ton: 370000 });

  // 太仓站：启海 380,000 + 20,000 = 400,000 分/吨（3,800 + 200 = 4,000 元/吨）。
  const atTaicang = await buyerList(db, 'address-01');
  const taicang = atTaicang.quotes.find((q) => q.id === q1.id);
  assert.equal(taicang.exWorksFenPerTon, 380000);
  assert.equal(taicang.freightFenPerTon, 20000);
  assert.equal(taicang.deliveredFenPerTon, 400000);
  assert.equal(taicang.selectable, true);
  assert.equal(taicang.unavailableReason, null);
  assert.equal(taicang.sourceSiteName, '启海课堂 LNG 接收站');
  assert.equal(atTaicang.deliveryAddressName, '太仓课堂收货站');
  assert.equal(taicang.contract.settlementBasis, 'LOADED_WEIGHT');
  assert.equal(taicang.contract.toleranceBp, 30);

  // 锡山站：到站价升序与出厂价升序不同（400,000 < 400,500 < 402,000），无线路的排最后。
  const atXishan = await buyerList(db, 'address-02');
  assert.deepEqual(
    atXishan.quotes.map((q) => q.id),
    [q3.id, q7.id, q2.id, q1.id],
  );
  assert.deepEqual(
    atXishan.quotes.slice(0, 3).map((q) => q.deliveredFenPerTon),
    [400000, 400500, 402000],
  );
  // 换站后同一报价按新线路重新核价：启海到锡山无线路 → 灰显。
  const moved = atXishan.quotes.find((q) => q.id === q1.id);
  assert.equal(moved.freightFenPerTon, null);
  assert.equal(moved.deliveredFenPerTon, null);
  assert.equal(moved.selectable, false);
  assert.equal(moved.unavailableReason, 'ROUTE_UNAVAILABLE');

  // 未选站 → 400；他人收货站 → 404。
  const noStation = callModule(db, { path: '/api/quotes', role: 'buyer' });
  await assert.rejects(
    noStation.run(),
    (error) => error instanceof TradingError && error.status === 400,
  );
  db.exec(
    "INSERT INTO buyers VALUES ('buyer-b', '其他买家', 'APPROVED'); INSERT INTO delivery_addresses (id, buyer_id, name, address, status) VALUES ('address-b', 'buyer-b', '他人收货站', '示例区', 'APPROVED')",
  );
  const foreignStation = callModule(db, {
    path: '/api/quotes',
    query: 'deliveryAddressId=address-b',
    role: 'buyer',
  });
  await assert.rejects(
    foreignStation.run(),
    (error) => error instanceof TradingError && error.status === 404,
  );
});

test('2.1/2.3 五类灰显原因逐一返回且不隐藏；remaining=0 灰显 SUPPLY_NOT_ENOUGH', async (t) => {
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  const disabled = insertQuote(db, { source_site_id: 'source-08' });
  const noRoute = insertQuote(db, { source_site_id: 'source-04' });
  const expired = insertQuote(db, { expires_at: '2020-01-01T00:00:00Z' });
  const soldOut = insertQuote(db, { remaining_kg: 0 });
  const voided = insertQuote(db, { status: 'VOIDED' });
  const healthy = insertQuote(db, {});

  const list = await buyerList(db);
  assert.equal(list.quotes.length, 6);
  const byId = Object.fromEntries(list.quotes.map((q) => [q.id, q]));
  const expectations = [
    [disabled.id, 'SOURCE_DISABLED', '停用'],
    [noRoute.id, 'ROUTE_UNAVAILABLE', '线路'],
    [expired.id, 'QUOTE_EXPIRED', '有效期'],
    [soldOut.id, 'SUPPLY_NOT_ENOUGH', '可供量'],
    [voided.id, 'QUOTE_VOIDED', '作废'],
  ];
  for (const [id, reason, keyword] of expectations) {
    assert.equal(byId[id].selectable, false, id);
    assert.equal(byId[id].unavailableReason, reason, id);
    assert.ok(byId[id].unavailableMessage.includes(keyword), id);
  }
  assert.equal(byId[healthy.id].selectable, true);
  assert.equal(byId[healthy.id].unavailableReason, null);

  // 多条件叠加按固定优先级取其一：作废 + 过期 + 售罄 → QUOTE_VOIDED。
  const stacked = insertQuote(db, {
    status: 'VOIDED',
    expires_at: '2020-01-01T00:00:00Z',
    remaining_kg: 0,
  });
  const after = await buyerList(db);
  assert.equal(after.quotes.find((q) => q.id === stacked.id).unavailableReason, 'QUOTE_VOIDED');
});

test('2.2 自提口径：运价 0、到站价=出厂价、配送运价锚点；自提专属报价按出厂价排序', async (t) => {
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  const both = insertQuote(db, { pickup_modes: 'BOTH' });
  const selfOnly = insertQuote(db, { pickup_modes: 'SELF_PICKUP', ex_works_fen_per_ton: 395000 });
  const deliveryOnly = insertQuote(db, { pickup_modes: 'DELIVERY', ex_works_fen_per_ton: 370000 });

  const list = await buyerList(db);
  const byId = Object.fromEntries(list.quotes.map((q) => [q.id, q]));
  // BOTH：顶层配送三行价，另附自提口径与锚点（R1.7）。
  assert.equal(byId[both.id].freightFenPerTon, 20000);
  assert.equal(byId[both.id].deliveredFenPerTon, 400000);
  assert.deepEqual(byId[both.id].selfPickup, {
    freightFenPerTon: 0,
    deliveredFenPerTon: 380000,
    deliveryFreightAnchorFenPerTon: 20000,
    anchorNote: '配送含运费 200 元/吨，自提找车成本低于此则更省。',
  });
  // 自提专属：运价恒 0、到站价=出厂价，排序键用出厂价 395,000。
  assert.equal(byId[selfOnly.id].freightFenPerTon, 0);
  assert.equal(byId[selfOnly.id].deliveredFenPerTon, 395000);
  assert.equal(byId[selfOnly.id].selfPickup.deliveryFreightAnchorFenPerTon, 20000);
  assert.equal(byId[deliveryOnly.id].selfPickup, null);
  assert.deepEqual(
    list.quotes.map((q) => q.id),
    [deliveryOnly.id, selfOnly.id, both.id],
  );

  // 无可用线路的站：自提也按 R1.2 灰显，锚点为 null。
  const noRoute = insertQuote(db, { pickup_modes: 'SELF_PICKUP', source_site_id: 'source-04' });
  const atXishan = await buyerList(db, 'address-02');
  const item = atXishan.quotes.find((q) => q.id === noRoute.id);
  assert.equal(item.selectable, false);
  assert.equal(item.unavailableReason, 'ROUTE_UNAVAILABLE');
  assert.equal(item.selfPickup.deliveryFreightAnchorFenPerTon, null);
  assert.equal(item.selfPickup.anchorNote, null);
});

test('2.2 合同摘要：口径/允差/途损归属，状态经 currentContracts 派生而非直读列', async (t) => {
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  const attempt = callModule(db, { path: '/api/contract', role: 'buyer' });
  assert.equal(await attempt.run(), true);
  const { contract } = attempt.calls[0].payload;
  assert.equal(contract.id, 'contract-01');
  assert.equal(contract.status, 'ACTIVE');
  assert.equal(contract.settlementBasis, 'LOADED_WEIGHT');
  assert.equal(contract.toleranceBp, 30);
  assert.equal(contract.lossBearer, 'buyer');
  assert.ok(contract.lossNote.includes('买家'));

  // 原始 status 列保持 ACTIVE，仅到期日过期 → 派生 EXPIRED（证明未直读 status 列）。
  db.exec("UPDATE contracts SET expires_at = '2000-01-01' WHERE id = 'contract-01'");
  assert.equal(
    db.prepare("SELECT status FROM contracts WHERE id = 'contract-01'").get().status,
    'ACTIVE',
  );
  const expiredAttempt = callModule(db, { path: '/api/contract', role: 'buyer' });
  assert.equal(await expiredAttempt.run(), true);
  assert.equal(expiredAttempt.calls[0].payload.contract.status, 'EXPIRED');

  // 按卸口径 → 途损卖家担。
  db.exec(
    "UPDATE contracts SET expires_at = '2099-12-31', settlement_basis = 'UNLOADED_WEIGHT' WHERE id = 'contract-01'",
  );
  const unloaded = callModule(db, { path: '/api/contract', role: 'buyer' });
  assert.equal(await unloaded.run(), true);
  assert.equal(unloaded.calls[0].payload.contract.lossBearer, 'seller');

  // 卖家/运营无权读买家合同摘要。
  for (const role of ['seller', 'ops']) {
    const forbidden = callModule(db, { path: '/api/contract', role });
    await assert.rejects(
      forbidden.run(),
      (error) => error instanceof TradingError && error.status === 403,
    );
  }
});

test('2.3 deductSupply/restoreSupply：恰好买断、边界守卫、事务回滚（供订单模块联用）', async (t) => {
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  const quote = insertQuote(db, { supply_kg: 20000, remaining_kg: 20000 });

  // 扣减到恰好买断：remaining=0 合法。
  assert.deepEqual(
    writeTransaction(db, () => deductSupply(db, quote.id, 15000)),
    {
      quoteId: quote.id,
      remainingKg: 5000,
    },
  );
  assert.deepEqual(
    writeTransaction(db, () => deductSupply(db, quote.id, 5000)),
    {
      quoteId: quote.id,
      remainingKg: 0,
    },
  );
  // 买断后买家查价灰显 SUPPLY_NOT_ENOUGH（SQL fixture 验证，联测前的约束确认）。
  const soldOut = await buyerList(db);
  const item = soldOut.quotes.find((q) => q.id === quote.id);
  assert.equal(item.selectable, false);
  assert.equal(item.unavailableReason, 'SUPPLY_NOT_ENOUGH');

  // 再扣 → 409；回补后恢复可选；超回补 → 409。
  assert.throws(
    () => writeTransaction(db, () => deductSupply(db, quote.id, 1)),
    (error) =>
      error instanceof TradingError && error.status === 409 && error.code === 'SUPPLY_NOT_ENOUGH',
  );
  assert.deepEqual(
    writeTransaction(db, () => restoreSupply(db, quote.id, 20000)),
    {
      quoteId: quote.id,
      remainingKg: 20000,
    },
  );
  const restored = await buyerList(db);
  assert.equal(restored.quotes.find((q) => q.id === quote.id).selectable, true);
  assert.throws(
    () => writeTransaction(db, () => restoreSupply(db, quote.id, 1)),
    (error) => error instanceof TradingError && error.status === 409,
  );

  // 缺记录 404、非法数量 422。
  for (const helper of [deductSupply, restoreSupply]) {
    assert.throws(
      () => helper(db, 'quote-missing', 1000),
      (error) => error instanceof TradingError && error.status === 404,
    );
    for (const bad of [0, -1, 1.5, '1000'])
      assert.throws(
        () => helper(db, quote.id, bad),
        (error) => error instanceof TradingError && error.status === 422,
      );
  }

  // 在调用方事务内抛错 → 扣减随事务整体回滚。
  assert.throws(() =>
    writeTransaction(db, () => {
      deductSupply(db, quote.id, 8000);
      throw new Error('订单侧失败');
    }),
  );
  assert.equal(
    db.prepare('SELECT remaining_kg FROM quotes WHERE id = ?').get(quote.id).remaining_kg,
    20000,
  );
});

test('HTTP：发布后重启双方读回仍在；READ_ONLY 403、无 token 401、未知路径 404', async () => {
  const path = tempDbPath('lngmart-quote-');
  let quoteId;
  await withServer({ dbPath: path }, async (origin) => {
    const created = await api(origin, 'POST', '/api/quotes', {
      token: 'classroom-seller',
      body: validQuote,
    });
    assert.equal(created.status, 201);
    quoteId = created.body.id;
    // 幂等重放走真实 HTTP。
    const replay = await api(origin, 'POST', '/api/quotes', {
      token: 'classroom-seller',
      body: validQuote,
    });
    assert.equal(replay.status, 200);
    assert.deepEqual(replay.body, created.body);
  });
  // 重启后刷新读回（R1.3 持久化）。
  await withServer({ dbPath: path }, async (origin) => {
    const seller = await api(origin, 'GET', '/api/quotes', { token: 'classroom-seller' });
    assert.equal(seller.status, 200);
    assert.equal(seller.body.quotes[0].id, quoteId);
    const buyer = await api(origin, 'GET', '/api/quotes?deliveryAddressId=address-01', {
      token: 'classroom-buyer',
    });
    assert.equal(buyer.status, 200);
    const item = buyer.body.quotes.find((q) => q.id === quoteId);
    assert.equal(item.deliveredFenPerTon, 400000);
    assert.equal(item.selectable, true);
    const contract = await api(origin, 'GET', '/api/contract', { token: 'classroom-buyer' });
    assert.equal(contract.status, 200);
    assert.equal(contract.body.contract.toleranceBp, 30);
    // 未选站 400 与错误格式。
    const noStation = await api(origin, 'GET', '/api/quotes', { token: 'classroom-buyer' });
    assert.equal(noStation.status, 400);
    assert.ok(noStation.body.error.message.includes('收货站'));
    // 无 token → 401（router 横切）。
    const anonymous = await api(origin, 'GET', '/api/quotes?deliveryAddressId=address-01');
    assert.equal(anonymous.status, 401);
    // 未知子路径不认领 → 底座 404。
    const unknown = await api(origin, 'GET', '/api/quotes/' + quoteId, {
      token: 'classroom-buyer',
    });
    assert.equal(unknown.status, 404);
  });
  await withServer({ dbPath: path, readOnly: true }, async (origin) => {
    const blocked = await api(origin, 'POST', '/api/quotes', {
      token: 'classroom-seller',
      body: validQuote,
    });
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.error.code, 'READ_ONLY');
    // 只读实例仍可读。
    const read = await api(origin, 'GET', '/api/quotes?deliveryAddressId=address-01', {
      token: 'classroom-buyer',
    });
    assert.equal(read.status, 200);
  });
});

test('2.3 全链路联测：买断灰显 → 拒单回补可再下单 → 撤单回补恢复可选（真实 HTTP，无 SQL fixture）', async () => {
  await withServer({ dbPath: ':memory:' }, async (origin) => {
    // 运营登记到账：16,000,000 分，覆盖两次 20,000 kg × 400,000 分/吨 = 8,000,000 分货款。
    const deposit = await api(origin, 'POST', '/api/deposits', {
      token: 'classroom-ops',
      body: { buyerId: 'buyer-01', paymentRef: 'PAY-Q23-001', amountFen: 16000000 },
    });
    assert.equal(deposit.status, 201);

    // 卖家发布：启海 → 太仓，380,000 + 20,000 = 400,000 分/吨，可供 20,000 kg。
    const created = await api(origin, 'POST', '/api/quotes', {
      token: 'classroom-seller',
      body: { ...validQuote, requestId: 'req-q23-quote' },
    });
    assert.equal(created.status, 201);
    const quoteId = created.body.id;
    const quoteItem = async () => {
      const list = await api(origin, 'GET', '/api/quotes?deliveryAddressId=address-01', {
        token: 'classroom-buyer',
      });
      assert.equal(list.status, 200);
      return list.body.quotes.find((q) => q.id === quoteId);
    };
    assert.equal((await quoteItem()).selectable, true);

    // 买家恰好买断 20,000 kg → remaining=0，报价灰显 SUPPLY_NOT_ENOUGH。
    const orderBody = {
      quoteId,
      deliveryAddressId: 'address-01',
      quantityKg: 20000,
      requiredArrivalAt: '2099-12-30T00:00:00Z',
      pickupMode: 'DELIVERY',
    };
    const firstOrder = await api(origin, 'POST', '/api/orders', {
      token: 'classroom-buyer',
      body: { ...orderBody, requestId: 'req-q23-order-1' },
    });
    assert.equal(firstOrder.status, 201);
    assert.equal(firstOrder.body.order.status, 'PENDING_ACCEPT');
    const soldOut = await quoteItem();
    assert.equal(soldOut.remainingKg, 0);
    assert.equal(soldOut.selectable, false);
    assert.equal(soldOut.unavailableReason, 'SUPPLY_NOT_ENOUGH');

    // 售罄期间再下单（余额充足）→ 409 SUPPLY_NOT_ENOUGH，不产生新订单。
    const blocked = await api(origin, 'POST', '/api/orders', {
      token: 'classroom-buyer',
      body: { ...orderBody, requestId: 'req-q23-order-blocked' },
    });
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.error.code, 'SUPPLY_NOT_ENOUGH');

    // 卖家拒单 → RELEASE 释放冻结 + 回补可供量，报价恢复可选。
    const rejected = await api(
      origin,
      'POST',
      '/api/orders/' + firstOrder.body.order.id + '/reject',
      { token: 'classroom-seller' },
    );
    assert.equal(rejected.status, 200);
    assert.equal(rejected.body.order.status, 'REJECTED');
    const restored = await quoteItem();
    assert.equal(restored.remainingKg, 20000);
    assert.equal(restored.selectable, true);
    assert.equal(restored.unavailableReason, null);

    // 回补后买家可再次下单成功（新 requestId）。
    const secondOrder = await api(origin, 'POST', '/api/orders', {
      token: 'classroom-buyer',
      body: { ...orderBody, requestId: 'req-q23-order-2' },
    });
    assert.equal(secondOrder.status, 201);
    assert.equal(secondOrder.body.order.status, 'PENDING_ACCEPT');
    assert.equal((await quoteItem()).remainingKg, 0);

    // 买家撤单同样回补 → 报价再次恢复可选、可下单。
    const cancelled = await api(
      origin,
      'POST',
      '/api/orders/' + secondOrder.body.order.id + '/cancel',
      { token: 'classroom-buyer' },
    );
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.body.order.status, 'CANCELLED');
    const backAgain = await quoteItem();
    assert.equal(backAgain.remainingKg, 20000);
    assert.equal(backAgain.selectable, true);
    const thirdOrder = await api(origin, 'POST', '/api/orders', {
      token: 'classroom-buyer',
      body: { ...orderBody, requestId: 'req-q23-order-3' },
    });
    assert.equal(thirdOrder.status, 201);
  });
});
