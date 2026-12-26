import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { classroomSchemaVersion, openClassroomDatabase } from '../server/database.js';
import { createClassroomServer } from '../server/index.js';
import { routeStatus } from '../web/features/location-display.js';

const address = {
  name: '港区收货站',
  province: '江苏省',
  city: '苏州市',
  district: '太仓市',
  address: "港区示范路 16 号 A'区",
  location: { latitude: 31.5, longitude: 121.1 },
};
const source = {
  name: '课堂新储配站',
  province: '江苏省',
  city: '南通市',
  district: '如东县',
  address: '示范港 5 号',
  kind: 'DISTRIBUTION_DEPOT',
  status: 'ENABLED',
  location: { latitude: 32.3, longitude: 121.4 },
};
const route = {
  sourceSiteId: 'source-01',
  deliveryAddressId: 'address-02',
  freightFenPerTon: 12000,
  status: 'ENABLED',
};

async function database(t) {
  const dir = await mkdtemp(join(tmpdir(), 'lngmart-catalog-'));
  const dbPath = join(dir, 'classroom.sqlite');
  const db = openClassroomDatabase(dbPath);
  let active;
  t.after(async () => {
    await active?.stop();
    db.close();
    await rm(dir, { recursive: true, force: true });
  });
  return {
    db,
    async open() {
      active = await classroom(t, { dbPath });
      return active;
    },
  };
}

// Each setup credential exists only in this test process. Never include it in URLs or logs.
async function classroom(t, options = {}) {
  const setupKey = randomUUID();
  const server = createClassroomServer({ dbPath: ':memory:', setupKey, ...options });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  async function stop() {
    if (server.listening) await new Promise((resolve) => server.close(resolve));
  }
  t.after(stop);

  async function request(
    role,
    path,
    method = 'GET',
    data,
    status = method === 'POST' ? 201 : 200,
    raw,
  ) {
    const headers = { 'Content-Type': 'application/json; charset=utf-8' };
    if (role)
      headers.Authorization = 'Bearer ' + (role === 'setup' ? setupKey : 'classroom-' + role);
    const response = await fetch(origin + '/api/' + path, {
      method,
      headers,
      body: JSON.stringify(data),
      ...raw,
    });
    const body = await response.text();
    assert.ok(!body.includes(setupKey), '响应不能包含配置凭证');
    assert.ok(
      [status].flat().includes(response.status),
      method + ' ' + path + ' (' + response.status + ')',
    );
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const result = JSON.parse(body);
    if (!response.ok) {
      assert.ok(result.error.code);
      assert.ok(result.error.message);
    }
    return result;
  }
  const read = (role) => request(role, role === 'setup' ? 'setup' : 'bootstrap');
  return { request, read, stop };
}

test('新库按角色新建两端和线路，编辑保留标识，重启按库读回运费、状态和空坐标', async (t) => {
  const { db, open } = await database(t);
  const { request, read, stop } = await open();
  const before = await read('setup');
  const ops = await read('ops');
  const buyer = await read('buyer');
  const { id: deliveryAddressId } = await request('buyer', 'delivery-addresses', 'POST', address);
  const { id: sourceSiteId } = await request('seller', 'source-sites', 'POST', source);
  const first = await read('setup');
  const from = first.sourceSites.find(({ id }) => id === sourceSiteId);
  const to = first.routeDestinations.find(({ id }) => id === deliveryAddressId);
  assert.equal(to.address, address.address);
  assert.equal(to.buyerName, buyer.buyer.name);
  assert.equal(from.kind, source.kind);
  assert.equal(first.routes.length, before.routes.length);
  const input = { sourceSiteId, deliveryAddressId, freightFenPerTon: 0 };
  const { id: routeId } = await request('setup', 'routes', 'POST', input);
  const original = (await read('setup')).routes.find(({ id }) => id === routeId);
  assert.equal(original.freightFenPerTon, 0);
  assert.ok(original.straightDistanceKm > 0);
  assert.equal(original.deliveryAddress.status, 'APPROVED');
  assert.deepEqual(original.deliveryAddress.location, address.location);
  assert.match(from.code, /^SRC-/);
  assert.match(to.code, /^DST-/);
  assert.match(original.code, /^RTE-/);

  const nextAddress = { ...address, address: '示范路 20 号', location: null };
  const nextSite = { ...source, name: '新港区储配站' };
  assert.deepEqual(
    await request('buyer', 'delivery-addresses/' + deliveryAddressId, 'PUT', nextAddress),
    { id: deliveryAddressId },
  );
  assert.deepEqual(await request('seller', 'source-sites/' + sourceSiteId, 'PUT', nextSite), {
    id: sourceSiteId,
  });
  assert.deepEqual(
    await request('setup', 'routes/' + routeId, 'PUT', { ...input, freightFenPerTon: 23456 }),
    { id: routeId },
  );
  await stop();

  const restarted = await open();
  const setup = await restarted.read('setup');
  const saved = setup.routes.find(({ id }) => id === routeId);
  assert.equal(saved.code, original.code);
  assert.equal(saved.freightFenPerTon, 23456);
  assert.equal(saved.deliveryAddress.address, nextAddress.address);
  assert.equal(saved.deliveryAddress.code, to.code);
  assert.equal(saved.straightDistanceKm, null);
  assert.equal(saved.sourceSiteName, nextSite.name);
  assert.equal(saved.sourceSite.code, from.code);
  for (const item of [saved, saved.deliveryAddress, saved.sourceSite]) {
    assert.equal(new Date(item.updatedAt).toISOString(), item.updatedAt);
  }
  const own = await restarted.read('buyer');
  assert.deepEqual(
    own.deliveryAddresses.find(({ id }) => id === deliveryAddressId),
    saved.deliveryAddress,
  );
  assert.deepEqual(own.contract, buyer.contract);
  assert.deepEqual(await restarted.read('ops'), ops);
  const seller = await restarted.read('seller');
  assert.equal(seller.routes.find(({ id }) => id === routeId).freightFenPerTon, 23456);
  for (const privateValue of [
    deliveryAddressId,
    to.code,
    to.name,
    nextAddress.address,
    'deliveryAddress',
    'straightDistanceKm',
    'routeDestinations',
  ]) {
    assert.ok(!JSON.stringify(seller).includes(privateValue));
  }
  assert.deepEqual(
    setup.routeDirectory.filter(({ id }) => id !== routeId),
    before.routeDirectory,
  );
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, classroomSchemaVersion);
});

test('只允许维护本人的可见资料，正文和查询参数不能伪造归属，隐藏线路不能改绑', async (t) => {
  const { db, open } = await database(t);
  db.exec(`
    INSERT INTO buyers VALUES ('buyer-b','其他买家','APPROVED');
    INSERT INTO sellers VALUES ('seller-b','其他卖家');
    INSERT INTO identities VALUES ('user-b','buyer','buyer-b','采购员 B','classroom-buyer-b');
    INSERT INTO identities VALUES ('user-s','seller','seller-b','销售员 B','classroom-seller-b');
    INSERT INTO delivery_addresses (id,buyer_id,name,address,status) VALUES
      ('other','buyer-b','其他站','另一个地点','APPROVED'),
      ('pending','buyer-01','未开放站点','其他地点','PENDING');
    INSERT INTO source_sites (id,seller_id,name,address,status)
      VALUES ('source-b','seller-b','其他卖家站点','货源位置','ENABLED');
    INSERT INTO routes (id,source_site_id,delivery_address_id,freight_fen_per_ton)
      VALUES ('route-b','source-b','other',3000),('expired-route','source-01','other',1000);
  `);
  const { read, request } = await open();
  const all = () =>
    Promise.all(['buyer', 'seller', 'ops', 'buyer-b', 'seller-b', 'setup'].map(read));
  const before = await all();
  for (const role of ['buyer', 'seller', 'ops', null]) {
    await request(role, 'setup?role=setup', 'GET', undefined, 403);
    await request(role, 'routes', 'POST', route, 403);
    await request(role, 'routes/route-01', 'PUT', route, 403);
  }
  await request(null, 'source-sites', 'POST', source, 401);
  await request('seller', 'delivery-addresses', 'POST', address, 403);
  await request('buyer', 'source-sites?role=seller', 'POST', source, 403);
  await request('ops', 'source-sites', 'POST', source, 403);
  await request('setup', 'source-sites', 'POST', source, 401);
  await request('buyer-b', 'delivery-addresses/address-01?buyerId=buyer-01', 'PUT', address, 404);
  await request('buyer', 'delivery-addresses/pending', 'PUT', address, 404);
  await request('seller', 'source-sites/source-b', 'PUT', source, 404);
  await request('seller-b', 'source-sites/source-01', 'PUT', source, 404);
  await request('setup', 'routes/route-b', 'PUT', route, 404);
  await request('setup', 'routes/expired-route', 'PUT', route, 404);
  await request('setup', 'routes', 'POST', { ...route, sourceSiteId: 'source-b' }, 400);
  await request('setup', 'routes', 'POST', { ...route, deliveryAddressId: 'other' }, 400);
  await request('setup', 'routes', 'POST', { ...route, deliveryAddressId: 'pending' }, 400);
  await request('buyer', 'delivery-addresses', 'POST', { ...address, buyerId: 'buyer-b' }, 400);
  await request('seller', 'source-sites', 'POST', { ...source, sellerId: 'seller-b' }, 400);
  await request('setup', 'routes', 'POST', { ...route, role: 'setup' }, 400);
  assert.deepEqual(await all(), before);
  assert.equal(
    db.prepare("SELECT name FROM delivery_addresses WHERE id='pending'").get().name,
    '未开放站点',
  );
  const { id } = await request(
    'buyer-b',
    'delivery-addresses?buyerId=buyer-01&role=seller',
    'POST',
    address,
  );
  assert.ok((await read('buyer-b')).deliveryAddresses.some((row) => row.id === id));
  assert.ok(!(await read('buyer')).deliveryAddresses.some((row) => row.id === id));
  assert.ok(!(await read('setup')).routeDestinations.some((row) => row.id === id));
});

test('空白字段、不成对坐标、非法正文和未知字段不保存，纠正后可重试，重复保存不产生副本', async (t) => {
  const { read, request } = await classroom(t);
  const before = await read('buyer');
  for (const invalid of [
    null,
    [],
    {},
    { ...address, name: '  ' },
    { ...address, district: null },
    { ...address, city: '市'.repeat(61) },
    { ...address, address: 'a'.repeat(201) },
    { ...address, status: 'APPROVED' },
    { ...address, id: 'address-01' },
    { ...address, updatedAt: '2099-01-01' },
    ...[
      { latitude: 1 },
      { latitude: 91, longitude: 10 },
      { latitude: 1, longitude: 181 },
      { latitude: '1', longitude: 2 },
      { latitude: 1, longitude: 2, extra: 1 },
    ].map((location) => ({ ...address, location })),
  ]) {
    await request('buyer', 'delivery-addresses', 'POST', invalid, 400);
  }
  await request('seller', 'source-sites', 'POST', { ...source, kind: '' }, 400);
  await request('seller', 'source-sites', 'POST', { ...source, status: null }, 400);
  await request('buyer', 'delivery-addresses', 'POST', null, 400, { body: '{' });
  await request('buyer', 'delivery-addresses', 'POST', null, 413, { body: 'x'.repeat(16385) });
  await request('buyer', 'delivery-addresses', 'POST', null, 415, {
    headers: { 'Content-Type': 'text/plain', Authorization: 'Bearer classroom-buyer' },
  });
  assert.deepEqual(await read('buyer'), before);
  const replies = await Promise.all(
    [1, 2].map(() => request('buyer', 'delivery-addresses', 'POST', address, [201, 409])),
  );
  assert.equal(replies.filter(({ id }) => id).length, 1);
  assert.equal(replies.filter(({ error }) => error?.code === 'CONFLICT').length, 1);
  await request(
    'buyer',
    'delivery-addresses',
    'POST',
    { ...address, name: ' ' + address.name + ' ' },
    409,
  );
  await request('buyer', 'delivery-addresses/address-01', 'PUT', address, 409);
  assert.equal((await read('buyer')).deliveryAddresses.length, before.deliveryAddresses.length + 1);
  const { id } = await request('seller', 'source-sites', 'POST', source);
  await request('seller', 'source-sites', 'POST', source, 409);
  await request('seller', 'source-sites/' + id, 'PUT', { ...source, name: '  ' }, 400);
  assert.equal((await read('seller')).sourceSites.find((item) => item.id === id).name, source.name);
});

test('线路按有效合同与资格配对，禁止重复、越界运费及停用货源，停用线路仍可查', async (t) => {
  const { db, open } = await database(t);
  const { read, request } = await open();
  const before = await read('setup');
  for (const freightFenPerTon of [
    null,
    '',
    -1,
    0.5,
    '1200',
    Number.MAX_SAFE_INTEGER,
    Number.MAX_SAFE_INTEGER + 1,
  ]) {
    await request('setup', 'routes/route-01', 'PUT', { ...route, freightFenPerTon }, 400);
  }
  for (const patch of [
    { sourceSiteId: '' },
    { sourceSiteId: 'source-08' },
    { deliveryAddressId: null },
    { status: 'APPROVED' },
  ]) {
    await request('setup', 'routes', 'POST', { ...route, ...patch }, 400);
  }
  const duplicate = { ...route, deliveryAddressId: 'address-01' };
  await request('setup', 'routes', 'POST', duplicate, 409);
  await request('setup', 'routes/route-02', 'PUT', duplicate, 409);
  assert.deepEqual(await read('setup'), before);

  for (const [update, restore] of [
    ["UPDATE buyers SET status='SUSPENDED'", "UPDATE buyers SET status='APPROVED'"],
    ["UPDATE contracts SET status='DISABLED'", "UPDATE contracts SET status='ACTIVE'"],
    [
      "UPDATE contracts SET expires_at=date('now','+8 hours','-1 day')",
      "UPDATE contracts SET expires_at=date('now','+8 hours')",
    ],
  ]) {
    db.exec(update);
    assert.deepEqual((await read('setup')).routeDestinations, []);
    await request('setup', 'routes', 'POST', route, 400);
    db.exec(restore);
  }
  const { id } = await request('setup', 'routes', 'POST', route);
  await request('setup', 'routes/' + id, 'PUT', { ...route, status: 'DISABLED' }, 200);
  const seller = await read('seller');
  assert.ok(!seller.routes.some((item) => item.id === id));
  assert.equal(seller.routeDirectory.find((item) => item.id === id).status, 'DISABLED');
  await request('setup', 'routes/' + id, 'PUT', { ...route, freightFenPerTon: 1 }, 200);
  await request('seller', 'source-sites/source-01', 'PUT', { ...source, status: 'DISABLED' }, 200);
  assert.ok(!(await read('setup')).routes.some((item) => item.id === id));
  assert.ok(!(await read('seller')).sourceSites.some((item) => item.id === 'source-01'));
});

test('停用货源保留线路开关，只能原样停用该货源的既有线路，恢复时尊重独立开关', async (t) => {
  const { db, open } = await database(t);
  const { read, request, stop } = await open();
  const { id: sourceSiteId } = await request('seller', 'source-sites', 'POST', source);
  const original = { ...route, sourceSiteId };
  const { id } = await request('setup', 'routes', 'POST', original);
  const { id: other } = await request('setup', 'routes', 'POST', {
    ...original,
    deliveryAddressId: 'address-03',
  });
  const path = 'routes/' + id;
  const disabled = { ...original, status: 'DISABLED' };
  await request('seller', 'source-sites/' + sourceSiteId, 'PUT', { ...source, status: 'DISABLED' });
  const before = await read('setup');
  for (const data of [before, await read('seller')]) {
    assert.ok(!data.routes.some((item) => item.sourceSiteId === sourceSiteId));
    const row = data.routeDirectory.find((item) => item.id === id);
    assert.equal(row.status, 'ENABLED');
    assert.equal(row.sourceSite.status, 'DISABLED');
    assert.equal(routeStatus(row), 'SOURCE_DISABLED');
  }
  await request('setup', 'routes', 'POST', { ...disabled, deliveryAddressId: 'address-01' }, 400);
  await request('setup', 'routes/route-01', 'PUT', disabled, 400);
  await request('seller', path, 'PUT', disabled, 403);
  for (const edit of [
    original,
    { ...disabled, freightFenPerTon: 1 },
    { ...disabled, deliveryAddressId: 'address-01' },
  ])
    await request('setup', path, 'PUT', edit, 400);
  assert.deepEqual(await read('setup'), before);

  assert.equal((await request('setup', path, 'PUT', disabled)).id, id);
  assert.equal(
    routeStatus((await read('seller')).routeDirectory.find((r) => r.id === id)),
    'DISABLED',
  );
  await request('setup', path, 'PUT', original, 400);
  await request('setup', path, 'PUT', disabled);
  await stop();
  const restarted = await open();
  await restarted.request('seller', 'source-sites/' + sourceSiteId, 'PUT', source);
  const after = await restarted.read('setup');
  assert.ok(after.routes.some((item) => item.id === other));
  assert.equal(routeStatus(after.routes.find((item) => item.id === other)), 'ENABLED');
  assert.ok(!after.routes.some((item) => item.id === id));
  const saved = after.routeDirectory.find((item) => item.id === id);
  assert.equal(routeStatus(saved), 'DISABLED');
  assert.equal(saved.status, 'DISABLED');
  assert.equal(saved.freightFenPerTon, original.freightFenPerTon);
  assert.equal(saved.deliveryAddressId, original.deliveryAddressId);
  assert.equal(saved.sourceSiteId, sourceSiteId);
  db.exec("UPDATE contracts SET status='DISABLED'");
  await restarted.request('setup', path, 'PUT', disabled, 404);
});

test('编辑旧库的收货地保留编号、余额及未变更的定位，清除或替换定位不继续使用旧坐标', async (t) => {
  const { db, open } = await database(t);
  db.exec('UPDATE accounts SET total_fen=10000000,reserved_fen=8000000');
  const { request, read } = await open();
  const before = await read('buyer');
  const first = before.deliveryAddresses[0];
  const path = 'delivery-addresses/' + first.id;
  for (const location of [first.location, { latitude: 0, longitude: 0 }, null]) {
    await request('buyer', path, 'PUT', { ...address, location }, 200);
    const now = await read('buyer');
    const updated = now.deliveryAddresses.find(({ id }) => id === first.id);
    assert.equal(updated.code, first.code);
    assert.deepEqual(updated.location, location);
    assert.deepEqual(
      updated.wechatLocation,
      location === first.location ? first.wechatLocation : null,
    );
    assert.deepEqual(now.account, before.account);
    assert.deepEqual(now.contract, before.contract);
    assert.deepEqual(
      (await read('setup')).routes.find(({ id }) => id === 'route-01').deliveryAddress,
      updated,
    );
  }
});

test('只读实例和缺失或与公开身份重复的配置凭证均不能开放线路维护', async (t) => {
  const { request, read } = await classroom(t, { readOnly: true });
  for (const role of ['buyer', 'seller', 'ops'])
    assert.equal((await read(role)).catalogWritable, false);
  await request('setup', 'setup', 'GET', undefined, 403);
  for (const [role, path, id, body] of [
    ['setup', 'routes', 'route-01', route],
    ['seller', 'source-sites', 'source-01', source],
    ['buyer', 'delivery-addresses', 'address-01', address],
  ]) {
    for (const [target, method] of [
      [path, 'POST'],
      [path + '/' + id, 'PUT'],
    ]) {
      const reply = await request(role, target, method, body, 403);
      assert.equal(reply.error.code, 'READ_ONLY');
    }
  }
  for (const setupKey of [null, 'classroom-seller']) {
    const unavailable = await classroom(t, { setupKey });
    await unavailable.request('seller', 'setup', 'GET', undefined, 403);
    await unavailable.request('seller', 'routes', 'POST', route, 403);
  }
});

test('禁止删除资料、修改合同与非法交易写入，访问配置不能冒用公开角色', async (t) => {
  const { request, read } = await classroom(t);
  const before = await read('setup');
  await request('setup', 'setup', 'POST', route, 405);
  await request('setup', 'bootstrap', 'GET', undefined, 401);
  for (const [role, target] of [
    ['seller', 'source-sites/source-01'],
    ['buyer', 'delivery-addresses/address-01'],
    ['setup', 'routes/route-01'],
  ]) {
    await request(role, target, 'DELETE', undefined, 405);
    await request(role, target, 'POST', {}, 405);
    await request(role, target.split('/')[0], 'PUT', {}, 405);
  }
  await request('buyer', 'contracts/contract-01', 'PUT', {}, 404);
  // 交易接口已接入：空正文或越权请求被拒绝，且不会写入报价、订单或资料。
  await request('seller', 'quotes', 'POST', {}, 400);
  await request('buyer', 'orders', 'POST', {}, 400);
  await request('buyer', 'quotes', 'POST', {}, 403);
  assert.deepEqual(await read('setup'), before);
});
