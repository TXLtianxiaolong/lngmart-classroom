import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { readBootstrap } from '../server/bootstrap.js';
import { openClassroomDatabase } from '../server/database.js';
import { createClassroomServer } from '../server/index.js';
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
    expiresOn: '2099-12-31',
  });
  assert.deepEqual(view.account, {
    status: '正常',
    active: true,
    total: '0.00',
    reserved: '0.00',
    available: '0.00',
  });
  assert.deepEqual(
    view.deliveryAddresses.map(({ id }) => id),
    ['address-01', 'address-02', 'address-03'],
  );
  const taicang = findAddress(view, 'address-01');
  assert.equal(taicang.name, '太仓课堂收货站');
  assert.equal(taicang.code, 'DST-JS-001');
  assert.equal(taicang.status, '已审核');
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

test('资料缺失与零余额分开，详情仅能匹配当前买家的已审核收货地', () => {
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
