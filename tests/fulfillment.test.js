import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';

import { classroomSchemaVersion, openClassroomDatabase } from '../server/database.js';
import { addLocationDirectories } from '../server/migrations/002-location-directories.js';
import {
  OrderError,
  acceptOrder,
  createOrder,
  fulfillOrder,
  readOrders,
  startOrderFulfillment,
} from '../server/orders.js';

const FUTURE_ARRIVAL = '2099-06-15T08:00:00.000Z';
const FUTURE_VALID_UNTIL = '2099-12-30T15:59:00.000Z';

async function withDatabaseFile(run) {
  const directory = await mkdtemp(join(tmpdir(), 'lngmart-fulfillment-test-'));
  try {
    await run(join(directory, 'classroom.sqlite'));
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

function sendJson(response, status, payload, headers = {}) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  response.end(JSON.stringify(payload));
}

function createFulfillmentTestServer({ dbPath = ':memory:', readOnly = false } = {}) {
  const db = openClassroomDatabase(dbPath);
  const server = createServer((request, response) => {
    const path = request.url?.split('?', 1)[0] || '';
    (async () => {
      try {
        if (path === '/api/orders') {
          if (request.method === 'GET') {
            return sendJson(response, 200, readOrders(db, request));
          }
          if (request.method === 'POST') {
            const { created, order, account } = await createOrder(db, request, { readOnly });
            return sendJson(response, created ? 201 : 200, { order, account });
          }
          return sendJson(
            response,
            405,
            { error: { code: 'METHOD_NOT_ALLOWED', message: '此地址只支持 GET 或 POST。' } },
            { Allow: 'GET, POST' },
          );
        }

        const actionMatch = /^\/api\/orders\/([^/]+)\/(accept|start|fulfill)$/.exec(path);
        if (actionMatch) {
          if (request.method !== 'POST') {
            return sendJson(
              response,
              405,
              { error: { code: 'METHOD_NOT_ALLOWED', message: '此地址只支持 POST。' } },
              { Allow: 'POST' },
            );
          }
          const orderId = decodeURIComponent(actionMatch[1]);
          const action = actionMatch[2];
          if (action === 'accept') {
            return sendJson(response, 200, await acceptOrder(db, request, orderId, { readOnly }));
          }
          if (action === 'start') {
            return sendJson(
              response,
              200,
              await startOrderFulfillment(db, request, orderId, { readOnly }),
            );
          }
          return sendJson(response, 200, await fulfillOrder(db, request, orderId, { readOnly }));
        }

        return sendJson(response, 404, { error: { code: 'NOT_FOUND', message: '未找到路由。' } });
      } catch (error) {
        if (!(error instanceof OrderError)) throw error;
        return sendJson(
          response,
          error.status,
          { error: { code: error.code, message: error.message } },
          error.headers,
        );
      }
    })().catch((error) => {
      if (response.headersSent) {
        response.destroy();
      } else {
        sendJson(response, 500, {
          error: { code: 'INTERNAL_ERROR', message: String(error?.message || error) },
        });
      }
    });
  });
  server.once('close', () => db.close());
  return { server, db };
}

async function withServer(options, run) {
  const { server, db } = createFulfillmentTestServer(options);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    await run(origin, db);
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
}

function seedActiveQuote(
  db,
  {
    id = 'quote-test-01',
    code = 'QTE-001',
    sellerId = 'seller-01',
    sourceSiteId = 'source-01',
    exFactoryFenPerTon = 480_000,
    validUntil = FUTURE_VALID_UNTIL,
    status = 'ACTIVE',
    createdAt = '2026-12-26T00:00:00.000Z',
  } = {},
) {
  db.prepare(
    `
    INSERT INTO quotes (
      id, code, seller_id, source_site_id, ex_factory_fen_per_ton,
      valid_until, status, created_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `,
  ).run(id, code, sellerId, sourceSiteId, exFactoryFenPerTon, validUntil, status, createdAt);
}

async function createPendingOrder(origin, db, { settlementBasis = 'LOADED_WEIGHT' } = {}) {
  db.prepare('UPDATE accounts SET total_fen = 30000000, reserved_fen = 0 WHERE id = ?').run(
    'account-01',
  );
  db.prepare('UPDATE contracts SET settlement_basis = ? WHERE id = ?').run(
    settlementBasis,
    'contract-01',
  );
  const existingQuote = db.prepare('SELECT id FROM quotes WHERE id = ?').get('quote-test-01');
  if (!existingQuote) {
    seedActiveQuote(db, {
      id: 'quote-test-01',
      code: 'QTE-001',
      sourceSiteId: 'source-01',
      exFactoryFenPerTon: 480_000,
    });
  }
  const res = await fetch(`${origin}/api/orders`, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer classroom-buyer',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      quoteId: 'quote-test-01',
      deliveryAddressId: 'address-01',
      plannedTons: 20,
      requiredArrivalAt: FUTURE_ARRIVAL,
    }),
  });
  assert.equal(res.status, 201);
  return (await res.json()).order;
}

async function postAction(
  origin,
  orderId,
  action,
  { token = 'classroom-seller', body, contentType, omitContentType = false } = {},
) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let payload;
  if (body !== undefined) {
    if (typeof body === 'string') {
      payload = body;
      if (!omitContentType) headers['Content-Type'] = contentType ?? 'application/json';
    } else {
      payload = JSON.stringify(body);
      if (!omitContentType) headers['Content-Type'] = contentType ?? 'application/json';
    }
  } else if (contentType) {
    headers['Content-Type'] = contentType;
  }
  return fetch(`${origin}/api/orders/${encodeURIComponent(orderId)}/${action}`, {
    method: 'POST',
    headers,
    body: payload,
  });
}

async function createV6Database(dbPath) {
  const seed = JSON.parse(await readFile(new URL('../server/seed.json', import.meta.url), 'utf8'));
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('PRAGMA foreign_keys = ON');
    db.exec(await readFile(new URL('../server/schema.sql', import.meta.url), 'utf8'));
    db.prepare('INSERT INTO buyers (id, name, status) VALUES (?, ?, ?)').run(
      seed.buyer.id,
      seed.buyer.name,
      seed.buyer.status,
    );
    db.prepare('INSERT INTO sellers (id, name) VALUES (?, ?)').run(
      seed.seller.id,
      seed.seller.name,
    );
    db.prepare('INSERT INTO ops_organizations (id, name) VALUES (?, ?)').run(
      seed.ops.id,
      seed.ops.name,
    );
    const insertIdentity = db.prepare(
      'INSERT INTO identities (id, role, subject_id, display_name, token) VALUES (?, ?, ?, ?, ?)',
    );
    for (const identity of seed.identities) {
      insertIdentity.run(
        identity.id,
        identity.role,
        identity.subjectId,
        identity.displayName,
        identity.token,
      );
    }
    db.prepare(
      'INSERT INTO contracts (id, buyer_id, seller_id, status, expires_at) VALUES (?, ?, ?, ?, ?)',
    ).run(
      seed.contract.id,
      seed.contract.buyerId,
      seed.contract.sellerId,
      seed.contract.status,
      seed.contract.expiresAt,
    );
    db.prepare(
      'INSERT INTO accounts (id, buyer_id, status, total_fen, reserved_fen) VALUES (?, ?, ?, ?, ?)',
    ).run(seed.account.id, seed.account.buyerId, seed.account.status, 15_000_000, 10_000_000);
    addLocationDirectories(db, seed, { fresh: true });
    db.exec(
      await readFile(
        new URL('../server/migrations/003-contract-settlement.sql', import.meta.url),
        'utf8',
      ),
    );
    db.prepare('UPDATE contracts SET settlement_basis = ? WHERE id = ?').run(
      seed.contract.settlementBasis,
      seed.contract.id,
    );
    db.exec(
      await readFile(new URL('../server/migrations/004-quotes.sql', import.meta.url), 'utf8'),
    );
    db.exec(
      await readFile(
        new URL('../server/migrations/005-deposits-ledger.sql', import.meta.url),
        'utf8',
      ),
    );
    db.exec(
      await readFile(new URL('../server/migrations/006-orders.sql', import.meta.url), 'utf8'),
    );
    seedActiveQuote(db, { id: 'quote-v6-01', code: 'QTE-001' });
    db.prepare(
      `
      INSERT INTO deposits (id, buyer_id, account_id, payment_no, amount_fen, recorded_by, created_at)
      VALUES ('dep-v6-01', 'buyer-01', 'account-01', 'PAY-V6-001', 15000000, 'user-ops', '2026-12-25T00:00:00.000Z')
    `,
    ).run();
    db.prepare(
      `
      INSERT INTO orders (
        id, order_no, buyer_id, seller_id, account_id, contract_id, quote_id,
        source_site_id, delivery_address_id, route_id, settlement_basis,
        ex_factory_fen_per_ton, freight_fen_per_ton, delivered_fen_per_ton,
        planned_tons_hundredths, estimated_fen, frozen_fen, required_arrival_at,
        status, idempotency_key, created_by, created_at
      )
      VALUES (
        'order-v6-01', 'ORD-001', 'buyer-01', 'seller-01', 'account-01', 'contract-01', 'quote-v6-01',
        'source-01', 'address-01', 'route-01', 'LOADED_WEIGHT',
        480000, 20000, 500000, 2000, 10000000, 10000000, ?,
        'PENDING_ACCEPTANCE', NULL, 'user-buyer', '2026-12-26T01:00:00.000Z'
      )
    `,
    ).run(FUTURE_ARRIVAL);
    db.prepare(
      `
      INSERT INTO ledger_entries (
        id, account_id, buyer_id, entry_type, reference_type, reference_id, reference_no,
        amount_fen, balance_total_fen, balance_reserved_fen, created_by, created_at
      )
      VALUES
        ('led-v6-01', 'account-01', 'buyer-01', 'DEPOSIT', 'DEPOSIT', 'dep-v6-01', 'PAY-V6-001',
         15000000, 15000000, 0, 'user-ops', '2026-12-25T00:00:00.000Z'),
        ('led-v6-02', 'account-01', 'buyer-01', 'FREEZE', 'ORDER', 'order-v6-01', 'ORD-001',
         10000000, 15000000, 10000000, 'user-buyer', '2026-12-26T01:00:00.000Z')
    `,
    ).run();
    db.exec('PRAGMA user_version = 6');
  } finally {
    db.close();
  }
}

test('fresh database initializes the current schema with fulfillment columns and CHECK constraints', () => {
  const db = openClassroomDatabase(':memory:');
  try {
    const { user_version: version } = db.prepare('PRAGMA user_version').get();
    assert.equal(version, classroomSchemaVersion);

    const columns = db
      .prepare('PRAGMA table_info(orders)')
      .all()
      .map((column) => column.name);
    for (const expectedColumn of [
      'accepted_at',
      'started_at',
      'fulfilled_at',
      'loaded_tons_hundredths',
      'unloaded_tons_hundredths',
      'settlement_tons_hundredths',
      'settlement_fen',
      'loading_voucher_no',
      'unloading_voucher_no',
      'vehicle_plate',
      'seal_no',
      'fulfillment_note',
    ]) {
      assert.ok(columns.includes(expectedColumn), `missing column ${expectedColumn}`);
    }

    seedActiveQuote(db);
    db.prepare(
      `
      INSERT INTO orders (
        id, order_no, buyer_id, seller_id, account_id, contract_id, quote_id,
        source_site_id, delivery_address_id, route_id, settlement_basis,
        ex_factory_fen_per_ton, freight_fen_per_ton, delivered_fen_per_ton,
        planned_tons_hundredths, estimated_fen, frozen_fen, required_arrival_at,
        status, idempotency_key, created_by, created_at
      )
      VALUES (
        'ord-check-01', 'ORD-001', 'buyer-01', 'seller-01', 'account-01', 'contract-01', 'quote-test-01',
        'source-01', 'address-01', 'route-01', 'LOADED_WEIGHT',
        480000, 20000, 500000, 2000, 10000000, 10000000, ?,
        'PENDING_ACCEPTANCE', NULL, 'user-buyer', '2026-12-26T00:00:00.000Z'
      )
    `,
    ).run(FUTURE_ARRIVAL);

    assert.throws(() => {
      db.prepare('UPDATE orders SET loaded_tons_hundredths = 9 WHERE id = ?').run('ord-check-01');
    });
    assert.throws(() => {
      db.prepare('UPDATE orders SET unloaded_tons_hundredths = 50001 WHERE id = ?').run(
        'ord-check-01',
      );
    });
    assert.throws(() => {
      db.prepare('UPDATE orders SET settlement_tons_hundredths = 0 WHERE id = ?').run(
        'ord-check-01',
      );
    });
    assert.throws(() => {
      db.prepare('UPDATE orders SET settlement_fen = 0 WHERE id = ?').run('ord-check-01');
    });
  } finally {
    db.close();
  }
});

test('existing v6 classroom database upgrades losslessly to the current schema preserving ORD-001, balances, and ledger, and supports fulfillment immediately', async () => {
  await withDatabaseFile(async (dbPath) => {
    await createV6Database(dbPath);
    await withServer({ dbPath }, async (origin, db) => {
      const { user_version: version } = db.prepare('PRAGMA user_version').get();
      assert.equal(version, classroomSchemaVersion);

      const account = db
        .prepare('SELECT total_fen, reserved_fen FROM accounts WHERE id = ?')
        .get('account-01');
      assert.equal(account.total_fen, 15_000_000);
      assert.equal(account.reserved_fen, 10_000_000);
      assert.equal(db.prepare('SELECT COUNT(*) AS count FROM quotes').get().count, 1);
      assert.equal(db.prepare('SELECT COUNT(*) AS count FROM deposits').get().count, 1);
      assert.equal(db.prepare('SELECT COUNT(*) AS count FROM ledger_entries').get().count, 2);

      const listRes = await fetch(`${origin}/api/orders`, {
        headers: { Authorization: 'Bearer classroom-seller' },
      });
      assert.equal(listRes.status, 200);
      const { orders } = await listRes.json();
      assert.equal(orders.length, 1);
      assert.equal(orders[0].id, 'order-v6-01');
      assert.equal(orders[0].orderNo, 'ORD-001');
      assert.equal(orders[0].status, 'PENDING_ACCEPTANCE');
      assert.equal(orders[0].acceptedAt, null);
      assert.equal(orders[0].settlementFen, null);

      const acceptRes = await postAction(origin, 'order-v6-01', 'accept');
      assert.equal(acceptRes.status, 200);
      const accepted = (await acceptRes.json()).order;
      assert.equal(accepted.status, 'ACCEPTED');
      assert.ok(Date.parse(accepted.acceptedAt) > 0);
    });
  });
});

test('full fulfillment lifecycle under LOADED_WEIGHT calculates settlement, preserves balances and ledger, and persists across reopen', async () => {
  await withDatabaseFile(async (dbPath) => {
    let fulfilledOrder;

    await withServer({ dbPath }, async (origin, db) => {
      const created = await createPendingOrder(origin, db, { settlementBasis: 'LOADED_WEIGHT' });
      assert.equal(created.status, 'PENDING_ACCEPTANCE');
      assert.equal(created.acceptedAt, null);
      assert.equal(created.startedAt, null);
      assert.equal(created.fulfilledAt, null);
      assert.equal(created.loadedTons, null);
      assert.equal(created.unloadedTons, null);
      assert.equal(created.settlementTons, null);
      assert.equal(created.settlementFen, null);
      assert.equal(created.loadingVoucherNo, null);
      assert.equal(created.unloadingVoucherNo, null);
      assert.equal(created.vehiclePlate, null);
      assert.equal(created.sealNo, null);
      assert.equal(created.fulfillmentNote, null);

      const accountBefore = db
        .prepare('SELECT total_fen, reserved_fen FROM accounts WHERE id = ?')
        .get('account-01');
      const ledgerBefore = db.prepare('SELECT * FROM ledger_entries ORDER BY id').all();

      // Step 1: accept (empty body)
      const acceptRes = await postAction(origin, created.id, 'accept');
      assert.equal(acceptRes.status, 200);
      const accepted = (await acceptRes.json()).order;
      assert.equal(accepted.status, 'ACCEPTED');
      assert.ok(Date.parse(accepted.acceptedAt) > 0);
      assert.equal(accepted.startedAt, null);
      assert.equal(accepted.fulfilledAt, null);

      // Step 2: start with optional vehiclePlate & sealNo
      const startRes = await postAction(origin, created.id, 'start', {
        body: { vehiclePlate: '  苏E·88888  ', sealNo: '  SL-20261226-01  ' },
      });
      assert.equal(startRes.status, 200);
      const started = (await startRes.json()).order;
      assert.equal(started.status, 'IN_FULFILLMENT');
      assert.equal(started.acceptedAt, accepted.acceptedAt);
      assert.ok(Date.parse(started.startedAt) > 0);
      assert.equal(started.vehiclePlate, '苏E·88888');
      assert.equal(started.sealNo, 'SL-20261226-01');

      // Step 3: fulfill (20 tons loaded / 19.9 tons unloaded; omit vehiclePlate & sealNo to preserve)
      const fulfillRes = await postAction(origin, created.id, 'fulfill', {
        body: {
          loadedTons: 20,
          unloadedTons: 19.9,
          loadingVoucherNo: ' LD-20261226-01 ',
          unloadingVoucherNo: ' UL-20261226-01 ',
          fulfillmentNote: ' 正常卸车，铅封完好 ',
        },
      });
      assert.equal(fulfillRes.status, 200);
      fulfilledOrder = (await fulfillRes.json()).order;

      assert.equal(fulfilledOrder.status, 'PENDING_BUYER_CONFIRM');
      assert.equal(fulfilledOrder.acceptedAt, accepted.acceptedAt);
      assert.equal(fulfilledOrder.startedAt, started.startedAt);
      assert.ok(Date.parse(fulfilledOrder.fulfilledAt) > 0);
      assert.equal(fulfilledOrder.loadedTons, 20);
      assert.equal(fulfilledOrder.loadedTonsHundredths, 2000);
      assert.equal(fulfilledOrder.unloadedTons, 19.9);
      assert.equal(fulfilledOrder.unloadedTonsHundredths, 1990);
      assert.equal(fulfilledOrder.settlementBasis, 'LOADED_WEIGHT');
      assert.equal(fulfilledOrder.settlementTons, 20);
      assert.equal(fulfilledOrder.settlementTonsHundredths, 2000);
      assert.equal(fulfilledOrder.settlementFen, 10_000_000);
      assert.equal(fulfilledOrder.loadingVoucherNo, 'LD-20261226-01');
      assert.equal(fulfilledOrder.unloadingVoucherNo, 'UL-20261226-01');
      assert.equal(fulfilledOrder.vehiclePlate, '苏E·88888');
      assert.equal(fulfilledOrder.sealNo, 'SL-20261226-01');
      assert.equal(fulfilledOrder.fulfillmentNote, '正常卸车，铅封完好');

      // Account balances & ledger entries MUST NOT change
      const accountAfter = db
        .prepare('SELECT total_fen, reserved_fen FROM accounts WHERE id = ?')
        .get('account-01');
      const ledgerAfter = db.prepare('SELECT * FROM ledger_entries ORDER BY id').all();
      assert.deepEqual(accountAfter, accountBefore);
      assert.deepEqual(ledgerAfter, ledgerBefore);

      // Both buyer and seller GET /api/orders return identical fulfilled order
      const buyerRes = await fetch(`${origin}/api/orders`, {
        headers: { Authorization: 'Bearer classroom-buyer' },
      });
      assert.equal(buyerRes.status, 200);
      assert.deepEqual((await buyerRes.json()).orders, [fulfilledOrder]);

      const sellerRes = await fetch(`${origin}/api/orders`, {
        headers: { Authorization: 'Bearer classroom-seller' },
      });
      assert.equal(sellerRes.status, 200);
      assert.deepEqual((await sellerRes.json()).orders, [fulfilledOrder]);
    });

    // Reopen database and verify complete persistence
    await withServer({ dbPath }, async (origin) => {
      const buyerRes = await fetch(`${origin}/api/orders`, {
        headers: { Authorization: 'Bearer classroom-buyer' },
      });
      assert.equal(buyerRes.status, 200);
      assert.deepEqual((await buyerRes.json()).orders, [fulfilledOrder]);
    });
  });
});

test('UNLOADED_WEIGHT contract settles by unloadedTons and allows clearing optional vehiclePlate/sealNo with empty string', async () => {
  await withServer({ dbPath: ':memory:' }, async (origin, db) => {
    const order = await createPendingOrder(origin, db, { settlementBasis: 'UNLOADED_WEIGHT' });

    const acceptRes = await postAction(origin, order.id, 'accept', { body: {} });
    assert.equal(acceptRes.status, 200);

    const startRes = await postAction(origin, order.id, 'start', {
      body: { vehiclePlate: '沪A·12345', sealNo: 'SEAL-001' },
    });
    assert.equal(startRes.status, 200);

    const accountBefore = db
      .prepare('SELECT total_fen, reserved_fen FROM accounts WHERE id = ?')
      .get('account-01');
    const ledgerCountBefore = db
      .prepare('SELECT COUNT(*) AS count FROM ledger_entries')
      .get().count;

    const fulfillRes = await postAction(origin, order.id, 'fulfill', {
      body: {
        loadedTons: '20.00',
        unloadedTons: '19.90',
        loadingVoucherNo: 'LD-002',
        unloadingVoucherNo: 'UL-002',
        vehiclePlate: '',
        sealNo: '   ',
      },
    });
    assert.equal(fulfillRes.status, 200);
    const fulfilled = (await fulfillRes.json()).order;
    assert.equal(fulfilled.status, 'PENDING_BUYER_CONFIRM');
    assert.equal(fulfilled.settlementBasis, 'UNLOADED_WEIGHT');
    assert.equal(fulfilled.loadedTons, 20);
    assert.equal(fulfilled.unloadedTons, 19.9);
    assert.equal(fulfilled.settlementTons, 19.9);
    assert.equal(fulfilled.settlementTonsHundredths, 1990);
    assert.equal(fulfilled.settlementFen, 9_950_000);
    assert.equal(fulfilled.vehiclePlate, null);
    assert.equal(fulfilled.sealNo, null);

    const accountAfter = db
      .prepare('SELECT total_fen, reserved_fen FROM accounts WHERE id = ?')
      .get('account-01');
    assert.deepEqual(accountAfter, accountBefore);
    assert.equal(
      db.prepare('SELECT COUNT(*) AS count FROM ledger_entries').get().count,
      ledgerCountBefore,
    );
  });
});

test('order without contract settlementBasis returns 409 CONFLICT on fulfill and keeps status IN_FULFILLMENT', async () => {
  await withServer({ dbPath: ':memory:' }, async (origin, db) => {
    const order = await createPendingOrder(origin, db, { settlementBasis: null });
    assert.equal((await postAction(origin, order.id, 'accept')).status, 200);
    assert.equal((await postAction(origin, order.id, 'start')).status, 200);

    const fulfillRes = await postAction(origin, order.id, 'fulfill', {
      body: {
        loadedTons: 20,
        unloadedTons: 19.9,
        loadingVoucherNo: 'LD-003',
        unloadingVoucherNo: 'UL-003',
      },
    });
    assert.equal(fulfillRes.status, 409);
    const payload = await fulfillRes.json();
    assert.equal(payload.error.code, 'CONFLICT');

    const row = db
      .prepare('SELECT status, fulfilled_at, settlement_fen FROM orders WHERE id = ?')
      .get(order.id);
    assert.equal(row.status, 'IN_FULFILLMENT');
    assert.equal(row.fulfilled_at, null);
    assert.equal(row.settlement_fen, null);
  });
});

test('fulfillment endpoints enforce auth, roles, read-only mode, ownership, state transitions, and input validation', async () => {
  await withDatabaseFile(async (dbPath) => {
    let orderId;

    await withServer({ dbPath }, async (origin, db) => {
      db.exec(`
        INSERT INTO sellers (id, name) VALUES ('seller-02', '课堂卖家 B');
        INSERT INTO identities (id, role, subject_id, display_name, token)
        VALUES ('user-seller-02', 'seller', 'seller-02', '销售同学 B', 'classroom-seller-2');
      `);
      const order = await createPendingOrder(origin, db, { settlementBasis: 'LOADED_WEIGHT' });
      orderId = order.id;

      const validFulfillBody = {
        loadedTons: 20,
        unloadedTons: 19.9,
        loadingVoucherNo: 'LD-100',
        unloadingVoucherNo: 'UL-100',
      };

      // Unauthenticated -> 401
      for (const [action, body] of [
        ['accept', undefined],
        ['start', undefined],
        ['fulfill', validFulfillBody],
      ]) {
        const res = await postAction(origin, orderId, action, { token: null, body });
        assert.equal(res.status, 401, action);
        assert.equal(res.headers.get('www-authenticate'), 'Bearer');
      }

      // Buyer & ops roles -> 403 FORBIDDEN
      for (const token of ['classroom-buyer', 'classroom-ops']) {
        for (const [action, body] of [
          ['accept', undefined],
          ['start', undefined],
          ['fulfill', validFulfillBody],
        ]) {
          const res = await postAction(origin, orderId, action, { token, body });
          assert.equal(res.status, 403, `${token} ${action}`);
          assert.equal((await res.json()).error.code, 'FORBIDDEN');
        }
      }

      // Non-existent order & another seller's order -> 404 NOT_FOUND
      for (const [targetId, token] of [
        ['order-does-not-exist', 'classroom-seller'],
        [orderId, 'classroom-seller-2'],
      ]) {
        for (const [action, body] of [
          ['accept', undefined],
          ['start', undefined],
          ['fulfill', validFulfillBody],
        ]) {
          const res = await postAction(origin, targetId, action, { token, body });
          assert.equal(res.status, 404, `${targetId} ${token} ${action}`);
          assert.equal((await res.json()).error.code, 'NOT_FOUND');
        }
      }

      // Skipping steps from PENDING_ACCEPTANCE -> 409 CONFLICT
      for (const [action, body] of [
        ['start', undefined],
        ['fulfill', validFulfillBody],
      ]) {
        const res = await postAction(origin, orderId, action, { body });
        assert.equal(res.status, 409, `skip to ${action}`);
        assert.equal((await res.json()).error.code, 'CONFLICT');
      }

      // accept validation: non-JSON non-empty -> 415; unknown field -> 400; malformed JSON -> 400
      const acceptBadType = await postAction(origin, orderId, 'accept', {
        body: 'hello',
        contentType: 'text/plain',
      });
      assert.equal(acceptBadType.status, 415);

      const acceptUnknownField = await postAction(origin, orderId, 'accept', {
        body: { extra: true },
      });
      assert.equal(acceptUnknownField.status, 400);
      assert.equal((await acceptUnknownField.json()).error.code, 'INVALID_INPUT');

      const acceptBadJson = await postAction(origin, orderId, 'accept', {
        body: '{invalid',
        contentType: 'application/json',
      });
      assert.equal(acceptBadJson.status, 400);
      assert.equal((await acceptBadJson.json()).error.code, 'INVALID_INPUT');

      // Valid accept -> ACCEPTED
      assert.equal((await postAction(origin, orderId, 'accept')).status, 200);

      // Duplicate accept & direct fulfill from ACCEPTED -> 409 CONFLICT
      assert.equal((await postAction(origin, orderId, 'accept')).status, 409);
      assert.equal(
        (await postAction(origin, orderId, 'fulfill', { body: validFulfillBody })).status,
        409,
      );

      // start validation: non-JSON non-empty -> 415; unknown field / non-string / control char / too long -> 400
      assert.equal(
        (
          await postAction(origin, orderId, 'start', {
            body: 'plain',
            contentType: 'text/plain',
          })
        ).status,
        415,
      );
      for (const badBody of [
        { unknownField: 'x' },
        { vehiclePlate: 12345 },
        { sealNo: true },
        { vehiclePlate: 'A'.repeat(33) },
        { sealNo: 'B'.repeat(65) },
        { vehiclePlate: '苏E\n12345' },
        { sealNo: 'SL\x00123' },
      ]) {
        const res = await postAction(origin, orderId, 'start', { body: badBody });
        assert.equal(res.status, 400, JSON.stringify(badBody));
        assert.equal((await res.json()).error.code, 'INVALID_INPUT');
      }

      // Valid start with empty body -> IN_FULFILLMENT
      assert.equal((await postAction(origin, orderId, 'start')).status, 200);

      // Duplicate start & accept from IN_FULFILLMENT -> 409 CONFLICT
      assert.equal((await postAction(origin, orderId, 'accept')).status, 409);
      assert.equal((await postAction(origin, orderId, 'start')).status, 409);

      // fulfill non-JSON -> 415
      const fulfillBadType = await postAction(origin, orderId, 'fulfill', {
        body: JSON.stringify(validFulfillBody),
        contentType: 'text/plain',
      });
      assert.equal(fulfillBadType.status, 415);

      // fulfill invalid payloads -> 400 INVALID_INPUT
      for (const badBody of [
        { ...validFulfillBody, loadedTons: 0 },
        { ...validFulfillBody, loadedTons: -5 },
        { ...validFulfillBody, loadedTons: 0.05 },
        { ...validFulfillBody, loadedTons: 500.01 },
        { ...validFulfillBody, loadedTons: 20.123 },
        { ...validFulfillBody, unloadedTons: 'abc' },
        { ...validFulfillBody, unloadedTons: 0 },
        { ...validFulfillBody, loadingVoucherNo: '' },
        { ...validFulfillBody, loadingVoucherNo: '   ' },
        { ...validFulfillBody, loadingVoucherNo: 'LD\n001' },
        { ...validFulfillBody, loadingVoucherNo: 'L'.repeat(65) },
        { ...validFulfillBody, unloadingVoucherNo: '' },
        { ...validFulfillBody, unloadingVoucherNo: 'UL\r001' },
        { ...validFulfillBody, unloadingVoucherNo: 'UL\x00001' },
        { ...validFulfillBody, vehiclePlate: 'V'.repeat(33) },
        { ...validFulfillBody, sealNo: 'S'.repeat(65) },
        { ...validFulfillBody, fulfillmentNote: '备'.repeat(201) },
        { ...validFulfillBody, fulfillmentNote: '含空字符\x00' },
        { ...validFulfillBody, settlementTons: 19.9 },
        { ...validFulfillBody, settlementFen: 9950000 },
        { ...validFulfillBody, extraField: 1 },
      ]) {
        const res = await postAction(origin, orderId, 'fulfill', { body: badBody });
        assert.equal(res.status, 400, JSON.stringify(badBody));
        assert.equal((await res.json()).error.code, 'INVALID_INPUT');
      }

      // Valid fulfill -> PENDING_BUYER_CONFIRM
      assert.equal(
        (await postAction(origin, orderId, 'fulfill', { body: validFulfillBody })).status,
        200,
      );

      // Repeat accept / start / fulfill after PENDING_BUYER_CONFIRM -> 409 CONFLICT
      for (const [action, body] of [
        ['accept', undefined],
        ['start', undefined],
        ['fulfill', validFulfillBody],
      ]) {
        const res = await postAction(origin, orderId, action, { body });
        assert.equal(res.status, 409, `repeat ${action}`);
        assert.equal((await res.json()).error.code, 'CONFLICT');
      }
    });

    // Read-only mode -> 403 READ_ONLY on all three actions
    await withServer({ dbPath, readOnly: true }, async (origin) => {
      for (const [action, body] of [
        ['accept', undefined],
        ['start', undefined],
        [
          'fulfill',
          {
            loadedTons: 20,
            unloadedTons: 19.9,
            loadingVoucherNo: 'LD-RO',
            unloadingVoucherNo: 'UL-RO',
          },
        ],
      ]) {
        const res = await postAction(origin, orderId, action, { body });
        assert.equal(res.status, 403, `readOnly ${action}`);
        assert.equal((await res.json()).error.code, 'READ_ONLY');
      }
    });
  });
});
