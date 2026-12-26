// 任务 07 争议模块测试：一次异议、补证互见、终局裁决（默认口径量/区间/类别/版本引用）、
// 裁决后限制与意见留痕、自提限制与课堂对照案例（add-dispute-module tasks 1.1–3.2）。
// 交割联测（add-settlement-module 已完成）：文末两条真实 HTTP 全链路用例覆盖
// 裁决 ADJUST/KEEP 后买家确认→卖家最终确认的结算、账务与标记保留。
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

import { findIdentity } from '../server/bootstrap.js';
import { openClassroomDatabase } from '../server/database.js';
import { createClassroomServer } from '../server/index.js';
import { handle as handleDisputes, owns } from '../server/trading/disputes.js';
import { appendLedger } from '../server/trading/funds.js';
import {
  expectedSettlementKg,
  handle as handleFulfillment,
} from '../server/trading/fulfillment.js';
import { moneyFen, overTolerance, writeTransaction } from '../server/trading/helpers.js';
import { derivedFlags, handle as handleOrders } from '../server/trading/orders.js';

const tempDirectories = [];
// Windows 下 SQLite 文件关闭后才解锁，全部测试结束后再清理临时目录。
after(() => {
  for (const directory of tempDirectories)
    rmSync(directory, { force: true, recursive: true, maxRetries: 10, retryDelay: 100 });
});

function tempDbPath() {
  const directory = mkdtempSync(join(tmpdir(), 'lngmart-dispute-'));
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
function insertQuote(db) {
  const id = 'quote-fx-' + Math.random().toString(36).slice(2, 10);
  db.prepare(
    `INSERT INTO quotes
       (id, seller_id, source_site_id, ex_works_fen_per_ton, supply_kg, remaining_kg,
        pickup_modes, deliver_by, expires_at, status, related_quote_id, request_id, created_at)
     VALUES (?, 'seller-01', 'source-01', 380000, 40000, 40000, 'BOTH', NULL,
             '2099-12-31T00:00:00Z', 'ACTIVE', NULL, NULL, '2026-12-26T08:00:00Z')`,
  ).run(id);
  return id;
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
    requestId: 'req-dispute-order-' + Math.random().toString(36).slice(2, 10),
    quoteId,
    deliveryAddressId: 'address-01',
    quantityKg: 20000,
    requiredArrivalAt: '2099-12-30T08:00:00Z',
    pickupMode: 'DELIVERY',
    ...overrides,
  };
}

async function okModule(db, handler, options) {
  const attempt = callModule(db, handler, options);
  assert.equal(await attempt.run(), true);
  return attempt.calls[0];
}

async function placeOrder(db, quoteId, overrides = {}) {
  const call = await okModule(db, handleOrders, {
    method: 'POST',
    path: '/api/orders',
    body: orderBody(quoteId, overrides),
  });
  assert.equal(call.status, 201);
  return call.payload.order;
}

// 履约动作复用 fulfillment 模块 handle 造数。
async function fulfill(db, orderId, action, { role = 'seller', body, method = 'POST' } = {}) {
  return okModule(db, handleFulfillment, {
    method,
    path: '/api/orders/' + orderId + '/' + action,
    body,
    role,
  });
}

// 争议动作探针：成功返回响应，业务错误按 TradingError/CatalogError 抛出。
function act(db, orderId, action, { role = 'buyer', body, method = 'POST' } = {}) {
  return callModule(db, handleDisputes, {
    method,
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

function orderRow(db, orderId) {
  return db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
}

function disputeRow(db, orderId) {
  return db.prepare('SELECT * FROM disputes WHERE order_id = ?').get(orderId);
}

function evidenceRows(db, orderId) {
  return db
    .prepare(
      `SELECT e.* FROM dispute_evidence e JOIN disputes d ON d.id = e.dispute_id
        WHERE d.order_id = ? ORDER BY e.created_at, e.rowid`,
    )
    .all(orderId);
}

function ledgerOf(db, orderId) {
  return db.prepare('SELECT * FROM ledger_entries WHERE order_id = ? ORDER BY rowid').all(orderId);
}

function accountRow(db) {
  return db.prepare('SELECT * FROM accounts WHERE id = ?').get('account-01');
}

function events(db, orderId) {
  return db
    .prepare('SELECT * FROM order_events WHERE order_id = ? ORDER BY created_at, rowid')
    .all(orderId);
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

function disputeBody(overrides = {}) {
  return {
    category: 'WEIGHT',
    reason: '实收比实装少 100 kg，超出合同允差，申请复核。',
    evidenceKind: 'PHOTO',
    evidenceRef: 'upload/unload-ticket-0001.jpg',
    ...overrides,
  };
}

// 造数：入账→报价→下单→接单→报备→配送→装 20,000→卸 19,900→提交（待买家确认、超差）。
async function pendingOrder(
  db,
  { pickupMode = 'DELIVERY', unload = unloadBody(), settlementKg = 20000 } = {},
) {
  deposit(db);
  const quoteId = insertQuote(db);
  const order = await placeOrder(db, quoteId, { pickupMode });
  await okModule(db, handleOrders, {
    method: 'POST',
    path: '/api/orders/' + order.id + '/accept',
    role: 'seller',
  });
  await fulfill(db, order.id, 'vehicle', {
    role: pickupMode === 'SELF_PICKUP' ? 'buyer' : 'seller',
    body: vehicleBody,
  });
  await fulfill(db, order.id, 'dispatch');
  await fulfill(db, order.id, 'load', { body: loadBody() });
  if (pickupMode === 'DELIVERY')
    await fulfill(db, order.id, 'unload', { role: 'buyer', body: unload });
  await fulfill(db, order.id, 'fulfillment', { body: { settlementKg } });
  return order;
}

// 造数：已发起异议（DISPUTED）的配送单。
async function disputedOrder(db) {
  const order = await pendingOrder(db);
  await ok(db, order.id, 'dispute', { body: disputeBody() });
  return order;
}

// 第二个买家（归属 404 校验用）。
function addSecondBuyer(db) {
  db.exec("INSERT INTO buyers VALUES ('buyer-02', '课堂买家 B', 'APPROVED')");
  db.exec(
    "INSERT INTO identities VALUES ('user-buyer-2', 'buyer', 'buyer-02', '采购同学 B', 'classroom-buyer-2')",
  );
}

test('owns 纯函数：只认领争议端点，不认领订单/履约/结算与底座路径', () => {
  for (const [path, method] of [
    ['/api/orders/order-01/dispute', 'POST'],
    ['/api/orders/order-01/dispute-evidence', 'POST'],
    ['/api/orders/order-01/resolve', 'POST'],
    ['/api/orders/order-01/dispute', 'GET'],
  ])
    assert.equal(owns(path, method), true, method + ' ' + path);
  for (const [path, method] of [
    ['/api/orders/order-01/dispute', 'PUT'],
    ['/api/orders/order-01/dispute-evidence', 'GET'],
    ['/api/orders/order-01/resolve', 'GET'],
    ['/api/orders/order-01/accept', 'POST'],
    ['/api/orders/order-01/confirm-receipt', 'POST'],
    ['/api/orders/order-01/confirm-settlement', 'POST'],
    ['/api/orders/order-01/fulfillment', 'POST'],
    ['/api/orders/order-01', 'GET'],
    ['/api/orders', 'POST'],
    ['/api/bootstrap', 'GET'],
    ['/api/orders/order-01/unknown', 'POST'],
  ])
    assert.equal(owns(path, method), false, method + ' ' + path);
});

test('1.1 异议进入复核：DISPUTED、冻结不变、无额外流水；缺失 422、重复 409、角色 403、归属 404', async (t) => {
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  addSecondBuyer(db);
  const order = await pendingOrder(db);
  assert.equal(orderRow(db, order.id).status, 'PENDING_BUYER_CONFIRM');
  assert.equal(derivedFlags(db, orderRow(db, order.id)).over_tolerance, true);
  const accountBefore = accountRow(db);
  const ledgerBefore = ledgerOf(db, order.id);

  // 理由/证据引用/类别缺失 → 422 VALIDATION_FAILED，状态与资金不变。
  await fails(
    db,
    order.id,
    'dispute',
    { body: disputeBody({ reason: ' ' }) },
    422,
    'VALIDATION_FAILED',
  );
  await fails(
    db,
    order.id,
    'dispute',
    { body: disputeBody({ evidenceRef: undefined }) },
    422,
    'VALIDATION_FAILED',
  );
  await fails(
    db,
    order.id,
    'dispute',
    { body: disputeBody({ evidenceKind: undefined }) },
    422,
    'VALIDATION_FAILED',
  );
  await fails(
    db,
    order.id,
    'dispute',
    { body: disputeBody({ category: 'OTHER' }) },
    422,
    'VALIDATION_FAILED',
  );
  assert.equal(orderRow(db, order.id).status, 'PENDING_BUYER_CONFIRM');
  assert.equal(disputeRow(db, order.id), undefined);

  // 卖家/运营替买家异议 → 403；非本主体买家 → 404。
  await fails(db, order.id, 'dispute', { role: 'seller', body: disputeBody() }, 403, 'FORBIDDEN');
  await fails(db, order.id, 'dispute', { role: 'ops', body: disputeBody() }, 403, 'FORBIDDEN');
  await fails(db, order.id, 'dispute', { role: 'buyer-2', body: disputeBody() }, 404, 'NOT_FOUND');

  // 买家异议成功 → 201 DISPUTED，disputes OPEN、证据 party=buyer。
  const raised = await ok(db, order.id, 'dispute', {
    body: disputeBody({ evidenceNote: '卸货磅单照片' }),
  });
  assert.equal(raised.status, 201);
  assert.equal(raised.payload.order.status, 'DISPUTED');
  assert.equal(raised.payload.dispute.status, 'OPEN');
  assert.equal(raised.payload.dispute.category, 'WEIGHT');
  assert.equal(raised.payload.evidence.length, 1);
  assert.equal(raised.payload.evidence[0].partyRole, 'buyer');
  assert.equal(raised.payload.evidence[0].ref, 'upload/unload-ticket-0001.jpg');
  const row = orderRow(db, order.id);
  assert.equal(row.status, 'DISPUTED');
  assert.equal(row.dispute_id, raised.payload.dispute.id);
  // 冻结不变、无额外资金流水。
  assert.equal(row.frozen_fen, 8000000);
  assert.deepEqual(accountRow(db), accountBefore);
  assert.deepEqual(ledgerOf(db, order.id), ledgerBefore);
  assert.equal(ledgerOf(db, order.id).length, 1);
  assert.equal(ledgerOf(db, order.id)[0].type, 'FREEZE');
  const disputeEvent = events(db, order.id).find((e) => e.action === 'DISPUTE');
  assert.equal(disputeEvent.from_status, 'PENDING_BUYER_CONFIRM');
  assert.equal(disputeEvent.to_status, 'DISPUTED');

  // 重复异议 → 409 DISPUTE_ALREADY_OPEN，状态与资金不变。
  await fails(db, order.id, 'dispute', { body: disputeBody() }, 409, 'DISPUTE_ALREADY_OPEN');
  assert.equal(orderRow(db, order.id).status, 'DISPUTED');
  assert.deepEqual(accountRow(db), accountBefore);

  // 非 PENDING_BUYER_CONFIRM 状态（新单待接单）→ 409 INVALID_STATE。
  const quoteId = insertQuote(db);
  deposit(db);
  const fresh = await placeOrder(db, quoteId);
  await fails(db, fresh.id, 'dispute', { body: disputeBody() }, 409, 'INVALID_STATE');
});

test('1.2 补证仅追加：状态不变、双方互见；DISPUTED 下非裁决动作不改状态', async (t) => {
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  addSecondBuyer(db);
  const order = await disputedOrder(db);
  const ledgerBefore = ledgerOf(db, order.id);

  // 卖家补证：磅单说明 + 照片引用 → 200，状态仍 DISPUTED。
  const sellerAdded = await ok(db, order.id, 'dispute-evidence', {
    role: 'seller',
    body: { kind: 'TICKET', ref: 'upload/load-ticket-0001.jpg', note: '装货磅单复核无误。' },
  });
  assert.equal(sellerAdded.status, 200);
  assert.equal(sellerAdded.payload.order.status, 'DISPUTED');
  assert.equal(sellerAdded.payload.evidence.length, 2);
  assert.equal(sellerAdded.payload.evidence[1].partyRole, 'seller');
  // 买家补证同样仅追加。
  await ok(db, order.id, 'dispute-evidence', {
    body: { kind: 'NOTE', note: '补充卸货过程说明。' },
  });
  assert.equal(evidenceRows(db, order.id).length, 3);
  assert.equal(orderRow(db, order.id).status, 'DISPUTED');

  // 双方互见：买家与卖家读到同一份完整证据。
  const buyerView = await ok(db, order.id, 'dispute', { method: 'GET' });
  const sellerView = await ok(db, order.id, 'dispute', { role: 'seller', method: 'GET' });
  assert.deepEqual(buyerView.payload.evidence, sellerView.payload.evidence);
  assert.equal(buyerView.payload.evidence.length, 3);
  assert.equal(buyerView.payload.evidence[1].note, '装货磅单复核无误。');
  // 非本主体 404；运营可见（裁决工作台）。
  await fails(db, order.id, 'dispute', { role: 'buyer-2', method: 'GET' }, 404, 'NOT_FOUND');
  await ok(db, order.id, 'dispute', { role: 'ops', method: 'GET' });

  // 校验：运营补证 403；类型缺失 422；引用与说明全缺 422。
  await fails(
    db,
    order.id,
    'dispute-evidence',
    { role: 'ops', body: { kind: 'NOTE', note: 'x' } },
    403,
    'FORBIDDEN',
  );
  await fails(
    db,
    order.id,
    'dispute-evidence',
    { role: 'seller', body: { note: '缺类型' } },
    422,
    'VALIDATION_FAILED',
  );
  await fails(
    db,
    order.id,
    'dispute-evidence',
    { role: 'seller', body: { kind: 'NOTE' } },
    422,
    'VALIDATION_FAILED',
  );
  // 未进入争议的单补证 → 409 INVALID_STATE。
  const quoteId = insertQuote(db);
  deposit(db);
  const fresh = await placeOrder(db, quoteId);
  await fails(
    db,
    fresh.id,
    'dispute-evidence',
    { role: 'seller', body: { kind: 'NOTE', note: 'x' } },
    409,
    'INVALID_STATE',
  );

  // DISPUTED 下非裁决动作不改状态：卖家撤回重提被状态机拒绝。
  const resubmit = callModule(db, handleFulfillment, {
    method: 'POST',
    path: '/api/orders/' + order.id + '/fulfillment',
    query: 'resubmit=1',
    body: { settlementKg: 20000 },
    role: 'seller',
  });
  const accountNow = accountRow(db); // 前面为造新单又入账/冻结，以其后快照为基准。
  await assert.rejects(resubmit.run(), (error) => error.status === 409);
  assert.equal(orderRow(db, order.id).status, 'DISPUTED');
  assert.deepEqual(accountRow(db), accountNow);
  assert.deepEqual(ledgerOf(db, order.id), ledgerBefore);
});

test('2.1 终局裁决：默认口径量、区间与类别校验、版本引用、ADJUDICATED、不动资金、理由互见', async (t) => {
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  const order = await disputedOrder(db);
  const accountBefore = accountRow(db);
  const ledgerBefore = ledgerOf(db, order.id);
  const version = 3; // 报备→装货→卸货共 3 版。

  // 角色 403。
  await fails(
    db,
    order.id,
    'resolve',
    { role: 'buyer', body: { resolution: 'KEEP', fulfillmentVersion: version } },
    403,
    'FORBIDDEN',
  );
  await fails(
    db,
    order.id,
    'resolve',
    { role: 'seller', body: { resolution: 'KEEP', fulfillmentVersion: version } },
    403,
    'FORBIDDEN',
  );

  // 输入校验：结果枚举 / 版本缺失 / 版本不存在 / 非整数复核量 → 422，争议保持 OPEN。
  await fails(
    db,
    order.id,
    'resolve',
    { role: 'ops', body: { resolution: 'REFUND', fulfillmentVersion: version } },
    422,
    'VALIDATION_FAILED',
  );
  await fails(
    db,
    order.id,
    'resolve',
    { role: 'ops', body: { resolution: 'KEEP' } },
    422,
    'VALIDATION_FAILED',
  );
  await fails(
    db,
    order.id,
    'resolve',
    { role: 'ops', body: { resolution: 'KEEP', fulfillmentVersion: 99 } },
    422,
    'VALIDATION_FAILED',
  );
  await fails(
    db,
    order.id,
    'resolve',
    {
      role: 'ops',
      body: { resolution: 'ADJUST', fulfillmentVersion: version, resolvedSettlementKg: 19950.5 },
    },
    422,
    'VALIDATION_FAILED',
  );
  // ADJUST 越界（区间 [19900, 20000]）→ 422 RESOLUTION_OUT_OF_RANGE。
  for (const kg of [19899, 20001])
    await fails(
      db,
      order.id,
      'resolve',
      {
        role: 'ops',
        body: {
          resolution: 'ADJUST',
          fulfillmentVersion: version,
          resolvedSettlementKg: kg,
          reasonCategory: 'TICKET_ERROR',
          evidenceRef: 'upload/recheck.jpg',
        },
      },
      422,
      'RESOLUTION_OUT_OF_RANGE',
    );
  // 偏离默认无类别 / 有类别无凭证 → 422 VALIDATION_FAILED。
  await fails(
    db,
    order.id,
    'resolve',
    {
      role: 'ops',
      body: { resolution: 'ADJUST', fulfillmentVersion: version, resolvedSettlementKg: 19950 },
    },
    422,
    'VALIDATION_FAILED',
  );
  await fails(
    db,
    order.id,
    'resolve',
    {
      role: 'ops',
      body: {
        resolution: 'ADJUST',
        fulfillmentVersion: version,
        resolvedSettlementKg: 19950,
        reasonCategory: 'TICKET_ERROR',
      },
    },
    422,
    'VALIDATION_FAILED',
  );
  // KEEP 携带非默认量 → 422 RESOLUTION_OUT_OF_RANGE。
  await fails(
    db,
    order.id,
    'resolve',
    {
      role: 'ops',
      body: { resolution: 'KEEP', fulfillmentVersion: version, resolvedSettlementKg: 19950 },
    },
    422,
    'RESOLUTION_OUT_OF_RANGE',
  );
  // 全部失败后争议 OPEN、订单 DISPUTED、资金不变。
  assert.equal(disputeRow(db, order.id).status, 'OPEN');
  assert.equal(orderRow(db, order.id).status, 'DISPUTED');
  assert.deepEqual(accountRow(db), accountBefore);
  assert.deepEqual(ledgerOf(db, order.id), ledgerBefore);

  // 默认 KEEP：不传复核量 → 合同口径量 20,000（按装）。
  const resolved = await ok(db, order.id, 'resolve', {
    role: 'ops',
    body: {
      resolution: 'KEEP',
      fulfillmentVersion: version,
      resolutionNote: '磅单复核无误，维持合同口径量。',
    },
  });
  assert.equal(resolved.status, 200);
  assert.equal(resolved.payload.order.status, 'PENDING_BUYER_CONFIRM');
  assert.equal(resolved.payload.order.settlementSource, 'ADJUDICATED');
  assert.equal(resolved.payload.order.settlementKg, 20000);
  assert.equal(resolved.payload.dispute.status, 'RESOLVED');
  assert.equal(resolved.payload.dispute.resolution, 'KEEP');
  assert.equal(resolved.payload.dispute.resolvedSettlementKg, 20000);
  assert.equal(resolved.payload.dispute.fulfillmentVersion, version);
  // 裁决不动账户与流水；over_tolerance 原始标记保留。
  assert.deepEqual(accountRow(db), accountBefore);
  assert.deepEqual(ledgerOf(db, order.id), ledgerBefore);
  assert.equal(resolved.payload.flags.over_tolerance, true);
  assert.equal(derivedFlags(db, orderRow(db, order.id)).over_tolerance, true);
  // 理由买卖双方可见。
  const buyerView = await ok(db, order.id, 'dispute', { method: 'GET' });
  const sellerView = await ok(db, order.id, 'dispute', { role: 'seller', method: 'GET' });
  assert.equal(buyerView.payload.dispute.resolutionNote, '磅单复核无误，维持合同口径量。');
  assert.deepEqual(buyerView.payload.dispute, sellerView.payload.dispute);
  // 复用助手：ADJUDICATED 后应提结算量取复核量。
  assert.equal(expectedSettlementKg(db, orderRow(db, order.id)), 20000);
  const resolveEvent = events(db, order.id).find((e) => e.action === 'RESOLVE');
  assert.equal(resolveEvent.from_status, 'DISPUTED');
  assert.equal(resolveEvent.to_status, 'PENDING_BUYER_CONFIRM');
  assert.equal(JSON.parse(resolveEvent.detail_json).fulfillmentVersion, version);

  // 重复裁决 → 409 INVALID_STATE（争议已终局）。
  await fails(
    db,
    order.id,
    'resolve',
    { role: 'ops', body: { resolution: 'KEEP', fulfillmentVersion: version } },
    409,
    'INVALID_STATE',
  );
  // 非 DISPUTED 状态裁决 → 409 INVALID_STATE（另造待确认单）。
  const other = await pendingOrder(db);
  await fails(
    db,
    other.id,
    'resolve',
    { role: 'ops', body: { resolution: 'KEEP', fulfillmentVersion: 3 } },
    409,
    'INVALID_STATE',
  );
});

test('2.1 ADJUST 复核量：区间内成功、边界放行、复核量落库并供结算复用', async (t) => {
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  const order = await disputedOrder(db);
  const accountBefore = accountRow(db);
  const ledgerBefore = ledgerOf(db, order.id);
  // 区间下界 19,900 恰好放行（≠ 默认 20,000，须类别+凭证）。
  const resolved = await ok(db, order.id, 'resolve', {
    role: 'ops',
    body: {
      resolution: 'ADJUST',
      fulfillmentVersion: 3,
      resolvedSettlementKg: 19900,
      reasonCategory: 'TICKET_ERROR',
      evidenceRef: 'upload/recheck-ticket.jpg',
      resolutionNote: '装货磅单计量差错，按实收 19,900 kg 复核。',
    },
  });
  assert.equal(resolved.payload.order.settlementKg, 19900);
  assert.equal(resolved.payload.order.settlementSource, 'ADJUDICATED');
  assert.equal(resolved.payload.dispute.reasonCategory, 'TICKET_ERROR');
  assert.equal(resolved.payload.dispute.resolvedSettlementKg, 19900);
  const row = orderRow(db, order.id);
  assert.equal(row.settlement_source, 'ADJUDICATED');
  assert.equal(row.settlement_kg, 19900);
  assert.equal(row.dispute_id, resolved.payload.dispute.id);
  assert.equal(disputeRow(db, order.id).resolved_settlement_kg, 19900);
  assert.equal(expectedSettlementKg(db, row), 19900);
  // 预计扣款按复核量重算（U3）：4,000 元/吨 × 19,900 kg = 79,600 元。
  assert.equal(derivedFlags(db, row).settlementAmountFen, moneyFen(400000, 19900));
  assert.equal(derivedFlags(db, row).settlementAmountFen, 7960000);
  // 资金全程不变；over_tolerance 原始标记保留。
  assert.deepEqual(accountRow(db), accountBefore);
  assert.deepEqual(ledgerOf(db, order.id), ledgerBefore);
  assert.equal(derivedFlags(db, row).over_tolerance, true);
  // 上界 20,000 = 默认量：无需类别（另一单验证）。
  const orderB = await disputedOrder(db);
  const upper = await ok(db, orderB.id, 'resolve', {
    role: 'ops',
    body: { resolution: 'ADJUST', fulfillmentVersion: 3, resolvedSettlementKg: 20000 },
  });
  assert.equal(upper.payload.order.settlementKg, 20000);
});

test('2.2 裁决后：再异议 409 DISPUTE_FINAL、二次不服仅记录意见不阻断（交割见联测用例）', async (t) => {
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  const order = await disputedOrder(db);
  await ok(db, order.id, 'resolve', {
    role: 'ops',
    body: { resolution: 'KEEP', fulfillmentVersion: 3, resolutionNote: '维持合同口径量。' },
  });
  const accountBefore = accountRow(db);
  const ledgerBefore = ledgerOf(db, order.id);

  // 裁决后买家再异议 → 409 DISPUTE_FINAL，状态与资金不变。
  await fails(db, order.id, 'dispute', { body: disputeBody() }, 409, 'DISPUTE_FINAL');
  assert.equal(orderRow(db, order.id).status, 'PENDING_BUYER_CONFIRM');

  // 二次不服：买家记录意见（note 必填）→ 追加留痕、状态不变、不阻断。
  await fails(
    db,
    order.id,
    'dispute-evidence',
    { body: { kind: 'OPINION' } },
    422,
    'VALIDATION_FAILED',
  );
  const opinion = await ok(db, order.id, 'dispute-evidence', {
    body: { kind: 'OPINION', note: '对裁决结果保留意见，申请留痕。' },
  });
  assert.equal(opinion.payload.order.status, 'PENDING_BUYER_CONFIRM');
  assert.equal(opinion.payload.evidence.at(-1).note, '对裁决结果保留意见，申请留痕。');
  assert.equal(opinion.payload.evidence.at(-1).partyRole, 'buyer');
  const opinionEvent = events(db, order.id).at(-1);
  assert.equal(opinionEvent.action, 'ADD_EVIDENCE');
  assert.equal(opinionEvent.from_status, 'PENDING_BUYER_CONFIRM');
  assert.equal(opinionEvent.to_status, 'PENDING_BUYER_CONFIRM');
  assert.equal(JSON.parse(opinionEvent.detail_json).postResolution, true);
  // 卖家裁决后不能再补证；资金不变。
  await fails(
    db,
    order.id,
    'dispute-evidence',
    { role: 'seller', body: { kind: 'NOTE', note: 'x' } },
    403,
    'FORBIDDEN',
  );
  assert.deepEqual(accountRow(db), accountBefore);
  assert.deepEqual(ledgerOf(db, order.id), ledgerBefore);
  // over_tolerance 原始标记永久保留（裁决不消除）。
  assert.equal(derivedFlags(db, orderRow(db, order.id)).over_tolerance, true);
});

test('3.1 自提：重量异议 422；凭证异常异议一次；裁决仅 KEEP，任何 ADJUST 值 422', async (t) => {
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  const order = await pendingOrder(db, { pickupMode: 'SELF_PICKUP' });
  assert.equal(orderRow(db, order.id).settlement_basis, 'LOADED_WEIGHT');

  // 重量异议被拒 → 422 VALIDATION_FAILED，状态与资金不变。
  const accountBefore = accountRow(db);
  await fails(db, order.id, 'dispute', { body: disputeBody() }, 422, 'VALIDATION_FAILED');
  assert.equal(orderRow(db, order.id).status, 'PENDING_BUYER_CONFIRM');
  assert.equal(disputeRow(db, order.id), undefined);
  assert.deepEqual(accountRow(db), accountBefore);

  // 铅封异常可异议一次 → DISPUTED；重复 409。
  const raised = await ok(db, order.id, 'dispute', {
    body: disputeBody({ category: 'SEAL_ABNORMAL', reason: '装货铅封照片疑似异常，申请复核。' }),
  });
  assert.equal(raised.payload.order.status, 'DISPUTED');
  await fails(
    db,
    order.id,
    'dispute',
    { body: disputeBody({ category: 'SEAL_ABNORMAL' }) },
    409,
    'DISPUTE_ALREADY_OPEN',
  );

  // 任何 ADJUST 值（含区间内与等于默认量）→ 422 RESOLUTION_OUT_OF_RANGE，争议保持 OPEN。
  for (const kg of [19950, 20000, 20001])
    await fails(
      db,
      order.id,
      'resolve',
      {
        role: 'ops',
        body: {
          resolution: 'ADJUST',
          fulfillmentVersion: 2,
          resolvedSettlementKg: kg,
          reasonCategory: 'SEAL_ABNORMAL',
          evidenceRef: 'upload/seal-recheck.jpg',
        },
      },
      422,
      'RESOLUTION_OUT_OF_RANGE',
    );
  assert.equal(disputeRow(db, order.id).status, 'OPEN');
  assert.equal(orderRow(db, order.id).status, 'DISPUTED');

  // 仅 KEEP 可行：维持装货净重 20,000。
  const resolved = await ok(db, order.id, 'resolve', {
    role: 'ops',
    body: {
      resolution: 'KEEP',
      fulfillmentVersion: 2,
      resolutionNote: '铅封凭证复核真实有效，维持装货净重。',
    },
  });
  assert.equal(resolved.payload.order.status, 'PENDING_BUYER_CONFIRM');
  assert.equal(resolved.payload.order.settlementKg, 20000);
  assert.equal(resolved.payload.order.settlementSource, 'ADJUDICATED');
  assert.deepEqual(accountRow(db), accountBefore);
  assert.equal(ledgerOf(db, order.id).length, 1);
  // 裁决后再异议 → 409 DISPUTE_FINAL。
  await fails(
    db,
    order.id,
    'dispute',
    { body: disputeBody({ category: 'SEAL_ABNORMAL' }) },
    409,
    'DISPUTE_FINAL',
  );
});

test('3.2 课堂对照：合同切按卸后默认 19,900/79,600 元；阈值边界；争议全程冻结不变（交割见联测用例）', async (t) => {
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  // 阈值口径（U4 整数交叉相乘）：按装 20,000、允差 30bp → 阈值 60 kg；
  // 差 100 kg 超差、恰好 60 kg 偏差内、61 kg 超差。
  assert.equal(overTolerance(20000, 19900, 20000, 30), true);
  assert.equal(overTolerance(20000, 19940, 20000, 30), false);
  assert.equal(overTolerance(20000, 19939, 20000, 30), true);

  // 恰好等于阈值算偏差内：卸 19,940（差 60 kg）→ over_tolerance=false。
  const orderA = await pendingOrder(db, { unload: unloadBody({ unloadAfterKg: 15060 }) });
  assert.equal(derivedFlags(db, orderRow(db, orderA.id)).over_tolerance, false);

  // 合同切按卸后下新单（订单口径以下单快照为准，R3.6）：装 20,000/收 19,900。
  db.prepare(
    "UPDATE contracts SET settlement_basis = 'UNLOADED_WEIGHT' WHERE id = 'contract-01'",
  ).run();
  const order = await pendingOrder(db, { settlementKg: 19900 });
  const row = orderRow(db, order.id);
  assert.equal(row.settlement_basis, 'UNLOADED_WEIGHT');
  // 按卸基准 19,900：阈值 59.7 kg，差 100 kg 超差。
  assert.equal(derivedFlags(db, row).over_tolerance, true);
  const accountBefore = accountRow(db);
  const ledgerBefore = ledgerOf(db, order.id);
  assert.equal(row.frozen_fen, 8000000);

  // 异议 → 补证 → 裁决（默认 KEEP=按卸 19,900）：全程冻结不变、无额外资金流水。
  await ok(db, order.id, 'dispute', { body: disputeBody() });
  assert.equal(orderRow(db, order.id).frozen_fen, 8000000);
  await ok(db, order.id, 'dispute-evidence', {
    role: 'seller',
    body: { kind: 'TICKET', ref: 'upload/load-ticket-0001.jpg', note: '装货磅单供复核。' },
  });
  const resolved = await ok(db, order.id, 'resolve', {
    role: 'ops',
    body: {
      resolution: 'KEEP',
      fulfillmentVersion: 3,
      resolutionNote: '按合同卸货口径维持 19,900 kg。',
    },
  });
  assert.equal(resolved.payload.order.status, 'PENDING_BUYER_CONFIRM');
  assert.equal(resolved.payload.order.settlementKg, 19900);
  assert.equal(resolved.payload.dispute.resolvedSettlementKg, 19900);
  assert.equal(resolved.payload.flags.over_tolerance, true);
  // 结算金额对照：U3(19,900 × 4,000 元/吨) = 79,600 元 = 7,960,000 分。
  assert.equal(derivedFlags(db, orderRow(db, order.id)).settlementAmountFen, 7960000);
  assert.equal(moneyFen(400000, 19900), 7960000);
  assert.equal(expectedSettlementKg(db, orderRow(db, order.id)), 19900);
  // 全程资金不变：账户三值与流水（仅 FREEZE）不动。
  assert.deepEqual(accountRow(db), accountBefore);
  assert.deepEqual(ledgerOf(db, order.id), ledgerBefore);
  assert.equal(ledgerOf(db, order.id).length, 1);
  assert.equal(ledgerOf(db, order.id)[0].type, 'FREEZE');
  // 买家确认→最终结算按复核量解冻扣款：见文末「3.2 联测」真实 HTTP 用例。
});

test('HTTP：异议→补证→裁决全链路，重启读回；READ_ONLY 403、无 token 401、未知订单 404', async () => {
  const path = tempDbPath();
  let orderId;
  await withServer({ dbPath: path }, async (origin) => {
    await api(origin, 'POST', '/api/deposits', {
      token: 'classroom-ops',
      body: { buyerId: 'buyer-01', paymentRef: 'PAY-DSP-01', amountFen: 8000000 },
    });
    const quote = await api(origin, 'POST', '/api/quotes', {
      token: 'classroom-seller',
      body: {
        requestId: 'req-dsp-quote',
        sourceSiteId: 'source-01',
        exWorksFenPerTon: 380000,
        supplyKg: 40000,
        pickupModes: 'BOTH',
        expiresAt: '2099-12-31T00:00:00Z',
      },
    });
    const created = await api(origin, 'POST', '/api/orders', {
      token: 'classroom-buyer',
      body: orderBody(quote.body.id),
    });
    orderId = created.body.order.id;
    const base = '/api/orders/' + orderId;
    await api(origin, 'POST', base + '/accept', { token: 'classroom-seller' });
    await api(origin, 'POST', base + '/vehicle', { token: 'classroom-seller', body: vehicleBody });
    await api(origin, 'POST', base + '/dispatch', { token: 'classroom-seller' });
    await api(origin, 'POST', base + '/load', { token: 'classroom-seller', body: loadBody() });
    await api(origin, 'POST', base + '/unload', { token: 'classroom-buyer', body: unloadBody() });
    await api(origin, 'POST', base + '/fulfillment', {
      token: 'classroom-seller',
      body: { settlementKg: 20000 },
    });

    // 无 token 401。
    const anonymous = await api(origin, 'POST', base + '/dispute', { body: disputeBody() });
    assert.equal(anonymous.status, 401);
    // 异议 → DISPUTED。
    const disputed = await api(origin, 'POST', base + '/dispute', {
      token: 'classroom-buyer',
      body: disputeBody(),
    });
    assert.equal(disputed.status, 201);
    assert.equal(disputed.body.order.status, 'DISPUTED');
    // 卖家补证，买家可见。
    const evidence = await api(origin, 'POST', base + '/dispute-evidence', {
      token: 'classroom-seller',
      body: { kind: 'TICKET', ref: 'upload/load-ticket-0001.jpg', note: '装货磅单复核无误。' },
    });
    assert.equal(evidence.status, 200);
    assert.equal(evidence.body.order.status, 'DISPUTED');
    // 运营 ADJUST 19,950 → 待买家确认、ADJUDICATED。
    const resolved = await api(origin, 'POST', base + '/resolve', {
      token: 'classroom-ops',
      body: {
        resolution: 'ADJUST',
        fulfillmentVersion: 3,
        resolvedSettlementKg: 19950,
        reasonCategory: 'TICKET_ERROR',
        evidenceRef: 'upload/recheck.jpg',
        resolutionNote: '磅单差错，复核 19,950 kg。',
      },
    });
    assert.equal(resolved.status, 200);
    assert.equal(resolved.body.order.status, 'PENDING_BUYER_CONFIRM');
    assert.equal(resolved.body.order.settlementKg, 19950);
    // 裁决后再异议 409 DISPUTE_FINAL。
    const again = await api(origin, 'POST', base + '/dispute', {
      token: 'classroom-buyer',
      body: disputeBody(),
    });
    assert.equal(again.status, 409);
    assert.equal(again.body.error.code, 'DISPUTE_FINAL');
    // 未知订单 404。
    const missing = await api(origin, 'POST', '/api/orders/order-none/dispute', {
      token: 'classroom-buyer',
      body: disputeBody(),
    });
    assert.equal(missing.status, 404);
  });
  // 重启读回：争议、证据与裁决持久化，双方互见。
  await withServer({ dbPath: path }, async (origin) => {
    const view = await api(origin, 'GET', '/api/orders/' + orderId + '/dispute', {
      token: 'classroom-seller',
    });
    assert.equal(view.status, 200);
    assert.equal(view.body.dispute.status, 'RESOLVED');
    assert.equal(view.body.dispute.resolvedSettlementKg, 19950);
    assert.equal(view.body.dispute.resolutionNote, '磅单差错，复核 19,950 kg。');
    assert.equal(view.body.evidence.length, 2);
    assert.equal(view.body.evidence[0].partyRole, 'buyer');
    assert.equal(view.body.evidence[1].partyRole, 'seller');
    assert.equal(view.body.flags.over_tolerance, true);
    const orderView = await api(origin, 'GET', '/api/orders/' + orderId, {
      token: 'classroom-buyer',
    });
    assert.equal(orderView.body.order.settlementSource, 'ADJUDICATED');
    assert.equal(orderView.body.order.settlementKg, 19950);
    assert.equal(orderView.body.ledger.length, 1);
    assert.equal(orderView.body.ledger[0].type, 'FREEZE');
  });
  await withServer({ dbPath: path, readOnly: true }, async (origin) => {
    const blocked = await api(origin, 'POST', '/api/orders/' + orderId + '/dispute-evidence', {
      token: 'classroom-buyer',
      body: { kind: 'NOTE', note: 'x' },
    });
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.error.code, 'READ_ONLY');
  });
});

// ---------- 联测（add-settlement-module 已完成）：真实 HTTP 全链路交割 ----------

// HTTP 造数：入账→报价→下单→接单→报备→配送→装 20,000→卸 19,900→提交结算量。
async function httpPendingOrder(origin, { settlementKg = 20000, tag } = {}) {
  const deposited = await api(origin, 'POST', '/api/deposits', {
    token: 'classroom-ops',
    body: { buyerId: 'buyer-01', paymentRef: 'PAY-JOINT-' + tag, amountFen: 8000000 },
  });
  assert.equal(deposited.status, 201);
  const quote = await api(origin, 'POST', '/api/quotes', {
    token: 'classroom-seller',
    body: {
      requestId: 'req-joint-quote-' + tag,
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
    body: orderBody(quote.body.id, { requestId: 'req-joint-order-' + tag }),
  });
  assert.equal(created.status, 201);
  const orderId = created.body.order.id;
  const base = '/api/orders/' + orderId;
  for (const [path, token, body] of [
    ['/accept', 'classroom-seller', undefined],
    ['/vehicle', 'classroom-seller', vehicleBody],
    ['/dispatch', 'classroom-seller', undefined],
    ['/load', 'classroom-seller', loadBody()],
    ['/unload', 'classroom-buyer', unloadBody()],
    ['/fulfillment', 'classroom-seller', { settlementKg }],
  ]) {
    const step = await api(origin, 'POST', base + path, { token, body });
    assert.ok([200, 201].includes(step.status), path + ' 应 200/201');
  }
  return { orderId, order: created.body.order };
}

// 阶段断言：冻结不变、订单流水仅一条 FREEZE（异议→补证→裁决→买家确认全程）。
async function assertFrozenStage(origin, orderId) {
  const view = await api(origin, 'GET', '/api/orders/' + orderId, { token: 'classroom-buyer' });
  assert.equal(view.status, 200);
  assert.equal(view.body.order.frozenFen, 8000000);
  assert.equal(view.body.ledger.length, 1);
  assert.equal(view.body.ledger[0].type, 'FREEZE');
  return view.body;
}

test('2.2 联测：ADJUST 复核量 19,950 全链路交割——确认重算授权、U3 结算、标记保留、意见留痕不阻断', async () => {
  const path = tempDbPath();
  let orderId;
  await withServer({ dbPath: path }, async (origin) => {
    ({ orderId } = await httpPendingOrder(origin, { tag: 'adj' }));
    const base = '/api/orders/' + orderId;
    // 买家异议 → DISPUTED，冻结不变。
    const disputed = await api(origin, 'POST', base + '/dispute', {
      token: 'classroom-buyer',
      body: disputeBody(),
    });
    assert.equal(disputed.status, 201);
    assert.equal(disputed.body.order.status, 'DISPUTED');
    await assertFrozenStage(origin, orderId);
    // 运营 ADJUST 19,950（区间 [19900,20000]、类别+凭证+版本引用）→ 待买家确认。
    const resolved = await api(origin, 'POST', base + '/resolve', {
      token: 'classroom-ops',
      body: {
        resolution: 'ADJUST',
        fulfillmentVersion: 3,
        resolvedSettlementKg: 19950,
        reasonCategory: 'TICKET_ERROR',
        evidenceRef: 'upload/recheck-ticket.jpg',
        resolutionNote: '装货磅单计量差错，复核 19,950 kg。',
      },
    });
    assert.equal(resolved.status, 200);
    assert.equal(resolved.body.order.status, 'PENDING_BUYER_CONFIRM');
    assert.equal(resolved.body.order.settlementSource, 'ADJUDICATED');
    assert.equal(resolved.body.order.settlementKg, 19950);
    await assertFrozenStage(origin, orderId);
    // 二次不服：意见留痕后流程继续（不阻断买家确认）。
    const opinion = await api(origin, 'POST', base + '/dispute-evidence', {
      token: 'classroom-buyer',
      body: { kind: 'OPINION', note: '对复核量保留意见，申请留痕。' },
    });
    assert.equal(opinion.status, 200);
    assert.equal(opinion.body.order.status, 'PENDING_BUYER_CONFIRM');
    // 买家确认收货：预计扣款按复核量重算（U3(19,950×4,000 元/吨)=79,800 元）并重新授权。
    const receipt = await api(origin, 'POST', base + '/confirm-receipt', {
      token: 'classroom-buyer',
    });
    assert.equal(receipt.status, 200);
    assert.equal(receipt.body.order.status, 'PENDING_SELLER_CONFIRM');
    assert.equal(receipt.body.confirmation.settlementKg, 19950);
    assert.equal(receipt.body.confirmation.settlementAmountFen, moneyFen(400000, 19950));
    assert.equal(receipt.body.confirmation.expectedDeductFen, 7980000);
    assert.equal(receipt.body.confirmation.topUpFen, 0);
    assert.equal(receipt.body.order.topUpAuthorizedFen, 0);
    assert.equal(receipt.body.confirmation.secondConfirmationRequired, true);
    await assertFrozenStage(origin, orderId);
    // 卖家最终确认：结算金额 = U3(复核量×到站价)、一单一次 DEDUCT。
    const settled = await api(origin, 'POST', base + '/confirm-settlement', {
      token: 'classroom-seller',
    });
    assert.equal(settled.status, 200);
    assert.equal(settled.body.order.status, 'COMPLETED');
    assert.equal(settled.body.settlement.settlementKg, 19950);
    assert.equal(settled.body.settlement.settledFen, 7980000);
    assert.equal(settled.body.settlement.waivedFen, 0);
    assert.equal(settled.body.settlement.deduct.amountFen, 7980000);
    assert.equal(settled.body.settlement.deduct.releasedFen, 8000000);
    assert.equal(settled.body.settlement.deduct.settlementKg, 19950);
    assert.equal(settled.body.settlement.deduct.balanceAfterFen, 20000);
    // over_tolerance 原始标记完成后仍展示；意见留痕可回查。
    assert.equal(settled.body.flags.over_tolerance, true);
    const disputeView = await api(origin, 'GET', base + '/dispute', { token: 'classroom-seller' });
    assert.equal(disputeView.body.dispute.status, 'RESOLVED');
    assert.equal(disputeView.body.evidence.at(-1).note, '对复核量保留意见，申请留痕。');
    // 重复最终确认幂等重放：只扣一次款。
    const replay = await api(origin, 'POST', base + '/confirm-settlement', {
      token: 'classroom-seller',
    });
    assert.equal(replay.status, 200);
    assert.equal(replay.body.settlement.settledFen, 7980000);
    const view = await api(origin, 'GET', base, { token: 'classroom-buyer' });
    assert.deepEqual(
      view.body.ledger.map((e) => e.type),
      ['FREEZE', 'DEDUCT'],
    );
    assert.equal(view.body.flags.over_tolerance, true);
  });
  // 服务关闭后读库核对账务：total = 8,000,000 − 7,980,000 = 20,000 分，冻结清零。
  const db = openClassroomDatabase(path);
  try {
    const account = db.prepare("SELECT * FROM accounts WHERE id = 'account-01'").get();
    assert.equal(account.total_fen, 20000);
    assert.equal(account.reserved_fen, 0);
    const deducts = db
      .prepare("SELECT * FROM ledger_entries WHERE order_id = ? AND type = 'DEDUCT'")
      .all(orderId);
    assert.equal(deducts.length, 1);
  } finally {
    db.close();
  }
});

test('3.2 联测：课堂对照按卸全流程——默认 19,900 裁决交割，DEDUCT 7,960,000 分、余 400 元、冻结清零', async () => {
  const path = tempDbPath();
  // 先将 contract-01 切为按卸，再下新单（订单口径以下单快照为准，R3.6）。
  const setup = openClassroomDatabase(path);
  setup
    .prepare("UPDATE contracts SET settlement_basis = 'UNLOADED_WEIGHT' WHERE id = 'contract-01'")
    .run();
  setup.close();
  let orderId;
  let created;
  await withServer({ dbPath: path }, async (origin) => {
    ({ orderId, order: created } = await httpPendingOrder(origin, {
      settlementKg: 19900,
      tag: 'unload',
    }));
    assert.equal(created.settlementBasis, 'UNLOADED_WEIGHT');
    const base = '/api/orders/' + orderId;
    // 装 20,000/收 19,900：按卸基准阈值 59.7 kg，差 100 kg 超差标记。
    const pending = await assertFrozenStage(origin, orderId);
    assert.equal(pending.flags.over_tolerance, true);
    // 异议 → DISPUTED（冻结不变）。
    const disputed = await api(origin, 'POST', base + '/dispute', {
      token: 'classroom-buyer',
      body: disputeBody(),
    });
    assert.equal(disputed.status, 201);
    assert.equal(disputed.body.order.status, 'DISPUTED');
    await assertFrozenStage(origin, orderId);
    // 卖家补证（状态不变、双方互见）。
    const evidence = await api(origin, 'POST', base + '/dispute-evidence', {
      token: 'classroom-seller',
      body: { kind: 'TICKET', ref: 'upload/load-ticket-0001.jpg', note: '装货磅单供复核。' },
    });
    assert.equal(evidence.status, 200);
    assert.equal(evidence.body.order.status, 'DISPUTED');
    await assertFrozenStage(origin, orderId);
    // 运营默认 KEEP：复核量 = 合同口径量 19,900（不传 resolvedSettlementKg）。
    const resolved = await api(origin, 'POST', base + '/resolve', {
      token: 'classroom-ops',
      body: {
        resolution: 'KEEP',
        fulfillmentVersion: 3,
        resolutionNote: '按合同卸货口径维持 19,900 kg。',
      },
    });
    assert.equal(resolved.status, 200);
    assert.equal(resolved.body.order.status, 'PENDING_BUYER_CONFIRM');
    assert.equal(resolved.body.order.settlementSource, 'ADJUDICATED');
    assert.equal(resolved.body.order.settlementKg, 19900);
    assert.equal(resolved.body.dispute.resolvedSettlementKg, 19900);
    await assertFrozenStage(origin, orderId);
    // 买家确认收货：预计扣款 U3(19,900×4,000 元/吨) = 79,600 元，冻结仍不变。
    const receipt = await api(origin, 'POST', base + '/confirm-receipt', {
      token: 'classroom-buyer',
    });
    assert.equal(receipt.status, 200);
    assert.equal(receipt.body.order.status, 'PENDING_SELLER_CONFIRM');
    assert.equal(receipt.body.confirmation.settlementAmountFen, 7960000);
    assert.equal(receipt.body.confirmation.expectedDeductFen, 7960000);
    assert.equal(receipt.body.confirmation.topUpFen, 0);
    // 两种口径金额对照：按装 80,000 元 vs 按卸 79,600 元，差 400 元。
    assert.equal(receipt.body.confirmation.loadedAmountFen, 8000000);
    assert.equal(receipt.body.confirmation.unloadedAmountFen, 7960000);
    await assertFrozenStage(origin, orderId);
    // 卖家最终确认：释放 80,000 元冻结、扣 79,600 元、差额 400 元回可用。
    const settled = await api(origin, 'POST', base + '/confirm-settlement', {
      token: 'classroom-seller',
    });
    assert.equal(settled.status, 200);
    assert.equal(settled.body.order.status, 'COMPLETED');
    assert.equal(settled.body.settlement.settlementKg, 19900);
    assert.equal(settled.body.settlement.settlementAmountFen, 7960000);
    assert.equal(settled.body.settlement.settledFen, 7960000);
    assert.equal(settled.body.settlement.waivedFen, 0);
    assert.equal(settled.body.settlement.deduct.amountFen, 7960000);
    assert.equal(settled.body.settlement.deduct.releasedFen, 8000000);
    assert.equal(settled.body.settlement.deduct.balanceAfterFen, 40000);
    // over_tolerance 原始标记完成后仍展示（裁决不消除）。
    assert.equal(settled.body.flags.over_tolerance, true);
    // 全程仅一 FREEZE + 最终一 DEDUCT，无额外资金流水。
    const view = await api(origin, 'GET', base, { token: 'classroom-buyer' });
    assert.deepEqual(
      view.body.ledger.map((e) => e.type),
      ['FREEZE', 'DEDUCT'],
    );
    assert.equal(view.body.flags.over_tolerance, true);
  });
  // 服务关闭后读库核对账务：total = 40,000 分（400 元）、reserved = 0。
  const db = openClassroomDatabase(path);
  try {
    const account = db.prepare("SELECT * FROM accounts WHERE id = 'account-01'").get();
    assert.equal(account.total_fen, 40000);
    assert.equal(account.reserved_fen, 0);
    const ledger = db
      .prepare('SELECT * FROM ledger_entries WHERE order_id = ? ORDER BY rowid')
      .all(orderId);
    assert.deepEqual(
      ledger.map((e) => e.type),
      ['FREEZE', 'DEDUCT'],
    );
    assert.equal(ledger[1].amount_fen, 7960000);
    assert.equal(ledger[1].released_fen, 8000000);
    assert.equal(ledger[1].settlement_kg, 19900);
  } finally {
    db.close();
  }
});
