import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { readBootstrap } from '../server/bootstrap.js';
import { openClassroomDatabase } from '../server/database.js';
import { createClassroomServer } from '../server/index.js';
import { freightToFen, readLocation, saveCatalog } from '../web/features/catalog-editor.js';
import { findAddress, readBuyerProfile, toBuyerView } from '../web/buyer/profile.js';

function buyerData() {
  const db = openClassroomDatabase(':memory:');
  try {
    return readBootstrap(db, 'Bearer classroom-buyer');
  } finally {
    db.close();
  }
}

test('H5 使用同源地址和买家身份，余额与运营在同一份课堂库中的读数一致', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'lngmart-buyer-'));
  const dbPath = join(directory, 'buyer.sqlite');
  const server = createClassroomServer({ dbPath });
  server.listen(0, '127.0.0.1');
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const send = globalThis.fetch;
  const requests = [];
  t.mock.method(globalThis, 'fetch', (path, options) => {
    requests.push({ path, options });
    if (path !== '/api/bootstrap') throw new Error('仅允许访问本轮测试服务的基础资料');
    return send(origin + path, options);
  });

  const view = await readBuyerProfile();
  assert.equal(view.displayName, '采购同学');
  assert.equal(view.buyerName, '课堂买家 A');
  assert.equal(view.buyerStatus, '已审核');
  assert.equal(view.buyerApproved, true);
  assert.deepEqual(view.contract, {
    id: 'contract-01',
    status: '生效中',
    active: true,
    settlementBasis: '按装结算',
    expiresOn: '2099-12-31',
  });
  assert.deepEqual(view.account, {
    status: '正常',
    active: true,
    total: '0.00',
    reserved: '0.00',
    availableFen: 0,
    available: '0.00',
  });
  assert.deepEqual(
    view.deliveryAddresses.map(({ id }) => id),
    ['address-01', 'address-02', 'address-03'],
  );
  const taicang = findAddress(view, 'address-01');
  assert.equal(taicang.name, '太仓课堂收货站');
  assert.equal(taicang.code, 'DST-JS-001');
  assert.equal(taicang.status, '可用');
  assert.equal(view.catalogWritable, true);
  assert.equal(taicang.address, '太仓市 · 太仓示范用气区 1 号');
  assert.deepEqual(
    [taicang.province, taicang.city, taicang.district],
    ['江苏省', '苏州市', '太仓市'],
  );
  assert.deepEqual(taicang.location, { latitude: 31.5078, longitude: 121.145 });
  assert.equal(findAddress(view, 'address-02').name, '锡山课堂收货站');

  // 只更新本轮测试库，再次通过实际 HTTP 读取，以验证小数分和失效地址。
  const db = openClassroomDatabase(dbPath);
  try {
    db.prepare('UPDATE accounts SET total_fen = ?, reserved_fen = ? WHERE id = ?').run(
      10_000_001,
      8_000_000,
      'account-01',
    );
    db.prepare('UPDATE delivery_addresses SET status = ? WHERE id = ?').run(
      'PENDING',
      'address-02',
    );
    const refreshed = await readBuyerProfile();
    const [account] = readBootstrap(db, 'Bearer classroom-ops').accounts;
    assert.equal(account.totalFen, 10_000_001);
    assert.equal(account.reservedFen, 8_000_000);
    assert.equal(account.availableFen, 2_000_001);
    assert.equal(refreshed.account.total, '100,000.01');
    assert.equal(refreshed.account.reserved, '80,000.00');
    assert.equal(refreshed.account.available, '20,000.01');
    assert.equal(findAddress(refreshed, 'address-02'), null);
  } finally {
    db.close();
  }
  assert.equal(requests.length, 2);
  for (const { path, options } of requests) {
    assert.equal(path, '/api/bootstrap');
    assert.equal(options.method, 'GET');
    assert.equal(options.mode, 'same-origin');
    assert.equal(options.redirect, 'error');
    assert.equal(new Headers(options.headers).get('Authorization'), 'Bearer classroom-buyer');
    assert.equal(options.body, undefined);
  }
});

test('买家按合同约定展示结算方式，不根据合同编号推断条款', () => {
  const data = buyerData();
  for (const [settlementBasis, label] of [
    ['LOADED_WEIGHT', '按装结算'],
    ['UNLOADED_WEIGHT', '按卸结算'],
    [null, '未约定'],
    [undefined, '未约定'],
  ]) {
    const contract = { ...data.contract, settlementBasis };
    assert.equal(toBuyerView({ ...data, contract }).contract.settlementBasis, label);
  }
  assert.equal(toBuyerView({ ...data, contract: null }).contract, null);
});

test('资料缺失与零余额分开，详情仅能匹配当前买家的可用收货地', () => {
  const data = buyerData();
  const [first, second, third] = data.deliveryAddresses;
  data.account = null;
  data.contract = null;
  data.deliveryAddresses = [
    { ...first, location: null },
    { ...second, status: 'PENDING' },
    { ...third, buyerId: 'other-buyer' },
  ];
  const view = toBuyerView(data);
  assert.equal(view.account, null);
  assert.equal(view.contract, null);
  assert.equal(view.deliveryAddresses.length, 1);
  const available = findAddress(view, first.id);
  assert.equal(available.location, null);
  assert.equal(available.address, first.address);
  for (const id of [null, '', second.id, third.id, 'outside-current-buyer']) {
    assert.equal(findAddress(view, id), null);
  }
  assert.equal(findAddress(null, first.id), null);
  data.deliveryAddresses = [];
  assert.deepEqual(toBuyerView(data).deliveryAddresses, []);
  assert.equal(findAddress(toBuyerView(data), first.id), null);
});

test('H5 只保留有效的 WGS84 坐标，坐标不全或越界仍可查看地址', () => {
  const data = buyerData();
  const address = data.deliveryAddresses[0];
  address.otherLocation = { latitude: 30, longitude: 120 };
  for (const location of [
    { latitude: 31 },
    { latitude: 91, longitude: 120 },
    { latitude: 31, longitude: -181 },
  ]) {
    address.location = location;
    const entry = findAddress(toBuyerView(data), address.id);
    assert.equal(entry.name, address.name);
    assert.equal(entry.location, null);
    assert.equal('otherLocation' in entry, false);
  }
});

test('损坏的数据、身份错配和缺失或不一致的金额不能当作买家资料', () => {
  const data = buyerData();
  for (const payload of [
    null,
    {},
    { ...data, identity: { ...data.identity, role: 'seller' } },
    { ...data, identity: { ...data.identity, subjectId: 'other-buyer' } },
    { ...data, contract: { ...data.contract, buyerId: 'other-buyer' } },
    { ...data, account: { ...data.account, buyerId: 'other-buyer' } },
    { ...data, account: { ...data.account, totalFen: null } },
    { ...data, account: { ...data.account, availableFen: 1 } },
    { ...data, account: { ...data.account, reservedFen: 1.01 } },
    { ...data, account: { ...data.account, totalFen: Number.MAX_SAFE_INTEGER + 1 } },
    { ...data, contract: {} },
    { ...data, deliveryAddresses: [null] },
  ])
    assert.equal(toBuyerView(payload), null);
});

test('断网、身份异常、服务端错误及异常 JSON 均可区分，手动重试重新读取', async (t) => {
  const data = buyerData();
  const responses = [
    () => {
      throw new TypeError('offline');
    },
    () => Response.json({ ...data, identity: { role: 'ops' } }),
    () =>
      Response.json(
        { error: { code: 'UNAUTHORIZED', message: '请重新选择课堂身份。' } },
        { status: 401 },
      ),
    () => new Response('<html></html>'),
    () => Response.json({ ...data, account: {} }),
    () => Response.json(data),
  ];
  const request = t.mock.method(globalThis, 'fetch', () => responses.shift()());
  await assert.rejects(readBuyerProfile(), /无法连接/);
  assert.equal(request.mock.callCount(), 1);
  await assert.rejects(readBuyerProfile(), /身份/);
  await assert.rejects(readBuyerProfile(), /请重新选择课堂身份/);
  await assert.rejects(readBuyerProfile(), /资料不完整/);
  await assert.rejects(readBuyerProfile(), /资料不完整/);
  assert.equal((await readBuyerProfile()).buyerName, '课堂买家 A');
  assert.equal(request.mock.callCount(), 6);
});

test('读取超时会中断请求，用户主动离开则保留取消信号', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const signals = [];
  t.mock.method(globalThis, 'fetch', (_path, { signal }) => {
    signals.push(signal);
    return new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
  });
  const timeout = assert.rejects(readBuyerProfile(), /超时/);
  t.mock.timers.tick(8000);
  await timeout;
  assert.equal(signals[0].aborted, true);
  const navigation = new AbortController();
  const cancelled = assert.rejects(readBuyerProfile({ signal: navigation.signal }), {
    name: 'AbortError',
  });
  navigation.abort();
  await cancelled;
  assert.equal(signals[1].aborted, true);
  await assert.rejects(readBuyerProfile({ signal: navigation.signal }), { name: 'AbortError' });
  assert.equal(signals.length, 2);
});

test('买家只在服务端明确允许时开放资料维护，站点可用与企业审核独立显示', () => {
  const data = buyerData();
  for (const value of [undefined, false, 'true', 1]) {
    assert.equal(toBuyerView({ ...data, catalogWritable: value }).catalogWritable, false);
  }
  const view = toBuyerView({ ...data, catalogWritable: true });
  assert.equal(view.catalogWritable, true);
  assert.equal(view.buyerStatus, '已审核');
  assert.equal(view.contract.status, '生效中');
  assert.ok(view.deliveryAddresses.every((place) => place.status === '可用'));
});

test('表单允许不定位，坐标须成对且在 WGS84 范围内', () => {
  assert.equal(readLocation('', ''), null);
  assert.deepEqual(readLocation('0', '0'), { longitude: 0, latitude: 0 });
  assert.deepEqual(readLocation('-180', '90'), { longitude: -180, latitude: 90 });
  assert.deepEqual(readLocation('121.11', '-31.001'), { longitude: 121.11, latitude: -31.001 });
  for (const [lng, lat, field] of [
    ['12', '', 'latitude'],
    ['', '31', 'longitude'],
    ['-180.01', '0', 'longitude'],
    ['120', '90.01', 'latitude'],
    ['0x22', '31', 'longitude'],
    ['120', 'NaN', 'latitude'],
  ])
    assert.throws(() => readLocation(lng, lat), { field });
});

test('线路运费按十进制精确转分，支持零，不静默截断或舍入', () => {
  assert.equal(freightToFen('0'), 0);
  assert.equal(freightToFen('0.29'), 29);
  assert.equal(freightToFen('100.1'), 10_010);
  assert.equal(freightToFen('1234.56'), 123456);
  assert.equal(freightToFen('90071992547409.91'), Number.MAX_SAFE_INTEGER);
  for (const value of ['', '-1', '1e3', '1,000', '2.300', '1.', '90071992547409.92']) {
    assert.throws(() => freightToFen(value), { field: 'freightYuanPerTon' });
  }
});

test('共用编辑器按资料类型使用各自凭证，保存并重新读取同一地点和线路', async (t) => {
  const setupKey = randomUUID();
  const server = createClassroomServer({ dbPath: ':memory:', setupKey });
  server.listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const send = globalThis.fetch;
  const requests = [];
  t.mock.method(globalThis, 'fetch', (path, options) => {
    if (!path.startsWith('/api/')) throw new Error('仅允许访问测试服务。');
    if (path !== '/api/bootstrap') requests.push({ path, options });
    return send(origin + path, options);
  });
  const place = {
    name: '海湾收货站',
    province: '浙江省',
    city: '嘉兴市',
    district: '平湖市',
    address: '课堂路 11 号',
    location: readLocation('121.015', '30.71'),
  };
  const deliveryAddressId = await saveCatalog('delivery-addresses', null, place);
  const saved = findAddress(await readBuyerProfile(), deliveryAddressId);
  assert.equal(saved.status, '可用');
  assert.deepEqual(saved.location, place.location);
  const edited = { ...place, address: '课堂路 18 号', location: null };
  assert.equal(
    await saveCatalog('delivery-addresses', deliveryAddressId, edited),
    deliveryAddressId,
  );
  const updated = findAddress(await readBuyerProfile(), deliveryAddressId);
  assert.equal(updated.code, saved.code);
  assert.equal(updated.address, edited.address);
  assert.equal(updated.location, null);
  const sourceSiteId = await saveCatalog('source-sites', null, {
    ...place,
    name: '海湾货源地',
    kind: 'DISTRIBUTION_DEPOT',
    status: 'ENABLED',
  });
  const route = {
    sourceSiteId,
    deliveryAddressId,
    freightFenPerTon: freightToFen('0'),
    status: 'ENABLED',
  };
  await assert.rejects(saveCatalog('routes', null, route), /配置链接/);
  assert.equal(requests.length, 3);
  const routeId = await saveCatalog('routes', null, route, setupKey);
  await saveCatalog(
    'routes',
    routeId,
    { ...route, freightFenPerTon: freightToFen('234.56') },
    setupKey,
  );
  assert.deepEqual(
    requests.map(({ path, options }) => [path, options.method]),
    [
      ['/api/delivery-addresses', 'POST'],
      ['/api/delivery-addresses/' + deliveryAddressId, 'PUT'],
      ['/api/source-sites', 'POST'],
      ['/api/routes', 'POST'],
      ['/api/routes/' + routeId, 'PUT'],
    ],
  );
  for (const { path, options } of requests) {
    const credential = path.startsWith('/api/routes')
      ? setupKey
      : path.startsWith('/api/source-sites')
        ? 'classroom-seller'
        : 'classroom-buyer';
    assert.ok(options.headers.Authorization === 'Bearer ' + credential);
    assert.ok(!options.body.includes(setupKey));
    assert.equal(options.mode, 'same-origin');
    assert.equal(options.redirect, 'error');
  }
  const setup = await send(origin + '/api/setup', {
    headers: { Authorization: 'Bearer ' + setupKey },
  });
  const { routeDirectory } = await setup.json();
  const result = routeDirectory.find((item) => item.id === routeId);
  assert.equal(result.freightFenPerTon, 23456);
  assert.equal(result.deliveryAddress.address, edited.address);
  await assert.rejects(saveCatalog('delivery-addresses', null, edited), /同名同地址/);
});

test('无法确认写入结果时提示回查，不自动重发', async (t) => {
  const request = t.mock.method(globalThis, 'fetch', () => {
    throw new TypeError('offline');
  });
  await assert.rejects(saveCatalog('delivery-addresses', null, {}), /刷新核对/);
  assert.equal(request.mock.callCount(), 1);
});
