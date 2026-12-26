import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { classroomSchemaVersion } from '../server/database.js';
import { createClassroomServer } from '../server/index.js';
import {
  JPEG,
  PNG,
  acceptAndStart,
  createClock,
  createHarness,
  createTrip,
  deposit,
  isoAfter,
  placeOrder,
  publishQuote,
  uploadImage,
} from './trading-helpers.js';

const HOUR = 60 * 60 * 1000;

test('买家查价按货源、线路、有效期与权限动态过滤', async (t) => {
  const clock = createClock();
  const h = await createHarness(t, {
    clock,
    before(db) {
      db.exec(`
        INSERT INTO sellers (id, name) VALUES ('seller-b', '其他卖家');
        INSERT INTO identities (id, role, subject_id, display_name, token)
          VALUES ('user-seller-b', 'seller', 'seller-b', '销售员 B', 'classroom-seller-b');
        INSERT INTO buyers (id, name, status) VALUES ('buyer-b', '其他买家', 'APPROVED');
        INSERT INTO identities (id, role, subject_id, display_name, token)
          VALUES ('user-buyer-b', 'buyer', 'buyer-b', '采购员 B', 'classroom-buyer-b');
        INSERT INTO source_sites (id, seller_id, name, address, status)
          VALUES ('source-b', 'seller-b', '其他卖家货源', '其他地址', 'ENABLED');
        INSERT INTO delivery_addresses (id, buyer_id, name, address, status)
          VALUES ('address-99', 'buyer-b', '其他企业收货地', '虚构地址', 'APPROVED'),
                 ('address-pending', 'buyer-01', '待审批收货地', '虚构地址', 'PENDING');
      `);
    },
  });
  const api = (role, path, options) => h.request(role, path, options);

  // 启源 02 无到 address-01 的线路，但有到 address-02 的线路。
  const quote02 = await publishQuote(h, { sourceSiteId: 'source-02', price: '3600', tons: '20' });
  let address02 = await api(
    'buyer',
    '/api/quotes?pickupType=DELIVERY&deliveryAddressId=address-02',
    { status: 200 },
  );
  assert.equal(address02.quotes.length, 1);
  assert.equal(address02.quotes[0].exFactoryFenPerTon, 360_000);
  assert.equal(address02.quotes[0].freightFenPerTon, 12_000);
  assert.equal(address02.quotes[0].arrivalFenPerTon, 372_000);
  assert.equal(address02.quotes[0].unitPriceFenPerTon, 372_000);
  const address01 = await api(
    'buyer',
    '/api/quotes?pickupType=DELIVERY&deliveryAddressId=address-01',
    { status: 200 },
  );
  assert.deepEqual(address01.quotes, []);
  const noRoute = await api('buyer', '/api/orders', {
    method: 'POST',
    body: {
      requestKey: 'REQ-NOROUTE',
      quoteId: quote02.id,
      pickupType: 'DELIVERY',
      deliveryAddressId: 'address-01',
      purchaseTons: '5',
      requiredTime: isoAfter(clock, HOUR),
      confirmedAmountYuan: '18000',
    },
    status: 409,
  });
  assert.equal(noRoute.error.code, 'STATE_CONFLICT');
  assert.match(noRoute.error.message, /线路/);

  // 卖家停用货源地：不再可查、不可下单；恢复后可查。
  const source02 = {
    name: '澄港课堂 LNG 配送库',
    address: '张家港市 · 澄港示范物流区 2 号',
    province: '江苏省',
    city: '苏州市',
    district: '张家港市',
    kind: 'DISTRIBUTION_DEPOT',
    status: 'DISABLED',
  };
  await api('seller', '/api/source-sites/source-02', {
    method: 'PUT',
    body: source02,
    status: 200,
  });
  address02 = await api('buyer', '/api/quotes?pickupType=DELIVERY&deliveryAddressId=address-02', {
    status: 200,
  });
  assert.deepEqual(address02.quotes, []);
  const disabledSource = await api('buyer', '/api/orders', {
    method: 'POST',
    body: {
      requestKey: 'REQ-SRCOFF',
      quoteId: quote02.id,
      pickupType: 'DELIVERY',
      deliveryAddressId: 'address-02',
      purchaseTons: '5',
      requiredTime: isoAfter(clock, HOUR),
      confirmedAmountYuan: '18600',
    },
    status: 409,
  });
  assert.equal(disabledSource.error.code, 'STATE_CONFLICT');
  assert.match(disabledSource.error.message, /货源地已停用/);
  await api('seller', '/api/source-sites/source-02', {
    method: 'PUT',
    body: { ...source02, status: 'ENABLED' },
    status: 200,
  });
  address02 = await api('buyer', '/api/quotes?pickupType=DELIVERY&deliveryAddressId=address-02', {
    status: 200,
  });
  assert.equal(address02.quotes.length, 1);

  // 配置线路停用：不再可查、不可下单；恢复后可查。
  const route02 = {
    sourceSiteId: 'source-02',
    deliveryAddressId: 'address-02',
    freightFenPerTon: 12000,
    status: 'DISABLED',
  };
  await api('setup', '/api/routes/route-02', {
    method: 'PUT',
    body: route02,
    setup: true,
    status: 200,
  });
  address02 = await api('buyer', '/api/quotes?pickupType=DELIVERY&deliveryAddressId=address-02', {
    status: 200,
  });
  assert.deepEqual(address02.quotes, []);
  const routeOff = await api('buyer', '/api/orders', {
    method: 'POST',
    body: {
      requestKey: 'REQ-RTEOFF',
      quoteId: quote02.id,
      pickupType: 'DELIVERY',
      deliveryAddressId: 'address-02',
      purchaseTons: '5',
      requiredTime: isoAfter(clock, HOUR),
      confirmedAmountYuan: '18600',
    },
    status: 409,
  });
  assert.equal(routeOff.error.code, 'STATE_CONFLICT');
  assert.match(routeOff.error.message, /线路/);
  await api('setup', '/api/routes/route-02', {
    method: 'PUT',
    body: { ...route02, status: 'ENABLED' },
    setup: true,
    status: 200,
  });
  address02 = await api('buyer', '/api/quotes?pickupType=DELIVERY&deliveryAddressId=address-02', {
    status: 200,
  });
  assert.equal(address02.quotes.length, 1);

  // 报价发布校验与归属。
  const validUntil = isoAfter(clock, 24 * HOUR);
  for (const [body, status] of [
    [
      { sourceSiteId: 'source-08', exFactoryYuanPerTon: '3800', validUntil, availableTons: '10' },
      400,
    ],
    [
      { sourceSiteId: 'source-99', exFactoryYuanPerTon: '3800', validUntil, availableTons: '10' },
      404,
    ],
    [
      { sourceSiteId: 'source-b', exFactoryYuanPerTon: '3800', validUntil, availableTons: '10' },
      404,
    ],
    [{ sourceSiteId: 'source-01', exFactoryYuanPerTon: '0', validUntil, availableTons: '10' }, 400],
    [
      { sourceSiteId: 'source-01', exFactoryYuanPerTon: '-1', validUntil, availableTons: '10' },
      400,
    ],
    [
      {
        sourceSiteId: 'source-01',
        exFactoryYuanPerTon: '3800.001',
        validUntil,
        availableTons: '10',
      },
      400,
    ],
    [
      { sourceSiteId: 'source-01', exFactoryYuanPerTon: 3800, validUntil, availableTons: '10' },
      400,
    ],
    [
      { sourceSiteId: 'source-01', exFactoryYuanPerTon: 'abc', validUntil, availableTons: '10' },
      400,
    ],
    [
      { sourceSiteId: 'source-01', exFactoryYuanPerTon: '3800', validUntil, availableTons: '0' },
      400,
    ],
    [
      {
        sourceSiteId: 'source-01',
        exFactoryYuanPerTon: '3800',
        validUntil,
        availableTons: '10.0001',
      },
      400,
    ],
    [
      { sourceSiteId: 'source-01', exFactoryYuanPerTon: '3800', validUntil, availableTons: 10 },
      400,
    ],
    [
      {
        sourceSiteId: 'source-01',
        exFactoryYuanPerTon: '3800',
        validUntil: isoAfter(clock, -1000),
        availableTons: '10',
      },
      400,
    ],
    [
      {
        sourceSiteId: 'source-01',
        exFactoryYuanPerTon: '3800',
        validUntil,
        availableTons: '10',
        extra: true,
      },
      400,
    ],
  ]) {
    const result = await api('seller', '/api/quotes', { method: 'POST', body, status });
    assert.ok(['INVALID_INPUT', 'NOT_FOUND'].includes(result.error.code));
  }
  assert.equal((await api('seller', '/api/quotes', { status: 200 })).quotes.length, 1);
  await api('seller-b', '/api/quotes/' + quote02.id, {
    method: 'PATCH',
    body: { exFactoryYuanPerTon: '3600' },
    status: 404,
  });
  assert.deepEqual((await api('seller-b', '/api/quotes', { status: 200 })).quotes, []);

  // 地址归属与审核状态、角色边界。
  for (const addressId of ['address-99', 'address-pending']) {
    await api('buyer', '/api/quotes?pickupType=DELIVERY&deliveryAddressId=' + addressId, {
      status: 400,
    });
  }
  await api('buyer', '/api/quotes', { status: 400 });
  await api('seller', '/api/quotes?pickupType=DELIVERY&deliveryAddressId=address-02', {
    status: 403,
  });
  await api('ops', '/api/quotes', { status: 403 });
  await api('ops', '/api/quotes?pickupType=SELF_PICKUP', { status: 403 });
  await api('buyer', '/api/quotes?pickupType=OTHER', { status: 400 });

  // 报价过期：列表显示已过期、查价不返回、不能下单、不能修改。
  const shortQuote = await publishQuote(h, {
    sourceSiteId: 'source-03',
    price: '3800',
    tons: '10',
    validUntil: isoAfter(clock, 60_000),
  });
  let both = await api('buyer', '/api/quotes?pickupType=DELIVERY&deliveryAddressId=address-02', {
    status: 200,
  });
  assert.equal(both.quotes.length, 2);
  const patchedShort = await api('seller', '/api/quotes/' + shortQuote.id, {
    method: 'PATCH',
    body: { exFactoryYuanPerTon: '3810' },
    status: 200,
  });
  assert.equal(patchedShort.revisions.length, 1);
  clock.advance(60_001);
  both = await api('buyer', '/api/quotes?pickupType=DELIVERY&deliveryAddressId=address-02', {
    status: 200,
  });
  assert.deepEqual(
    both.quotes.map((item) => item.id),
    [quote02.id],
  );
  const sellerList = await api('seller', '/api/quotes', { status: 200 });
  assert.equal(sellerList.quotes.find((item) => item.id === shortQuote.id).status, 'EXPIRED');
  assert.equal(sellerList.quotes.find((item) => item.id === quote02.id).status, 'ACTIVE');
  const patchExpired = await api('seller', '/api/quotes/' + shortQuote.id, {
    method: 'PATCH',
    body: { exFactoryYuanPerTon: '3900' },
    status: 409,
  });
  assert.equal(patchExpired.error.code, 'STATE_CONFLICT');
  assert.match(patchExpired.error.message, /过期/);
  const orderExpired = await api('buyer', '/api/orders', {
    method: 'POST',
    body: {
      requestKey: 'REQ-EXPIRED',
      quoteId: shortQuote.id,
      pickupType: 'DELIVERY',
      deliveryAddressId: 'address-02',
      purchaseTons: '5',
      requiredTime: isoAfter(clock, HOUR),
      confirmedAmountYuan: '19800',
    },
    status: 409,
  });
  assert.equal(orderExpired.error.code, 'STATE_CONFLICT');
  assert.match(orderExpired.error.message, /过期/);
});

test('合同未约定计量方式、合同失效与买家未审核时不可查价与下单', async (t) => {
  const runCase = async ({ before, expectSearchEmpty, expectOrder }) => {
    const clock = createClock();
    const h = await createHarness(t, { clock, before });
    await publishQuote(h, { sourceSiteId: 'source-01', price: '3800', tons: '50' });
    if (expectSearchEmpty) {
      const delivery = await h.request(
        'buyer',
        '/api/quotes?pickupType=DELIVERY&deliveryAddressId=address-01',
        { status: 200 },
      );
      assert.deepEqual(delivery.quotes, []);
      const self = await h.request('buyer', '/api/quotes?pickupType=SELF_PICKUP', { status: 200 });
      assert.deepEqual(self.quotes, []);
    }
    const rejected = await h.request('buyer', '/api/orders', {
      method: 'POST',
      body: {
        requestKey: 'REQ-CASE',
        quoteId: 1,
        pickupType: 'DELIVERY',
        deliveryAddressId: 'address-01',
        purchaseTons: '20',
        requiredTime: isoAfter(clock, HOUR),
        confirmedAmountYuan: '80000',
      },
      status: expectOrder.status,
    });
    assert.equal(rejected.error.code, expectOrder.code);
    assert.match(rejected.error.message, expectOrder.message);
    assert.equal((await h.request('buyer', '/api/orders', { status: 200 })).orders.length, 0);
  };

  await runCase({
    before: (db) =>
      db.exec("UPDATE contracts SET settlement_basis = NULL WHERE id = 'contract-01'"),
    expectSearchEmpty: true,
    expectOrder: { status: 409, code: 'STATE_CONFLICT', message: /计量方式/ },
  });
  await runCase({
    before: (db) =>
      db.exec("UPDATE contracts SET expires_at = '2020-01-01' WHERE id = 'contract-01'"),
    expectSearchEmpty: true,
    expectOrder: { status: 409, code: 'STATE_CONFLICT', message: /合同/ },
  });
  await runCase({
    before: (db) => db.exec("UPDATE contracts SET status = 'DISABLED' WHERE id = 'contract-01'"),
    expectSearchEmpty: true,
    expectOrder: { status: 409, code: 'STATE_CONFLICT', message: /合同/ },
  });
  await runCase({
    before: (db) => db.exec("UPDATE buyers SET status = 'SUSPENDED' WHERE id = 'buyer-01'"),
    expectSearchEmpty: true,
    expectOrder: { status: 403, code: 'FORBIDDEN', message: /审核/ },
  });
});

test('金额精度、严格十进制字符串、北京时间解析与可计算范围', async (t) => {
  const clock = createClock('2026-12-26T04:00:00.000Z');
  const h = await createHarness(t, {
    clock,
    before(db) {
      db.exec(`
        INSERT INTO buyers (id, name, status) VALUES
          ('buyer-02', '冻结账户企业', 'APPROVED'),
          ('buyer-03', '无账户企业', 'APPROVED');
        INSERT INTO accounts (id, buyer_id, status, total_fen, reserved_fen)
          VALUES ('account-02', 'buyer-02', 'FROZEN', 0, 0);
      `);
    },
  });
  const api = (role, path, options) => h.request(role, path, options);

  // 到账登记校验。
  await api('buyer', '/api/deposits', { method: 'POST', body: {}, status: 403 });
  await api('seller', '/api/deposits', { method: 'POST', body: {}, status: 403 });
  for (const body of [
    {},
    { buyerId: 'buyer-99', paymentNo: 'PAY-X', amountYuan: '1' },
    { buyerId: 'buyer-02', paymentNo: 'PAY-X', amountYuan: '1' },
    { buyerId: 'buyer-03', paymentNo: 'PAY-X', amountYuan: '1' },
    { buyerId: 'buyer-01', paymentNo: '', amountYuan: '1' },
    { buyerId: 'buyer-01', paymentNo: 'x'.repeat(65), amountYuan: '1' },
    { buyerId: 'buyer-01', paymentNo: 'PAY\u0001X', amountYuan: '1' },
    { buyerId: 'buyer-01', paymentNo: 'PAY-X', amountYuan: '0' },
    { buyerId: 'buyer-01', paymentNo: 'PAY-X', amountYuan: '-1' },
    { buyerId: 'buyer-01', paymentNo: 'PAY-X', amountYuan: '1.001' },
    { buyerId: 'buyer-01', paymentNo: 'PAY-X', amountYuan: 'abc' },
    { buyerId: 'buyer-01', paymentNo: 'PAY-X', amountYuan: 1 },
    { buyerId: 'buyer-01', paymentNo: 'PAY-X', amountYuan: '1', extra: true },
  ]) {
    const result = await api('ops', '/api/deposits', { method: 'POST', body, status: 400 });
    assert.equal(result.error.code, 'INVALID_INPUT');
  }
  const p1 = await api('ops', '/api/deposits', {
    method: 'POST',
    body: { buyerId: 'buyer-01', paymentNo: 'PAY-P1', amountYuan: '100.5' },
    status: 201,
  });
  assert.equal(p1.record.amountFen, 10_050);
  const p2 = await api('ops', '/api/deposits', {
    method: 'POST',
    body: { buyerId: 'buyer-01', paymentNo: 'PAY-P2', amountYuan: '0.01' },
    status: 201,
  });
  assert.equal(p2.record.amountFen, 1);
  assert.equal(p2.account.totalFen, 10_051);

  // 0.5 吨 × 0.01 元/吨 = 0.005 元 → 四舍五入到 1 分；自提免运费。
  const tiny = await publishQuote(h, { price: '0.01', tons: '0.5' });
  assert.equal(tiny.exFactoryFenPerTon, 1);
  assert.equal(tiny.availableKg, 500);
  const tinyOrderResult = await placeOrder(
    h,
    {
      requestKey: 'REQ-TINY',
      quoteId: tiny.id,
      pickupType: 'SELF_PICKUP',
      purchaseTons: '0.5',
      requiredTime: isoAfter(clock, HOUR),
      confirmedAmountYuan: '0.01',
    },
    201,
  );
  assert.equal(tinyOrderResult.order.estimatedFen, 1);
  assert.equal(tinyOrderResult.account.reservedFen, 1);
  assert.equal(tinyOrderResult.account.availableFen, 10_050);
  const tinyOrderNo = tinyOrderResult.order.orderNo;
  await acceptAndStart(h, tinyOrderNo);
  const tinyTrip = await createTrip(h, 'buyer', tinyOrderNo);
  await api('seller', `/api/orders/${tinyOrderNo}/trips/${tinyTrip.id}/verify`, {
    method: 'POST',
    body: { approved: true },
    status: 200,
  });
  await api('seller', `/api/orders/${tinyOrderNo}/trips/${tinyTrip.id}/load`, {
    method: 'PUT',
    body: { weightTons: '0.5', tickets: [{ ticketNo: 'BZ-TINY', description: '微量装货' }] },
    status: 200,
  });
  const tinySeal = await uploadImage(h, tinyOrderNo, tinyTrip.id, 'SEAL', JPEG);
  await api('seller', `/api/orders/${tinyOrderNo}/trips/${tinyTrip.id}/seal`, {
    method: 'PUT',
    body: { sealNo: 'SF-TINY', photoAttachmentId: tinySeal.data.id },
    status: 200,
  });
  const tinySubmit = await api('seller', `/api/orders/${tinyOrderNo}/submit`, {
    method: 'POST',
    body: {},
    status: 200,
  });
  assert.equal(tinySubmit.order.latestVersionDetail.settlementKg, 500);
  assert.equal(tinySubmit.order.latestVersionDetail.settlementFen, 1);
  await api('buyer', `/api/orders/${tinyOrderNo}/buyer-confirm`, {
    method: 'POST',
    body: { version: 1, acknowledged: false },
    status: 200,
  });
  const tinyDone = await api('seller', `/api/orders/${tinyOrderNo}/final-confirm`, {
    method: 'POST',
    body: {},
    status: 200,
  });
  assert.equal(tinyDone.order.status, 'COMPLETED');
  const afterTiny = await api('buyer', `/api/orders/${tinyOrderNo}`, { status: 200 });
  assert.equal(afterTiny.account.totalFen, 10_050);
  assert.equal(afterTiny.account.reservedFen, 0);
  assert.equal(afterTiny.account.availableFen, 10_050);

  // 北京时间（无时区 YYYY-MM-DDTHH:mm 按 +08:00 解析）。
  await deposit(h, { paymentNo: 'PAY-P3', amountYuan: '20000' });
  const quoteBig = await publishQuote(h, {
    price: '3800',
    tons: '50',
    validUntil: '2026-12-27T12:00',
  });
  assert.equal(quoteBig.validUntil, '2026-12-27T04:00:00.000Z');
  const localOrder = await placeOrder(
    h,
    {
      requestKey: 'REQ-LOCAL',
      quoteId: quoteBig.id,
      pickupType: 'SELF_PICKUP',
      purchaseTons: '2',
      requiredTime: '2026-12-26T13:00',
      confirmedAmountYuan: '7600',
    },
    201,
  );
  assert.equal(localOrder.order.requiredTime, '2026-12-26T05:00:00.000Z');
  const offsetOrder = await placeOrder(
    h,
    {
      requestKey: 'REQ-OFFSET',
      quoteId: quoteBig.id,
      pickupType: 'SELF_PICKUP',
      purchaseTons: '1',
      requiredTime: '2026-12-26T14:00:00+08:00',
      confirmedAmountYuan: '3800',
    },
    201,
  );
  assert.equal(offsetOrder.order.requiredTime, '2026-12-26T06:00:00.000Z');

  for (const [requiredTime, pattern] of [
    ['2026-12-26T12:00', /晚于当前/],
    ['2026-12-26T11:59', /晚于当前/],
    ['2026-12-27T12:01', /有效期/],
    ['2026-02-30T10:00', /日期时间|格式/],
    ['2026-12-26T25:00', /格式/],
    ['2026-12-26', /格式/],
  ]) {
    const result = await api('buyer', '/api/orders', {
      method: 'POST',
      body: {
        requestKey: 'REQ-TIME-' + requiredTime,
        quoteId: quoteBig.id,
        pickupType: 'SELF_PICKUP',
        purchaseTons: '1',
        requiredTime,
        confirmedAmountYuan: '3800',
      },
      status: 400,
    });
    assert.equal(result.error.code, 'INVALID_INPUT');
    assert.match(result.error.message, pattern);
  }

  // 金额超出安全整数范围时拒绝而不是返回浮点近似值。
  const hugeQuote = await publishQuote(h, {
    sourceSiteId: 'source-02',
    price: '99999999999',
    tons: '50',
  });
  assert.equal(hugeQuote.exFactoryFenPerTon, 9_999_999_999_900);
  const overflow = await api('buyer', '/api/orders', {
    method: 'POST',
    body: {
      requestKey: 'REQ-OVERFLOW',
      quoteId: hugeQuote.id,
      pickupType: 'SELF_PICKUP',
      purchaseTons: '20',
      requiredTime: isoAfter(clock, HOUR),
      confirmedAmountYuan: '99999999999',
    },
    status: 400,
  });
  assert.equal(overflow.error.code, 'INVALID_INPUT');
  assert.match(overflow.error.message, /超出可计算范围/);
});

function snapshotTradingTables(dbPath) {
  const db = new DatabaseSync(dbPath);
  try {
    const tables = [
      'accounts',
      'orders',
      'ledger_entries',
      'quotes',
      'trips',
      'tickets',
      'ticket_photos',
      'transit_events',
      'attachments',
      'deposits',
      'delivery_versions',
      'order_events',
      'trip_report_history',
    ];
    const snapshot = {};
    for (const table of tables) {
      snapshot[table] = db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();
    }
    snapshot.user_version = db.prepare('PRAGMA user_version').get();
    return JSON.parse(JSON.stringify(snapshot));
  } finally {
    db.close();
  }
}

test('只读实例拒绝全部交易写入与上传，查询不落库；恢复可写后惰性关闭超时订单', async (t) => {
  const clock = createClock();
  const h = await createHarness(t, { clock, acceptTimeoutMinutes: 1 });
  const api = (role, path, options) => h.request(role, path, options);

  await deposit(h, { paymentNo: 'PAY-RO', amountYuan: '172000' });
  const quote = await publishQuote(h, { price: '3800', tons: '50' });
  const pendingOrder = (
    await placeOrder(h, {
      requestKey: 'REQ-RO-PENDING',
      quoteId: quote.id,
      pickupType: 'DELIVERY',
      deliveryAddressId: 'address-01',
      purchaseTons: '10',
      requiredTime: isoAfter(clock, HOUR),
      confirmedAmountYuan: '40000',
    })
  ).order;
  const activeOrder = (
    await placeOrder(h, {
      requestKey: 'REQ-RO-ACTIVE',
      quoteId: quote.id,
      pickupType: 'DELIVERY',
      deliveryAddressId: 'address-01',
      purchaseTons: '20',
      requiredTime: isoAfter(clock, HOUR),
      confirmedAmountYuan: '80000',
    })
  ).order;
  const activeNo = activeOrder.orderNo;
  await acceptAndStart(h, activeNo);
  const trip = await createTrip(h, 'seller', activeNo);
  await api('seller', `/api/orders/${activeNo}/trips/${trip.id}/load`, {
    method: 'PUT',
    body: { weightTons: '20', tickets: [{ ticketNo: 'BZ-RO', description: '只读前装货' }] },
    status: 200,
  });
  const sealPhoto = await uploadImage(h, activeNo, trip.id, 'SEAL', JPEG);
  assert.equal(sealPhoto.status, 201);
  await api('seller', `/api/orders/${activeNo}/trips/${trip.id}/seal`, {
    method: 'PUT',
    body: { sealNo: 'SF-RO', photoAttachmentId: sealPhoto.data.id },
    status: 200,
  });

  await h.stop();
  const beforeDb = snapshotTradingTables(h.dbPath);
  const beforeFiles = (await readdir(h.uploadDir)).sort();
  clock.advance(61_000);
  await h.start({ readOnly: true });

  // 所有交易写请求（含上传）都被拒绝。
  const writes = [
    [
      'seller',
      'POST',
      '/api/quotes',
      {
        sourceSiteId: 'source-01',
        exFactoryYuanPerTon: '3800',
        validUntil: isoAfter(clock, HOUR),
        availableTons: '10',
      },
    ],
    ['seller', 'PATCH', '/api/quotes/' + quote.id, { exFactoryYuanPerTon: '3700' }],
    [
      'ops',
      'POST',
      '/api/deposits',
      { buyerId: 'buyer-01', paymentNo: 'PAY-NEW', amountYuan: '1' },
    ],
    ['ops', 'POST', '/api/deposits/1/reverse', { reason: '只读尝试' }],
    [
      'buyer',
      'POST',
      '/api/orders',
      {
        requestKey: 'REQ-RO-NEW',
        quoteId: quote.id,
        pickupType: 'DELIVERY',
        deliveryAddressId: 'address-01',
        purchaseTons: '1',
        requiredTime: isoAfter(clock, HOUR),
        confirmedAmountYuan: '4000',
      },
    ],
    ['seller', 'POST', `/api/orders/${activeNo}/accept`, {}],
    ['seller', 'POST', `/api/orders/${activeNo}/start`, {}],
    [
      'seller',
      'POST',
      `/api/orders/${activeNo}/trips`,
      { plateNo: '苏E00000', driverName: '只读', driverPhone: '13800000000' },
    ],
    ['seller', 'PATCH', `/api/orders/${activeNo}/trips/${trip.id}`, { driverPhone: '13900000000' }],
    ['seller', 'DELETE', `/api/orders/${activeNo}/trips/${trip.id}`, undefined],
    ['seller', 'POST', `/api/orders/${activeNo}/trips/${trip.id}/verify`, { approved: true }],
    [
      'seller',
      'PUT',
      `/api/orders/${activeNo}/trips/${trip.id}/load`,
      { weightTons: '20', tickets: [{ ticketNo: 'BZ-RO2', description: '只读' }] },
    ],
    [
      'seller',
      'PUT',
      `/api/orders/${activeNo}/trips/${trip.id}/seal`,
      { sealNo: 'SF-RO2', photoAttachmentId: sealPhoto.data.id },
    ],
    [
      'seller',
      'POST',
      `/api/orders/${activeNo}/trips/${trip.id}/transit`,
      { type: 'DEPART', location: '只读' },
    ],
    ['seller', 'PUT', `/api/orders/${activeNo}/trips/${trip.id}/seal-check`, { result: 'NORMAL' }],
    [
      'seller',
      'PUT',
      `/api/orders/${activeNo}/trips/${trip.id}/unload`,
      { weightTons: '20', tickets: [{ ticketNo: 'XZ-RO', description: '只读' }] },
    ],
    ['seller', 'POST', `/api/orders/${activeNo}/submit`, {}],
    ['buyer', 'POST', `/api/orders/${activeNo}/buyer-confirm`, { version: 1, acknowledged: true }],
    ['buyer', 'POST', `/api/orders/${activeNo}/buyer-return`, { version: 1, reason: '只读' }],
    ['seller', 'POST', `/api/orders/${activeNo}/final-confirm`, {}],
    ['ops', 'POST', `/api/ops/orders/${activeNo}/close`, { reason: '只读' }],
    ['ops', 'POST', `/api/ops/orders/${activeNo}/proxy-confirm`, { reason: '只读' }],
  ];
  for (const [role, method, path, body] of writes) {
    const result = await h.raw(role, path, { method, body });
    assert.equal(result.status, 403, `${method} ${path}: ${JSON.stringify(result.data)}`);
    assert.equal(result.data.error.code, 'READ_ONLY', `${method} ${path}`);
  }
  const uploadInReadOnly = await h.raw('seller', `/api/orders/${activeNo}/attachments`, {
    method: 'POST',
    body: PNG,
    headers: {
      'Content-Type': 'application/octet-stream',
      'x-purpose': 'LOAD_TICKET',
      'x-trip-id': String(trip.id),
    },
  });
  assert.equal(uploadInReadOnly.status, 403);
  assert.equal(uploadInReadOnly.data.error.code, 'READ_ONLY');

  // 只读查询可用，且不会触发超时关闭落库（待接单 10 吨仍占用可供量）。
  const quotes = await api('seller', '/api/quotes', { status: 200 });
  assert.equal(quotes.quotes[0].occupiedKg, 30_000);
  const buyerQuotes = await api(
    'buyer',
    '/api/quotes?pickupType=DELIVERY&deliveryAddressId=address-01',
    { status: 200 },
  );
  assert.equal(buyerQuotes.quotes[0].remainingKg, 20_000);
  const orders = await api('buyer', '/api/orders', { status: 200 });
  assert.equal(
    orders.orders.find((item) => item.orderNo === pendingOrder.orderNo).status,
    'PENDING_ACCEPT',
  );
  assert.equal(orders.orders.find((item) => item.orderNo === activeNo).status, 'IN_DELIVERY');
  const pendingDetail = await api('buyer', '/api/orders/' + pendingOrder.orderNo, { status: 200 });
  assert.equal(pendingDetail.order.status, 'PENDING_ACCEPT');
  assert.equal(pendingDetail.account.totalFen, 17_200_000);
  assert.equal(pendingDetail.account.reservedFen, 12_000_000);
  assert.equal(pendingDetail.account.availableFen, 5_200_000);
  const ledger = await api('ops', '/api/ledger', { status: 200 });
  assert.equal(ledger.entries.length, 3);
  assert.ok(!ledger.entries.some((entry) => entry.type === 'UNFREEZE'));
  const opsOrders = await api('ops', '/api/ops/orders', { status: 200 });
  assert.equal(opsOrders.orders.length, 2);
  const depositsView = await api('ops', '/api/deposits', { status: 200 });
  assert.equal(depositsView.accounts[0].reservedFen, 12_000_000);
  const image = await h.raw('seller', '/api/attachments/' + sealPhoto.data.id);
  assert.equal(image.status, 200);
  assert.ok(image.data.equals(JPEG));

  const afterDb = snapshotTradingTables(h.dbPath);
  const afterFiles = (await readdir(h.uploadDir)).sort();
  assert.deepEqual(afterDb, beforeDb);
  assert.deepEqual(afterFiles, beforeFiles);

  // 恢复可写并推进到超过接单截止时间：读取订单时惰性关闭并落库。
  await h.stop();
  await h.start({ readOnly: false });
  const afterRestart = await api('buyer', '/api/orders', { status: 200 });
  const closedPending = afterRestart.orders.find((item) => item.orderNo === pendingOrder.orderNo);
  assert.equal(closedPending.status, 'CLOSED');
  assert.equal(closedPending.closeReason, 'ACCEPT_TIMEOUT');
  assert.equal(closedPending.closeReasonText, '接单超时关闭');
  assert.equal(afterRestart.orders.find((item) => item.orderNo === activeNo).status, 'IN_DELIVERY');
  const buyerAfter = await api('buyer', '/api/orders/' + activeNo, { status: 200 });
  assert.equal(buyerAfter.account.totalFen, 17_200_000);
  assert.equal(buyerAfter.account.reservedFen, 8_000_000);
  assert.equal(buyerAfter.account.availableFen, 9_200_000);
  const quoteAfter = (await api('seller', '/api/quotes', { status: 200 })).quotes[0];
  assert.equal(quoteAfter.occupiedKg, 20_000);
  assert.equal(quoteAfter.remainingKg, 30_000);
  const ledgerAfter = await api('ops', '/api/ledger', { status: 200 });
  assert.equal(ledgerAfter.entries.length, 4);
  assert.equal(ledgerAfter.entries.filter((entry) => entry.type === 'UNFREEZE').length, 1);
});

test('schema v3 旧库升级到 v4 保留余额与自定义记录，重启读回交易与附件', async (t) => {
  const clock = createClock();
  const legacyDir = await mkdtemp(join(tmpdir(), 'lngmart-legacy-'));
  const dbPath = join(legacyDir, 'classroom.sqlite');
  const uploadDir = join(legacyDir, 'uploads');

  const legacy = new DatabaseSync(dbPath);
  legacy.exec(readFileSync(new URL('../server/schema.sql', import.meta.url), 'utf8'));
  legacy.exec(`
    INSERT INTO buyers (id, name, status) VALUES ('buyer-01', '课堂买家 A', 'APPROVED');
    INSERT INTO sellers (id, name) VALUES ('seller-01', '课堂卖家 A');
    INSERT INTO ops_organizations (id, name) VALUES ('ops-01', '课堂运营');
    INSERT INTO identities (id, role, subject_id, display_name, token) VALUES
      ('user-buyer', 'buyer', 'buyer-01', '采购同学', 'classroom-buyer'),
      ('user-seller', 'seller', 'seller-01', '销售同学', 'classroom-seller'),
      ('user-ops', 'ops', 'ops-01', '运营同学', 'classroom-ops');
    INSERT INTO contracts (id, buyer_id, seller_id, status, expires_at)
      VALUES ('contract-01', 'buyer-01', 'seller-01', 'ACTIVE', '2099-12-31');
    INSERT INTO accounts (id, buyer_id, status, total_fen, reserved_fen)
      VALUES ('account-01', 'buyer-01', 'ACTIVE', 1234567, 0);
    INSERT INTO source_sites (id, seller_id, name, address, status)
      VALUES ('source-01', 'seller-01', '老库货源', '老库货源地址', 'ENABLED');
    INSERT INTO delivery_addresses (id, buyer_id, name, address, status)
      VALUES ('address-01', 'buyer-01', '老库收货地', '老库收货地址', 'APPROVED');
    INSERT INTO routes (id, source_site_id, delivery_address_id, freight_fen_per_ton)
      VALUES ('route-01', 'source-01', 'address-01', 20000);
    CREATE TABLE student_records (id TEXT PRIMARY KEY, note TEXT);
    INSERT INTO student_records VALUES ('lesson-01', '保留的学员记录');
  `);
  legacy.exec(
    readFileSync(
      new URL('../server/migrations/002-location-directories.sql', import.meta.url),
      'utf8',
    ),
  );
  legacy.exec(
    readFileSync(
      new URL('../server/migrations/003-contract-settlement.sql', import.meta.url),
      'utf8',
    ),
  );
  legacy.exec("UPDATE contracts SET settlement_basis = 'LOADED_WEIGHT' WHERE id = 'contract-01'");
  legacy.exec('PRAGMA user_version = 3');
  assert.equal(legacy.prepare('PRAGMA user_version').get().user_version, 3);
  legacy.close();

  const h = await createHarness(t, { clock, dbPath, uploadDir });
  t.after(async () => {
    await h.stop();
    await rm(legacyDir, { recursive: true, force: true });
  });
  const api = (role, path, options) => h.request(role, path, options);

  // 升级后版本为 v4，旧记录、ID、余额与自定义表保持原值。
  const check = new DatabaseSync(dbPath);
  try {
    assert.equal(check.prepare('PRAGMA user_version').get().user_version, classroomSchemaVersion);
    assert.equal(check.prepare('PRAGMA user_version').get().user_version, 4);
    assert.equal(
      check.prepare("SELECT total_fen FROM accounts WHERE id = 'account-01'").get().total_fen,
      1234567,
    );
    assert.deepEqual(
      { ...check.prepare("SELECT id, note FROM student_records WHERE id = 'lesson-01'").get() },
      { id: 'lesson-01', note: '保留的学员记录' },
    );
    assert.equal(
      check.prepare("SELECT name FROM source_sites WHERE id = 'source-01'").get().name,
      '老库货源',
    );
    assert.equal(
      check.prepare("SELECT address FROM delivery_addresses WHERE id = 'address-01'").get().address,
      '老库收货地址',
    );
    assert.equal(
      check.prepare("SELECT freight_fen_per_ton FROM routes WHERE id = 'route-01'").get()
        .freight_fen_per_ton,
      20000,
    );
    assert.equal(
      check.prepare("SELECT settlement_basis FROM contracts WHERE id = 'contract-01'").get()
        .settlement_basis,
      'LOADED_WEIGHT',
    );
    const names = check
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((row) => row.name);
    for (const table of [
      'quotes',
      'quote_revisions',
      'deposits',
      'ledger_entries',
      'orders',
      'idempotency_keys',
      'trips',
      'trip_report_history',
      'tickets',
      'attachments',
      'ticket_photos',
      'trip_seal_check_photos',
      'transit_events',
      'delivery_versions',
      'return_records',
      'order_events',
    ]) {
      assert.ok(names.includes(table), table);
    }
    for (const table of ['quotes', 'orders', 'deposits', 'ledger_entries', 'attachments']) {
      assert.equal(check.prepare(`SELECT COUNT(*) AS total FROM ${table}`).get().total, 0, table);
    }
  } finally {
    check.close();
  }

  // 在升级后的库上跑完整交易流程。
  await deposit(h, { paymentNo: 'PAY-LEG', amountYuan: '80000' });
  const quote = await publishQuote(h, { sourceSiteId: 'source-01', price: '3800', tons: '50' });
  const orderResult = await placeOrder(
    h,
    {
      requestKey: 'REQ-LEG',
      quoteId: quote.id,
      pickupType: 'DELIVERY',
      deliveryAddressId: 'address-01',
      purchaseTons: '20',
      requiredTime: isoAfter(clock, HOUR),
      confirmedAmountYuan: '80000',
    },
    201,
  );
  const orderNo = orderResult.order.orderNo;
  assert.equal(orderResult.order.deliveryAddress.name, '老库收货地');
  await acceptAndStart(h, orderNo);
  const trip = await createTrip(h, 'seller', orderNo);
  await api('seller', `/api/orders/${orderNo}/trips/${trip.id}/load`, {
    method: 'PUT',
    body: { weightTons: '20', tickets: [{ ticketNo: 'BZ-LEG', description: '老库装货' }] },
    status: 200,
  });
  const sealPhoto = await uploadImage(h, orderNo, trip.id, 'SEAL', PNG);
  assert.equal(sealPhoto.status, 201);
  await api('seller', `/api/orders/${orderNo}/trips/${trip.id}/seal`, {
    method: 'PUT',
    body: { sealNo: 'SF-LEG', photoAttachmentId: sealPhoto.data.id },
    status: 200,
  });
  await api('seller', `/api/orders/${orderNo}/trips/${trip.id}/transit`, {
    method: 'POST',
    body: { type: 'DEPART', location: '老库货源' },
    status: 200,
  });
  await api('seller', `/api/orders/${orderNo}/trips/${trip.id}/transit`, {
    method: 'POST',
    body: { type: 'ARRIVE', location: '老库收货地' },
    status: 200,
  });
  await api('seller', `/api/orders/${orderNo}/trips/${trip.id}/seal-check`, {
    method: 'PUT',
    body: { result: 'NORMAL' },
    status: 200,
  });
  await api('seller', `/api/orders/${orderNo}/trips/${trip.id}/unload`, {
    method: 'PUT',
    body: { weightTons: '20', tickets: [{ ticketNo: 'XZ-LEG', description: '老库卸货' }] },
    status: 200,
  });
  await api('seller', `/api/orders/${orderNo}/submit`, { method: 'POST', body: {}, status: 200 });
  await api('buyer', `/api/orders/${orderNo}/buyer-confirm`, {
    method: 'POST',
    body: { version: 1, acknowledged: false },
    status: 200,
  });
  await api('seller', `/api/orders/${orderNo}/final-confirm`, {
    method: 'POST',
    body: {},
    status: 200,
  });
  const beforeRestart = await api('buyer', `/api/orders/${orderNo}`, { status: 200 });
  assert.equal(beforeRestart.account.totalFen, 1_234_567);
  assert.equal(beforeRestart.account.reservedFen, 0);
  assert.equal(beforeRestart.account.availableFen, 1_234_567);

  // 重启服务后读回状态、余额、可供量、流水、版本与附件。
  await h.stop();
  await h.start();
  const bootstrap = await api('buyer', '/api/bootstrap', { status: 200 });
  assert.equal(bootstrap.account.totalFen, 1_234_567);
  assert.equal(bootstrap.account.reservedFen, 0);
  assert.equal(bootstrap.account.availableFen, 1_234_567);
  const quotes = await api('seller', '/api/quotes', { status: 200 });
  const savedQuote = quotes.quotes.find((item) => item.id === quote.id);
  assert.equal(savedQuote.occupiedKg, 0);
  assert.equal(savedQuote.soldKg, 20_000);
  assert.equal(savedQuote.status, 'ACTIVE');
  assert.equal(savedQuote.revisions.length, 0);
  const orders = await api('buyer', '/api/orders', { status: 200 });
  assert.equal(orders.orders.length, 1);
  assert.equal(orders.orders[0].orderNo, orderNo);
  assert.equal(orders.orders[0].status, 'COMPLETED');
  const detail = await api('buyer', '/api/orders/' + orderNo, { status: 200 });
  assert.equal(detail.order.status, 'COMPLETED');
  assert.equal(detail.order.latestVersion, 1);
  assert.equal(detail.order.latestVersionDetail.settlementFen, 8_000_000);
  assert.equal(detail.order.trips[0].sealPhoto.id, sealPhoto.data.id);
  assert.equal(detail.order.trips[0].loadTickets[0].ticketNo, 'BZ-LEG');
  const ledger = await api('ops', '/api/ledger?orderNo=' + orderNo, { status: 200 });
  assert.deepEqual(
    ledger.entries.map((entry) => entry.type),
    ['FREEZE', 'CHARGE'],
  );
  const depositsView = await api('ops', '/api/deposits', { status: 200 });
  assert.equal(depositsView.records.length, 1);
  assert.equal(depositsView.records[0].paymentNo, 'PAY-LEG');
  const image = await h.raw('buyer', '/api/attachments/' + sealPhoto.data.id);
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('content-type'), 'image/png');
  assert.ok(image.data.equals(PNG));
  const reopened = new DatabaseSync(dbPath);
  try {
    assert.equal(
      reopened.prepare("SELECT note FROM student_records WHERE id = 'lesson-01'").get().note,
      '保留的学员记录',
    );
    assert.equal(
      reopened.prepare("SELECT total_fen FROM accounts WHERE id = 'account-01'").get().total_fen,
      1_234_567,
    );
  } finally {
    reopened.close();
  }
});

test('默认接单时限与注入参数校验', async (t) => {
  const clock = createClock();
  const h = await createHarness(t, { clock });
  await deposit(h, { paymentNo: 'PAY-DEF', amountYuan: '80000' });
  const quote = await publishQuote(h, { price: '3800', tons: '50' });
  const created = await placeOrder(h, {
    requestKey: 'REQ-DEF',
    quoteId: quote.id,
    pickupType: 'DELIVERY',
    deliveryAddressId: 'address-01',
    purchaseTons: '20',
    requiredTime: isoAfter(clock, HOUR),
    confirmedAmountYuan: '80000',
  });
  assert.equal(created.order.acceptDeadlineAt, new Date(clock.ms() + 1440 * 60_000).toISOString());
  await h.stop();
  for (const acceptTimeoutMinutes of [0, -1, 1.5, 'abc', Number.NaN]) {
    assert.throws(
      () => createClassroomServer({ dbPath: ':memory:', acceptTimeoutMinutes }),
      /正整数/,
    );
  }
  assert.throws(() => createClassroomServer({ dbPath: ':memory:', now: 'not-a-function' }), /now/);
  const original = process.env.CLASSROOM_ACCEPT_TIMEOUT_MINUTES;
  try {
    for (const value of ['0', '-5', 'abc', '1.5']) {
      process.env.CLASSROOM_ACCEPT_TIMEOUT_MINUTES = value;
      assert.throws(
        () => createClassroomServer({ dbPath: ':memory:' }),
        /CLASSROOM_ACCEPT_TIMEOUT_MINUTES/,
      );
    }
    process.env.CLASSROOM_ACCEPT_TIMEOUT_MINUTES = ' 5 ';
    const server = createClassroomServer({ dbPath: ':memory:' });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const health = await fetch(`http://127.0.0.1:${server.address().port}/api/health`);
    assert.equal(health.status, 200);
    await new Promise((resolve) => server.close(resolve));
  } finally {
    if (original === undefined) delete process.env.CLASSROOM_ACCEPT_TIMEOUT_MINUTES;
    else process.env.CLASSROOM_ACCEPT_TIMEOUT_MINUTES = original;
  }
});
