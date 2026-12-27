import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';

import { classroomSchemaVersion, openClassroomDatabase } from '../server/database.js';
import { createClassroomServer } from '../server/index.js';

const future = () => new Date(Date.now() + 3_600_000).toISOString();
const proof = {
  name: 'classroom.png',
  type: 'image/png',
  base64:
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ipOkAAAAASUVORK5CYII=',
};

function databaseFixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'lngmart-trade-'));
  const dbPath = join(directory, 'classroom.sqlite');
  const closers = [];
  t.after(async () => {
    for (const close of closers.reverse()) await close();
    rmSync(directory, { recursive: true, force: true });
  });
  return {
    dbPath,
    async server(options = {}) {
      const client = await createClient({ dbPath, ...options });
      closers.push(() => client.close());
      return client;
    },
    open() {
      const db = openClassroomDatabase(dbPath);
      closers.push(() => db.close());
      return db;
    },
  };
}

async function createClient(options) {
  const server = createClassroomServer(options);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port + '/api/';

  function fetchApi(role, path, body) {
    const headers = role ? { Authorization: 'Bearer classroom-' + role } : {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    return fetch(origin + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  async function request(role, path, body, status = 200) {
    const response = await fetchApi(role, path, body);
    const data = await response.json();
    assert.equal(response.status, status, path + ' ' + JSON.stringify(data));
    return data;
  }

  return {
    fetchApi,
    request,
    async close() {
      const closed = once(server, 'close');
      server.close();
      await closed;
    },
  };
}

async function withTrade(t, options = {}) {
  const client = await createClient({ dbPath: ':memory:', ...options });
  t.after(() => client.close());
  return client;
}

function writeFixture(dbPath, sql) {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(sql);
  } finally {
    db.close();
  }
}

function publish(request, data = {}) {
  return request(
    'seller',
    'quotes',
    { sourceSiteId: 'source-01', priceFenPerTon: 380_000, expiresAt: future(), ...data },
    201,
  );
}

function deposit(request, amountFen, paymentRef = 'classroom-payment-01') {
  return request('ops', 'deposits', { buyerId: 'buyer-01', paymentRef, amountFen }, 201);
}

function purchase(quoteId, data = {}) {
  return {
    quoteId,
    deliveryAddressId: 'address-01',
    quantityKg: 20_000,
    arrivalAt: future(),
    deliveredFenPerTon: 400_000,
    requestKey: 'classroom-purchase-01',
    ...data,
  };
}

async function account(request) {
  const buyer = (await request('buyer', 'bootstrap')).account;
  assert.deepEqual((await request('ops', 'bootstrap')).accounts[0], buyer);
  return [buyer.totalFen, buyer.reservedFen, buyer.availableFen];
}

async function order(request, { id }, role = 'buyer') {
  return (await request(role, 'orders')).orders.find((item) => item.id === id);
}

const action = (request, role, id, name, body = {}, status = 200) =>
  request(role, 'orders/' + id + '/' + name, body, status);

const delivery = (loadedKg = 20_000, unloadedKg = 19_900) => ({
  loadedKg,
  unloadedKg,
  loadedProof: proof,
  unloadedProof: proof,
});

test('报价按当前合同、站点与线路计算到站价，并在重启后保留', async (t) => {
  const fixture = databaseFixture(t);
  const { dbPath } = fixture;
  const first = await createClient({ dbPath });
  let id;
  try {
    const { request } = first;
    await request('ops', 'quotes', {}, 403);
    ({ id } = await publish(request));
    assert.ok(id);
    const [{ priceFenPerTon, freightFenPerTon, deliveredFenPerTon }] = (
      await request('buyer', 'quotes?deliveryAddressId=address-01')
    ).quotes;
    assert.deepEqual(
      [priceFenPerTon, freightFenPerTon, deliveredFenPerTon],
      [380_000, 20_000, 400_000],
    );
    assert.deepEqual((await request('buyer', 'quotes?deliveryAddressId=address-02')).quotes, []);
  } finally {
    await first.close();
  }

  const { request } = await fixture.server();
  assert.equal((await request('seller', 'quotes')).quotes[0].id, id);
  for (const change of [
    "UPDATE routes SET status='DISABLED' WHERE id='route-01'",
    "UPDATE routes SET status='ENABLED' WHERE id='route-01'; UPDATE source_sites SET status='DISABLED' WHERE id='source-01'",
    "UPDATE source_sites SET status='ENABLED' WHERE id='source-01'; UPDATE contracts SET status='SUSPENDED'",
    "UPDATE contracts SET status='ACTIVE'; UPDATE quotes SET expires_at='2000-01-01T00:00:00.000Z'",
  ]) {
    writeFixture(dbPath, change);
    assert.deepEqual((await request('buyer', 'quotes?deliveryAddressId=address-01')).quotes, []);
  }
});

test('运营重置交易练习记录并保留基础资料', async (t) => {
  const { request } = await withTrade(t);
  const quote = await publish(request);
  await deposit(request, 80_000_00, 'reset-payment');
  await request('buyer', 'orders', purchase(quote.id), 201);

  await request('buyer', 'trade-reset', {}, 403);
  await request('seller', 'trade-reset', {}, 403);
  await request('ops', 'trade-reset', {});
  await request('ops', 'trade-reset', {});

  assert.deepEqual((await request('seller', 'quotes')).quotes, []);
  assert.deepEqual((await request('buyer', 'orders')).orders, []);
  assert.deepEqual((await request('ops', 'ledger?paymentRef=reset-payment')).entries, []);
  assert.deepEqual(await account(request), [0, 0, 0]);
  const bootstrap = await request('buyer', 'bootstrap');
  assert.equal(bootstrap.contract.id, 'contract-01');
  assert.ok(bootstrap.deliveryAddresses.some(({ id }) => id === 'address-01'));
});

test('重复到账与丢失响应后的同笔下单重试都只影响账户一次', async (t) => {
  const { request, fetchApi } = await withTrade(t);
  const { id } = await publish(request);
  const payload = purchase(id);
  await request('buyer', 'orders', payload, 409);
  assert.deepEqual((await request('buyer', 'orders')).orders, []);
  assert.deepEqual(await account(request), [0, 0, 0]);
  const payment = {
    buyerId: 'buyer-01',
    paymentRef: 'duplicate-payment',
    amountFen: 16_000_000,
  };
  for (const reply of await Promise.all([
    fetchApi('ops', 'deposits', payment),
    fetchApi('ops', 'deposits', payment),
  ])) {
    assert.ok(reply.ok || reply.status === 409, await reply.text());
  }
  await request('ops', 'deposits', { ...payment, amountFen: 1 }, 409);
  const { entries } = await request('ops', 'ledger?paymentRef=duplicate-payment');
  assert.deepEqual(
    entries.map(({ kind, amountFen }) => [kind, amountFen]),
    [['DEPOSIT', 16_000_000]],
  );
  const first = await request('buyer', 'orders', payload, 201);
  const replay = await fetchApi('buyer', 'orders', payload);
  assert.ok(replay.ok);
  assert.equal((await replay.json()).id, first.id);
  assert.equal((await request('buyer', 'orders')).orders.length, 1);
  assert.deepEqual(await account(request), [16_000_000, 8_000_000, 8_000_000]);
  await request('buyer', 'orders', { ...payload, quantityKg: 19_900 }, 409);
});

test('并发下单不能超用余额，拒单仅释放本单且与接单互斥', async (t) => {
  const { request, fetchApi } = await withTrade(t);
  const quote = await publish(request);
  await deposit(request, 8_000_000);
  const responses = await Promise.all(
    ['concurrent-a', 'concurrent-b'].map((requestKey) =>
      fetchApi('buyer', 'orders', purchase(quote.id, { requestKey })),
    ),
  );
  assert.deepEqual(responses.map(({ status }) => status).sort(), [201, 409]);
  const { id } = await responses.find((response) => response.ok).json();
  assert.deepEqual(await account(request), [8_000_000, 8_000_000, 0]);
  const results = await Promise.all([
    fetchApi('seller', 'orders/' + id + '/reject', { reason: '当天无车' }),
    fetchApi('seller', 'orders/' + id + '/reject', { reason: '当天无车' }),
  ]);
  assert.ok(results.some(({ ok }) => ok));
  await action(request, 'seller', id, 'accept', {}, 409);
  assert.equal((await order(request, { id })).status, 'REJECTED');
  assert.deepEqual(await account(request), [8_000_000, 0, 8_000_000]);
  const { entries } = await request('ops', 'ledger?orderId=' + id);
  assert.deepEqual(entries.map(({ kind }) => kind).sort(), ['FREEZE', 'RELEASE']);

  const next = await request(
    'buyer',
    'orders',
    purchase(quote.id, { requestKey: 'race-accept-reject' }),
    201,
  );
  const competing = await Promise.all([
    fetchApi('seller', 'orders/' + next.id + '/accept', {}),
    fetchApi('seller', 'orders/' + next.id + '/reject', { reason: '无法配送' }),
  ]);
  assert.deepEqual(competing.map(({ status }) => status).sort(), [200, 409]);
  const accepted = competing[0].ok;
  assert.equal((await order(request, next)).status, accepted ? 'ACCEPTED' : 'REJECTED');
  assert.deepEqual(
    await account(request),
    accepted ? [8_000_000, 8_000_000, 0] : [8_000_000, 0, 8_000_000],
  );
});

test('错单退回后拒绝旧版确认，锁定价格和合同，补款后只结算一次', async (t) => {
  const fixture = databaseFixture(t);
  const { dbPath } = fixture;
  const { request, fetchApi } = await fixture.server();
  const quote = await publish(request);
  await deposit(request, 8_000_000);
  const { id } = await request('buyer', 'orders', purchase(quote.id), 201);
  writeFixture(
    dbPath,
    `
    UPDATE routes SET freight_fen_per_ton=10000 WHERE id='route-01';
    UPDATE contracts SET settlement_basis='UNLOADED_WEIGHT';
    INSERT INTO buyers VALUES ('buyer-other', '其他企业', 'APPROVED');
    INSERT INTO identities VALUES ('user-other', 'buyer', 'buyer-other', '其他买家', 'classroom-other');
    `,
  );
  await action(request, 'seller', id, 'accept');
  await action(request, 'seller', id, 'start');
  await action(request, 'seller', id, 'fulfill', delivery());
  const initial = await order(request, { id });
  assert.equal(initial.settlementKg, 20_000);
  assert.equal(initial.settlementFen, 8_000_000);
  const proofPath = 'orders/' + id + '/proofs/' + initial.version + '/loaded';
  const image = await fetchApi('buyer', proofPath);
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('content-type'), proof.type);
  assert.equal(Buffer.from(await image.arrayBuffer()).toString('base64'), proof.base64);
  assert.ok([403, 404].includes((await fetchApi('ops', proofPath)).status));
  assert.equal((await fetchApi('other', proofPath)).status, 404);
  assert.deepEqual((await request('other', 'orders')).orders, []);
  await action(request, 'seller', id, 'confirm', { version: initial.version }, 409);
  await action(request, 'buyer', id, 'return', { version: initial.version, reason: '磅单有误' });
  assert.deepEqual(await account(request), [8_000_000, 8_000_000, 0]);
  await action(request, 'seller', id, 'fulfill', delivery(20_100));
  await action(request, 'buyer', id, 'buyer-confirm', { version: initial.version }, 409);
  const revised = await order(request, { id });
  assert.equal(revised.settlementBasis, 'LOADED_WEIGHT');
  assert.equal(revised.settlementFen, 8_040_000);
  await action(request, 'buyer', id, 'buyer-confirm', { version: revised.version });
  await action(request, 'seller', id, 'confirm', { version: revised.version }, 409);
  const pending = await order(request, { id });
  assert.equal(pending.status, 'SELLER_CONFIRM');
  assert.equal(pending.shortfallFen, 40_000);
  assert.deepEqual(await account(request), [8_000_000, 8_000_000, 0]);
  await deposit(request, 40_000, 'supplement-01');
  const results = await Promise.all(
    [1, 2].map(() => fetchApi('seller', 'orders/' + id + '/confirm', { version: revised.version })),
  );
  assert.ok(results.some(({ ok }) => ok));
  assert.equal((await order(request, { id }, 'seller')).status, 'COMPLETE');
  assert.deepEqual(await account(request), [0, 0, 0]);
  const { entries } = await request('ops', 'ledger?orderId=' + id);
  assert.equal(entries.filter(({ kind }) => kind === 'FREEZE').length, 1);
  assert.deepEqual(
    entries.filter(({ kind }) => kind === 'DEBIT').map(({ amountFen }) => amountFen),
    [8_040_000],
  );
});

test('按卸结算仅扣实际金额，保留其他订单的冻结', async (t) => {
  const fixture = databaseFixture(t);
  const { dbPath } = fixture;
  const { request } = await fixture.server();
  writeFixture(dbPath, "UPDATE contracts SET settlement_basis='UNLOADED_WEIGHT'");
  const quote = await publish(request);
  await deposit(request, 16_000_000);
  const { id } = await request('buyer', 'orders', purchase(quote.id), 201);
  await request('buyer', 'orders', purchase(quote.id, { requestKey: 'other-purchase' }), 201);
  await action(request, 'seller', id, 'accept');
  await action(request, 'seller', id, 'start');
  await action(request, 'seller', id, 'fulfill', delivery());
  const { version, settlementFen } = await order(request, { id });
  assert.equal(settlementFen, 7_960_000);
  await action(request, 'buyer', id, 'buyer-confirm', { version });
  writeFixture(
    dbPath,
    `CREATE TRIGGER block_debit BEFORE INSERT ON trade_ledger WHEN NEW.kind='DEBIT'
     BEGIN SELECT RAISE(ABORT, 'simulated write failure'); END`,
  );
  const serverLog = t.mock.method(console, 'error', () => {});
  try {
    await action(request, 'seller', id, 'confirm', { version }, 500);
    assert.match(serverLog.mock.calls[0].arguments[0].message, /simulated write failure/);
  } finally {
    serverLog.mock.restore();
  }
  assert.equal((await order(request, { id })).status, 'SELLER_CONFIRM');
  assert.deepEqual(await account(request), [16_000_000, 16_000_000, 0]);
  const { entries } = await request('ops', 'ledger?orderId=' + id);
  assert.deepEqual(
    entries.map(({ kind }) => kind),
    ['FREEZE'],
  );
  writeFixture(dbPath, 'DROP TRIGGER block_debit');
  await action(request, 'seller', id, 'confirm', { version });
  assert.deepEqual(await account(request), [8_040_000, 8_000_000, 40_000]);
});

test('只读演示允许查询但拒绝交易写入', async (t) => {
  const { request } = await withTrade(t, { readOnly: true });
  assert.deepEqual((await request('seller', 'quotes')).quotes, []);
  assert.deepEqual((await request('buyer', 'orders')).orders, []);
  await request('seller', 'quotes', {}, 403);
  await request('ops', 'deposits', {}, 403);
  await request('ops', 'trade-reset', {}, 403);
  await request('buyer', 'orders', {}, 403);
  assert.deepEqual(await account(request), [0, 0, 0]);
});

test('v3 练习库升级保留既有账户和合同', (t) => {
  const fixture = databaseFixture(t);
  const { dbPath } = fixture;
  const legacy = new DatabaseSync(dbPath);
  try {
    for (const file of [
      'schema.sql',
      'migrations/002-location-directories.sql',
      'migrations/003-contract-settlement.sql',
    ]) {
      legacy.exec(readFileSync(new URL('../server/' + file, import.meta.url), 'utf8'));
    }
    legacy.exec(`
      INSERT INTO buyers VALUES ('buyer-01', 'v3 buyer', 'APPROVED');
      INSERT INTO sellers VALUES ('seller-01', 'v3 seller');
      INSERT INTO accounts VALUES ('account-01', 'buyer-01', 'ACTIVE', 9000000, 1000000);
      INSERT INTO contracts VALUES ('contract-01', 'buyer-01', 'seller-01', 'ACTIVE',
        '2099-12-31', 'UNLOADED_WEIGHT');
      PRAGMA user_version = 3;
    `);
  } finally {
    legacy.close();
  }
  const upgraded = fixture.open();
  assert.equal(upgraded.prepare('PRAGMA user_version').get().user_version, classroomSchemaVersion);
  assert.equal(upgraded.prepare('SELECT COUNT(*) AS n FROM quotes').get().n, 0);
  assert.deepEqual(
    { ...upgraded.prepare('SELECT total_fen, reserved_fen FROM accounts').get() },
    { total_fen: 9_000_000, reserved_fen: 1_000_000 },
  );
  assert.equal(
    upgraded.prepare('SELECT settlement_basis FROM contracts').get().settlement_basis,
    'UNLOADED_WEIGHT',
  );
});
