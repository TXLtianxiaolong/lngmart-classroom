import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';

import { openClassroomDatabase } from '../server/database.js';
import { createClassroomServer } from '../server/index.js';

async function withServer(dbPath, run) {
  const server = createClassroomServer({ dbPath });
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

async function withDatabaseFile(run) {
  const directory = await mkdtemp(join(tmpdir(), 'lngmart-classroom-test-'));
  try {
    await run(join(directory, 'classroom.sqlite'));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function bootstrap(origin, role) {
  const response = await fetch(`${origin}/api/bootstrap`, {
    headers: { Authorization: `Bearer classroom-${role}` },
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const data = await response.json();
  assert.equal(data.identity.role, role);
  assert.equal(data.scenario.plannedTons, 20);
  return data;
}

test('three roles query the same teaching scenario with role-specific fields', async () => {
  await withServer(':memory:', async (origin) => {
    const [buyer, seller, ops] = await Promise.all([
      bootstrap(origin, 'buyer'),
      bootstrap(origin, 'seller'),
      bootstrap(origin, 'ops'),
    ]);
    assert.equal(buyer.buyer.id, 'buyer-01');
    assert.equal(buyer.contract.status, 'ACTIVE');
    assert.equal(buyer.contract.settlementBasis, 'LOADED_WEIGHT');
    assert.equal(ops.buyers[0].settlementBasis, buyer.contract.settlementBasis);
    assert.ok(!JSON.stringify(seller).includes('settlementBasis'));
    assert.equal(buyer.deliveryAddresses[0].status, 'APPROVED');
    assert.equal(seller.sourceSites[0].id, 'source-01');
    assert.equal(seller.routes[0].deliveryAddressId, undefined);
    assert.equal(seller.routes[0].region.district, buyer.deliveryAddresses[0].district);
    assert.equal(seller.catalogWritable, true);
    assert.equal(buyer.catalogWritable, true);
    assert.equal(ops.catalogWritable, false);
    assert.equal(seller.routes[0].freightFenPerTon, 20_000);
    assert.equal(ops.buyers[0].id, buyer.buyer.id);
    assert.equal(ops.accounts[0].id, buyer.account.id);
    assert.equal(ops.accounts[0].totalFen, 0);
    assert.equal(ops.accounts[0].reservedFen, 0);
    assert.equal(ops.accounts[0].availableFen, 0);
    assert.equal(buyer.accounts, undefined);
    assert.equal(seller.account, undefined);
  });
});

test('buyer queries filter other companies, unapproved locations and requested roles', async () => {
  await withDatabaseFile(async (dbPath) => {
    const db = openClassroomDatabase(dbPath);
    try {
      db.exec(`
        INSERT INTO buyers (id, name, status) VALUES ('buyer-other', '另一课堂企业', 'APPROVED');
        INSERT INTO delivery_addresses (id, buyer_id, name, address, status) VALUES
          ('address-other', 'buyer-other', '另一企业收货地', '虚构路', 'APPROVED'),
          ('address-pending', 'buyer-01', '待审批收货地', '虚构路', 'PENDING');
      `);
    } finally {
      db.close();
    }

    await withServer(dbPath, async (origin) => {
      const response = await fetch(`${origin}/api/bootstrap?role=ops`, {
        headers: { Authorization: 'Bearer classroom-buyer' },
      });
      assert.equal(response.status, 200);
      const buyer = await response.json();
      assert.equal(buyer.identity.role, 'buyer');
      assert.deepEqual(
        buyer.deliveryAddresses.map((address) => address.id),
        ['address-01', 'address-02', 'address-03'],
      );
      assert.equal(buyer.accounts, undefined);
    });
  });
});

test('known endpoints enforce the read-only contract and hide local data files', async () => {
  await withServer(':memory:', async (origin) => {
    const health = await fetch(`${origin}/api/health`);
    assert.deepEqual(await health.json(), { status: 'ok' });
    const unauthenticated = await fetch(`${origin}/api/bootstrap`);
    assert.equal(unauthenticated.status, 401);
    assert.equal((await unauthenticated.json()).error.code, 'UNAUTHORIZED');

    const write = await fetch(`${origin}/api/bootstrap`, { method: 'POST' });
    assert.equal(write.status, 405);
    assert.equal(write.headers.get('allow'), 'GET');

    for (const path of [
      '/data/classroom.sqlite',
      '/server/seed.json',
      '/server/catalog.js',
      '/miniapp/config.js',
      '/miniapp/app.json',
      '/miniapp/project.private.config.json',
      '/miniapp/pages/order-create/index.wxml',
      '/miniapp/pages/order-detail/index.wxml',
      '/assets/seed.json',
      '/node_modules/leaflet/package.json',
    ]) {
      const unknown = await fetch(origin + path);
      assert.equal(unknown.status, 404, path);
      assert.equal((await unknown.json()).error.code, 'NOT_FOUND');
    }
  });
});

test('a new database is seeded once and existing account balances survive a restart', async () => {
  await withDatabaseFile(async (dbPath) => {
    await withServer(dbPath, async (origin) => {
      const buyer = await bootstrap(origin, 'buyer');
      assert.equal(buyer.account.totalFen, 0);
    });

    const writer = new DatabaseSync(dbPath);
    try {
      // Simulate the balances a student exercise will write.
      writer
        .prepare('UPDATE accounts SET total_fen = ?, reserved_fen = ? WHERE id = ?')
        .run(10_000_000, 8_000_000, 'account-01');
    } finally {
      writer.close();
    }

    await withServer(dbPath, async (origin) => {
      const buyer = await bootstrap(origin, 'buyer');
      const ops = await bootstrap(origin, 'ops');
      assert.equal(buyer.account.totalFen, 10_000_000);
      assert.equal(buyer.account.reservedFen, 8_000_000);
      assert.equal(buyer.account.availableFen, 2_000_000);
      assert.deepEqual(buyer.account, ops.accounts[0]);
      assert.equal(ops.accounts.length, 1);
    });
  });
});

test('the local server serves the web entry, scripts, and shared theme', async () => {
  await withServer(':memory:', async (origin) => {
    for (const [path, contentType] of [
      ['/', /text\/html/],
      ['/setup/', /text\/html/],
      ['/setup', /text\/html/],
      ['/setup.js', /javascript/],
      ['/catalog.css', /text\/css/],
      ['/features/catalog-editor.js', /javascript/],
      ['/buyer/', /text\/html/],
      ['/buyer', /text\/html/],
      ['/buyer/?page=quotes', /text\/html/],
      ['/buyer/?page=orders', /text\/html/],
      ['/buyer/?page=address-detail&id=address-01', /text\/html/],
      ['/buyer/app.js', /javascript/],
      ['/buyer/profile.js', /javascript/],
      ['/buyer/styles.css', /text\/css/],
      ['/?page=sources', /text\/html/],
      ['/?page=routes', /text\/html/],
      ['/?page=source-detail&id=source-01', /text\/html/],
      ['/?page=route-detail&id=route-01', /text\/html/],
      ['/app.js', /javascript/],
      ['/icons.js', /javascript/],
      ['/assets/terminal.png', /image\/png/],
      ['/assets/brand.svg', /image\/svg\+xml/],
      ['/directory.css', /text\/css/],
      ['/ui.js', /javascript/],
      ['/trade.css', /text\/css/],
      ['/features/trade-buyer.js', /javascript/],
      ['/features/trade-client.js', /javascript/],
      ['/features/trade-orders.js', /javascript/],
      ['/features/trade-pages.js', /javascript/],
      ['/features/trade-ui.js', /javascript/],
      ['/features/trade-values.js', /javascript/],
      ['/location-map.js', /javascript/],
      ['/location-map.css', /text\/css/],
      ['/vendor/leaflet.js', /javascript/],
      ['/vendor/leaflet.css', /text\/css/],
      ['/features/location-display.js', /javascript/],
      ['/features/sources.js', /javascript/],
      ['/features/routes.js', /javascript/],
      ['/features/ops-accounts.js', /javascript/],
      ['/styles.css', /text\/css/],
      ['/tokens.css', /text\/css/],
    ]) {
      const response = await fetch(origin + path);
      assert.equal(response.status, 200, path);
      assert.match(response.headers.get('content-type'), contentType);
      assert.ok((await response.text()).length > 0, path);
    }
  });
});

test('交易菜单保留原地址，业务查询只返回当前角色可见的真实初始空集', async () => {
  await withServer(':memory:', async (origin) => {
    for (const page of ['seller-quotes', 'seller-orders', 'ops-deposits', 'ops-ledger']) {
      const entry = await fetch(origin + '/?page=' + page);
      assert.equal(entry.status, 200, page);
      assert.match(await entry.text(), /id="workspace-menu"/);
    }
    for (const [role, path] of [
      ['seller', '/api/quotes'],
      ['buyer', '/api/quotes?deliveryAddressId=address-01'],
      ['seller', '/api/orders'],
      ['buyer', '/api/orders'],
      ['ops', '/api/ledger'],
    ]) {
      const response = await fetch(origin + path, {
        headers: { Authorization: `Bearer classroom-${role}` },
      });
      assert.equal(response.status, 200, path);
      const payload = await response.json();
      assert.ok(payload && typeof payload === 'object');
      const collection = Object.values(payload).find(Array.isArray);
      assert.deepEqual(collection, [], path);
    }
  });
});

test('未纳入课堂范围的交易动作不可访问，非法写入不改变余额', async () => {
  await withServer(':memory:', async (origin) => {
    const writeEndpoints = [
      ['seller', '/api/orders/classroom-order/confirm'],
      ['seller', '/api/orders/classroom-order/fulfill'],
      ['buyer', '/api/orders/classroom-order/cancel'],
      ['seller', '/api/orders/classroom-order/start'],
    ];

    for (const [role, path] of writeEndpoints) {
      const response = await fetch(origin + path, {
        method: 'POST',
        headers: { Authorization: `Bearer classroom-${role}` },
      });
      assert.equal(response.status, 404, path);
      assert.equal((await response.json()).error.code, 'NOT_FOUND');
    }
    for (const [role, path] of [
      ['seller', '/api/quotes'],
      ['ops', '/api/deposits'],
      ['buyer', '/api/orders'],
    ]) {
      const response = await fetch(origin + path, {
        method: 'POST',
        headers: {
          Authorization: `Bearer classroom-${role}`,
          'Content-Type': 'application/json',
        },
        body: '{}',
      });
      assert.equal(response.status, 400, path);
      assert.ok((await response.json()).error.code);
    }
    const ops = await bootstrap(origin, 'ops');
    assert.equal(ops.accounts[0].totalFen, 0);
    assert.equal(ops.accounts[0].reservedFen, 0);
  });
});
