import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';

import { readBootstrap } from '../server/bootstrap.js';
import { classroomSchemaVersion, openClassroomDatabase } from '../server/database.js';
import { addLocationDirectories } from '../server/migrations/002-location-directories.js';
import {
  OrderError,
  createOrder,
  estimateOrderFen,
  parsePlannedTonsToHundredths,
  readOrders,
} from '../server/orders.js';

const FUTURE_ARRIVAL = '2099-06-15T08:00:00.000Z';
const FUTURE_VALID_UNTIL = '2099-12-30T15:59:00.000Z';

async function withDatabaseFile(run) {
  const directory = await mkdtemp(join(tmpdir(), 'lngmart-orders-test-'));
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

function createOrdersTestServer({ dbPath = ':memory:', readOnly = false } = {}) {
  const db = openClassroomDatabase(dbPath);
  const server = createServer((request, response) => {
    const path = request.url?.split('?', 1)[0];
    (async () => {
      if (path === '/api/orders') {
        if (!['GET', 'POST'].includes(request.method)) {
          return sendJson(
            response,
            405,
            { error: { code: 'METHOD_NOT_ALLOWED', message: '此地址只支持 GET 或 POST。' } },
            { Allow: 'GET, POST' },
          );
        }
        try {
          if (request.method === 'GET') {
            return sendJson(response, 200, readOrders(db, request));
          }
          const { created, order, account } = await createOrder(db, request, { readOnly });
          return sendJson(response, created ? 201 : 200, { order, account });
        } catch (error) {
          if (!(error instanceof OrderError)) throw error;
          return sendJson(
            response,
            error.status,
            { error: { code: error.code, message: error.message } },
            error.headers,
          );
        }
      }
      if (path === '/api/bootstrap' && request.method === 'GET') {
        const data = readBootstrap(db, request.headers.authorization);
        if (!data) {
          return sendJson(
            response,
            401,
            { error: { code: 'UNAUTHORIZED', message: '请选择有效的课堂身份。' } },
            { 'WWW-Authenticate': 'Bearer' },
          );
        }
        return sendJson(response, 200, data);
      }
      return sendJson(response, 404, { error: { code: 'NOT_FOUND', message: '未找到路由。' } });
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
  const { server, db } = createOrdersTestServer(options);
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

async function postOrder(origin, body, token = 'classroom-buyer', extraHeaders = {}) {
  return fetch(`${origin}/api/orders`, {
    method: 'POST',
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      'Content-Type': 'application/json',
      ...extraHeaders,
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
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

async function createV5Database(dbPath) {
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
    ).run(seed.account.id, seed.account.buyerId, seed.account.status, 10_000_000, 0);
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
    seedActiveQuote(db, { id: 'quote-v5-01', code: 'QTE-001' });
    db.prepare(
      `
      INSERT INTO deposits (id, buyer_id, account_id, payment_no, amount_fen, recorded_by, created_at)
      VALUES ('dep-v5-01', 'buyer-01', 'account-01', 'PAY-V5-001', 10000000, 'user-ops', '2026-12-25T00:00:00.000Z')
    `,
    ).run();
    db.prepare(
      `
      INSERT INTO ledger_entries (
        id, account_id, buyer_id, entry_type, reference_type, reference_id, reference_no,
        amount_fen, balance_total_fen, balance_reserved_fen, created_by, created_at
      )
      VALUES (
        'led-v5-01', 'account-01', 'buyer-01', 'DEPOSIT', 'DEPOSIT', 'dep-v5-01', 'PAY-V5-001',
        10000000, 10000000, 0, 'user-ops', '2026-12-25T00:00:00.000Z'
      )
    `,
    ).run();
    db.exec('PRAGMA user_version = 5');
  } finally {
    db.close();
  }
}

test('parsePlannedTonsToHundredths and estimateOrderFen preserve exact decimal precision', () => {
  assert.equal(parsePlannedTonsToHundredths(0.1), 10);
  assert.equal(parsePlannedTonsToHundredths('0.10'), 10);
  assert.equal(parsePlannedTonsToHundredths(20), 2000);
  assert.equal(parsePlannedTonsToHundredths(' 20.00 '), 2000);
  assert.equal(parsePlannedTonsToHundredths(19.99), 1999);
  assert.equal(parsePlannedTonsToHundredths('19.99'), 1999);
  assert.equal(parsePlannedTonsToHundredths(1.15), 115);
  assert.equal(parsePlannedTonsToHundredths(500), 50000);
  assert.equal(parsePlannedTonsToHundredths('500.00'), 50000);

  for (const invalidValue of [
    0,
    -1,
    0.09,
    '0.09',
    500.01,
    '500.01',
    20.123,
    '20.123',
    '20.',
    '.5',
    '+20',
    '1e2',
    '',
    '   ',
    NaN,
    Infinity,
    null,
    undefined,
    true,
    {},
    [],
  ]) {
    assert.equal(parsePlannedTonsToHundredths(invalidValue), null, String(invalidValue));
  }

  assert.equal(estimateOrderFen(500_000, 2000), 10_000_000);
  assert.equal(estimateOrderFen(500_001, 150), 750_002);
  assert.equal(estimateOrderFen(500_001, 149), 745_001);
  assert.equal(estimateOrderFen(500_000, 1999), 9_995_000);
});

test('fresh database initializes schema v6 with orders table, indexes, and CHECK constraints', () => {
  const db = openClassroomDatabase(':memory:');
  try {
    const { user_version: version } = db.prepare('PRAGMA user_version').get();
    assert.equal(version, classroomSchemaVersion);
    assert.ok(classroomSchemaVersion >= 6);

    const columns = new Set(
      db
        .prepare('PRAGMA table_info(orders)')
        .all()
        .map((column) => column.name),
    );
    for (const expected of [
      'id',
      'order_no',
      'buyer_id',
      'seller_id',
      'account_id',
      'contract_id',
      'quote_id',
      'source_site_id',
      'delivery_address_id',
      'route_id',
      'settlement_basis',
      'ex_factory_fen_per_ton',
      'freight_fen_per_ton',
      'delivered_fen_per_ton',
      'planned_tons_hundredths',
      'estimated_fen',
      'frozen_fen',
      'required_arrival_at',
      'status',
      'idempotency_key',
      'created_by',
      'created_at',
    ]) {
      assert.ok(columns.has(expected), `missing column ${expected}`);
    }

    const indexNames = new Set(
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index'")
        .all()
        .map((row) => row.name),
    );
    for (const expected of [
      'idx_orders_buyer_created',
      'idx_orders_seller_created',
      'idx_orders_buyer_idempotency',
    ]) {
      assert.ok(indexNames.has(expected), `missing index ${expected}`);
    }

    seedActiveQuote(db);

    const insertSql = `
      INSERT INTO orders (
        id, order_no, buyer_id, seller_id, account_id, contract_id, quote_id,
        source_site_id, delivery_address_id, route_id, settlement_basis,
        ex_factory_fen_per_ton, freight_fen_per_ton, delivered_fen_per_ton,
        planned_tons_hundredths, estimated_fen, frozen_fen, required_arrival_at,
        status, idempotency_key, created_by, created_at
      )
      VALUES (
        ?, ?, 'buyer-01', 'seller-01', 'account-01', 'contract-01', 'quote-test-01',
        'source-01', 'address-01', 'route-01', 'LOADED_WEIGHT',
        ?, ?, ?, ?, ?, ?, ?, ?, ?, 'user-buyer', '2026-12-26T00:00:00.000Z'
      )
    `;

    // delivered_fen_per_ton != ex_factory + freight
    assert.throws(() => {
      db.prepare(insertSql).run(
        'ord-bad-sum',
        'ORD-901',
        480000,
        20000,
        500001,
        2000,
        10000000,
        10000000,
        FUTURE_ARRIVAL,
        'PENDING_ACCEPTANCE',
        null,
      );
    });

    // planned_tons_hundredths out of range
    assert.throws(() => {
      db.prepare(insertSql).run(
        'ord-bad-tons',
        'ORD-902',
        480000,
        20000,
        500000,
        9,
        45000,
        45000,
        FUTURE_ARRIVAL,
        'PENDING_ACCEPTANCE',
        null,
      );
    });

    // invalid status
    assert.throws(() => {
      db.prepare(insertSql).run(
        'ord-bad-status',
        'ORD-903',
        480000,
        20000,
        500000,
        2000,
        10000000,
        10000000,
        FUTURE_ARRIVAL,
        'UNKNOWN',
        null,
      );
    });

    // partial unique index allows multiple NULL idempotency keys but rejects duplicate non-null key per buyer
    db.prepare(insertSql).run(
      'ord-ok-1',
      'ORD-001',
      480000,
      20000,
      500000,
      2000,
      10000000,
      10000000,
      FUTURE_ARRIVAL,
      'PENDING_ACCEPTANCE',
      null,
    );
    db.prepare(insertSql).run(
      'ord-ok-2',
      'ORD-002',
      480000,
      20000,
      500000,
      2000,
      10000000,
      10000000,
      FUTURE_ARRIVAL,
      'PENDING_ACCEPTANCE',
      null,
    );
    db.prepare(insertSql).run(
      'ord-ok-3',
      'ORD-003',
      480000,
      20000,
      500000,
      2000,
      10000000,
      10000000,
      FUTURE_ARRIVAL,
      'PENDING_ACCEPTANCE',
      'dup-key',
    );
    assert.throws(() => {
      db.prepare(insertSql).run(
        'ord-dup-key',
        'ORD-004',
        480000,
        20000,
        500000,
        2000,
        10000000,
        10000000,
        FUTURE_ARRIVAL,
        'PENDING_ACCEPTANCE',
        'dup-key',
      );
    });
  } finally {
    db.close();
  }
});

test('existing v5 classroom database upgrades losslessly to v6 preserving quotes, deposits, ledger, and balances', async () => {
  await withDatabaseFile(async (dbPath) => {
    await createV5Database(dbPath);
    const db = openClassroomDatabase(dbPath);
    try {
      const { user_version: version } = db.prepare('PRAGMA user_version').get();
      assert.equal(version, classroomSchemaVersion);

      const account = db
        .prepare('SELECT total_fen, reserved_fen FROM accounts WHERE id = ?')
        .get('account-01');
      assert.equal(account.total_fen, 10_000_000);
      assert.equal(account.reserved_fen, 0);

      const quote = db
        .prepare('SELECT id, code, status FROM quotes WHERE id = ?')
        .get('quote-v5-01');
      assert.equal(quote.id, 'quote-v5-01');
      assert.equal(quote.code, 'QTE-001');
      assert.equal(quote.status, 'ACTIVE');

      assert.equal(db.prepare('SELECT COUNT(*) AS count FROM deposits').get().count, 1);
      assert.equal(db.prepare('SELECT COUNT(*) AS count FROM ledger_entries').get().count, 1);
      assert.equal(db.prepare('SELECT COUNT(*) AS count FROM orders').get().count, 0);
    } finally {
      db.close();
    }
  });
});

test('valid order locks price, freezes funds, writes FREEZE ledger, syncs buyer & seller views, persists across reopen, and stays immutable after later price/quote changes', async () => {
  await withDatabaseFile(async (dbPath) => {
    let createdOrder;

    await withServer({ dbPath }, async (origin, db) => {
      db.prepare('UPDATE accounts SET total_fen = 10000000, reserved_fen = 0 WHERE id = ?').run(
        'account-01',
      );
      seedActiveQuote(db, {
        id: 'quote-01',
        code: 'QTE-001',
        sourceSiteId: 'source-01',
        exFactoryFenPerTon: 480_000,
      });

      const res = await postOrder(origin, {
        quoteId: 'quote-01',
        deliveryAddressId: 'address-01',
        plannedTons: 20,
        requiredArrivalAt: FUTURE_ARRIVAL,
      });
      assert.equal(res.status, 201);
      const body = await res.json();
      createdOrder = body.order;

      assert.match(createdOrder.id, /^order-/);
      assert.equal(createdOrder.orderNo, 'ORD-001');
      assert.equal(createdOrder.status, 'PENDING_ACCEPTANCE');
      assert.equal(createdOrder.buyerId, 'buyer-01');
      assert.equal(createdOrder.buyerName, '课堂买家 A');
      assert.equal(createdOrder.sellerId, 'seller-01');
      assert.equal(createdOrder.sellerName, '课堂卖家 A');
      assert.equal(createdOrder.quoteId, 'quote-01');
      assert.equal(createdOrder.quoteCode, 'QTE-001');
      assert.equal(createdOrder.sourceSiteId, 'source-01');
      assert.equal(createdOrder.sourceSiteCode, 'SRC-JS-001');
      assert.equal(createdOrder.sourceSiteName, '启海课堂 LNG 接收站');
      assert.equal(createdOrder.deliveryAddressId, 'address-01');
      assert.equal(createdOrder.deliveryAddressCode, 'DST-JS-001');
      assert.equal(createdOrder.deliveryAddressName, '太仓课堂收货站');
      assert.equal(createdOrder.deliveryAddress, '太仓市 · 太仓示范用气区 1 号');
      assert.equal(createdOrder.routeId, 'route-01');
      assert.equal(createdOrder.routeCode, 'RTE-001');
      assert.equal(createdOrder.settlementBasis, 'LOADED_WEIGHT');
      assert.equal(createdOrder.exFactoryFenPerTon, 480_000);
      assert.equal(createdOrder.freightFenPerTon, 20_000);
      assert.equal(createdOrder.deliveredFenPerTon, 500_000);
      assert.equal(createdOrder.plannedTons, 20);
      assert.equal(createdOrder.plannedTonsHundredths, 2000);
      assert.equal(createdOrder.estimatedFen, 10_000_000);
      assert.equal(createdOrder.frozenFen, 10_000_000);
      assert.equal(createdOrder.requiredArrivalAt, FUTURE_ARRIVAL);
      assert.ok(Date.parse(createdOrder.createdAt) > 0);

      assert.deepEqual(body.account, {
        id: 'account-01',
        buyerId: 'buyer-01',
        buyerName: '课堂买家 A',
        status: 'ACTIVE',
        totalFen: 10_000_000,
        reservedFen: 10_000_000,
        availableFen: 0,
      });

      // Verify FREEZE ledger entry
      const ledgerRows = db.prepare('SELECT * FROM ledger_entries').all();
      assert.equal(ledgerRows.length, 1);
      assert.match(ledgerRows[0].id, /^ledger-/);
      assert.equal(ledgerRows[0].account_id, 'account-01');
      assert.equal(ledgerRows[0].buyer_id, 'buyer-01');
      assert.equal(ledgerRows[0].entry_type, 'FREEZE');
      assert.equal(ledgerRows[0].reference_type, 'ORDER');
      assert.equal(ledgerRows[0].reference_id, createdOrder.id);
      assert.equal(ledgerRows[0].reference_no, 'ORD-001');
      assert.equal(ledgerRows[0].amount_fen, 10_000_000);
      assert.equal(ledgerRows[0].balance_total_fen, 10_000_000);
      assert.equal(ledgerRows[0].balance_reserved_fen, 10_000_000);
      assert.equal(ledgerRows[0].created_by, 'user-buyer');
      assert.equal(ledgerRows[0].created_at, createdOrder.createdAt);

      // Buyer & seller GET /api/orders see identical order
      const buyerRes = await fetch(`${origin}/api/orders`, {
        headers: { Authorization: 'Bearer classroom-buyer' },
      });
      assert.equal(buyerRes.status, 200);
      const buyerOrders = (await buyerRes.json()).orders;
      assert.deepEqual(buyerOrders, [createdOrder]);

      const sellerRes = await fetch(`${origin}/api/orders`, {
        headers: { Authorization: 'Bearer classroom-seller' },
      });
      assert.equal(sellerRes.status, 200);
      const sellerOrders = (await sellerRes.json()).orders;
      assert.deepEqual(sellerOrders, [createdOrder]);

      // Mutate route freight, supersede quote, and change contract settlement_basis afterward
      db.prepare('UPDATE routes SET freight_fen_per_ton = 99999 WHERE id = ?').run('route-01');
      db.prepare(
        "UPDATE quotes SET status = 'SUPERSEDED', ex_factory_fen_per_ton = 999999 WHERE id = ?",
      ).run('quote-01');
      db.prepare("UPDATE contracts SET settlement_basis = 'UNLOADED_WEIGHT' WHERE id = ?").run(
        'contract-01',
      );
    });

    // Reopen database and verify persistence & price snapshot immutability
    await withServer({ dbPath }, async (origin, db) => {
      const buyerRes = await fetch(`${origin}/api/orders`, {
        headers: { Authorization: 'Bearer classroom-buyer' },
      });
      assert.equal(buyerRes.status, 200);
      const buyerOrders = (await buyerRes.json()).orders;
      assert.deepEqual(buyerOrders, [createdOrder]);
      assert.equal(buyerOrders[0].exFactoryFenPerTon, 480_000);
      assert.equal(buyerOrders[0].freightFenPerTon, 20_000);
      assert.equal(buyerOrders[0].deliveredFenPerTon, 500_000);
      assert.equal(buyerOrders[0].estimatedFen, 10_000_000);
      assert.equal(buyerOrders[0].frozenFen, 10_000_000);
      assert.equal(buyerOrders[0].settlementBasis, 'LOADED_WEIGHT');

      const buyerBootstrap = readBootstrap(db, 'Bearer classroom-buyer');
      assert.equal(buyerBootstrap.account.totalFen, 10_000_000);
      assert.equal(buyerBootstrap.account.reservedFen, 10_000_000);
      assert.equal(buyerBootstrap.account.availableFen, 0);
    });
  });
});

test('insufficient balance returns 409 INSUFFICIENT_BALANCE with shortfall details and leaves orders, account, and ledger untouched', async () => {
  await withServer({ dbPath: ':memory:' }, async (origin, db) => {
    db.prepare('UPDATE accounts SET total_fen = 5000000, reserved_fen = 0 WHERE id = ?').run(
      'account-01',
    );
    seedActiveQuote(db, {
      id: 'quote-01',
      code: 'QTE-001',
      sourceSiteId: 'source-01',
      exFactoryFenPerTon: 480_000,
    });

    const res = await postOrder(origin, {
      quoteId: 'quote-01',
      deliveryAddressId: 'address-01',
      plannedTons: 20,
      requiredArrivalAt: FUTURE_ARRIVAL,
    });
    assert.equal(res.status, 409);
    const payload = await res.json();
    assert.equal(payload.error.code, 'INSUFFICIENT_BALANCE');
    assert.match(payload.error.message, /100,000\.00/);
    assert.match(payload.error.message, /50,000\.00/);

    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM orders').get().count, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM ledger_entries').get().count, 0);
    const account = db
      .prepare('SELECT total_fen, reserved_fen FROM accounts WHERE id = ?')
      .get('account-01');
    assert.equal(account.total_fen, 5_000_000);
    assert.equal(account.reserved_fen, 0);

    // Also test available balance reduced by existing reserved_fen
    db.prepare('UPDATE accounts SET total_fen = 12000000, reserved_fen = 5000000 WHERE id = ?').run(
      'account-01',
    );
    const res2 = await postOrder(origin, {
      quoteId: 'quote-01',
      deliveryAddressId: 'address-01',
      plannedTons: 20,
      requiredArrivalAt: FUTURE_ARRIVAL,
    });
    assert.equal(res2.status, 409);
    const payload2 = await res2.json();
    assert.equal(payload2.error.code, 'INSUFFICIENT_BALANCE');
    assert.match(payload2.error.message, /70,000\.00/);
    assert.match(payload2.error.message, /30,000\.00/);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM orders').get().count, 0);
  });
});

test('Idempotency-Key returns 200 without double freezing on exact retry and returns 409 CONFLICT on payload mismatch', async () => {
  await withServer({ dbPath: ':memory:' }, async (origin, db) => {
    db.prepare('UPDATE accounts SET total_fen = 30000000, reserved_fen = 0 WHERE id = ?').run(
      'account-01',
    );
    seedActiveQuote(db, {
      id: 'quote-01',
      code: 'QTE-001',
      sourceSiteId: 'source-01',
      exFactoryFenPerTon: 480_000,
    });
    seedActiveQuote(db, {
      id: 'quote-02',
      code: 'QTE-002',
      sourceSiteId: 'source-02',
      exFactoryFenPerTon: 470_000,
    });

    const firstRes = await postOrder(
      origin,
      {
        quoteId: 'quote-01',
        deliveryAddressId: 'address-01',
        plannedTons: 20,
        requiredArrivalAt: '2099-06-15T16:00:00+08:00',
      },
      'classroom-buyer',
      { 'Idempotency-Key': 'order-key-1' },
    );
    assert.equal(firstRes.status, 201);
    const first = await firstRes.json();
    assert.equal(first.order.orderNo, 'ORD-001');
    assert.equal(first.account.reservedFen, 10_000_000);
    assert.equal(first.account.availableFen, 20_000_000);

    // Retry with same key & equivalent payload (string tons + Z timestamp representing same instant)
    const retryRes = await postOrder(
      origin,
      {
        quoteId: 'quote-01',
        deliveryAddressId: 'address-01',
        plannedTons: '20.00',
        requiredArrivalAt: '2099-06-15T08:00:00.000Z',
      },
      'classroom-buyer',
      { 'Idempotency-Key': '  order-key-1  ' },
    );
    assert.equal(retryRes.status, 200);
    const retry = await retryRes.json();
    assert.deepEqual(retry.order, first.order);
    assert.deepEqual(retry.account, first.account);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM orders').get().count, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM ledger_entries').get().count, 1);

    // Same key + different plannedTons -> 409 CONFLICT
    const diffTonsRes = await postOrder(
      origin,
      {
        quoteId: 'quote-01',
        deliveryAddressId: 'address-01',
        plannedTons: 10,
        requiredArrivalAt: '2099-06-15T08:00:00.000Z',
      },
      'classroom-buyer',
      { 'Idempotency-Key': 'order-key-1' },
    );
    assert.equal(diffTonsRes.status, 409);
    assert.equal((await diffTonsRes.json()).error.code, 'CONFLICT');

    // Same key + different quote -> 409 CONFLICT
    const diffQuoteRes = await postOrder(
      origin,
      {
        quoteId: 'quote-02',
        deliveryAddressId: 'address-02',
        plannedTons: 20,
        requiredArrivalAt: '2099-06-15T08:00:00.000Z',
      },
      'classroom-buyer',
      { 'Idempotency-Key': 'order-key-1' },
    );
    assert.equal(diffQuoteRes.status, 409);
    assert.equal((await diffQuoteRes.json()).error.code, 'CONFLICT');

    // Subsequent distinct order gets ORD-002 and fractional tons work
    const secondRes = await postOrder(
      origin,
      {
        quoteId: 'quote-02',
        deliveryAddressId: 'address-02',
        plannedTons: '12.35',
        requiredArrivalAt: FUTURE_ARRIVAL,
      },
      'classroom-buyer',
      { 'Idempotency-Key': 'order-key-2' },
    );
    assert.equal(secondRes.status, 201);
    const second = await secondRes.json();
    assert.equal(second.order.orderNo, 'ORD-002');
    assert.equal(second.order.plannedTons, 12.35);
    assert.equal(second.order.plannedTonsHundredths, 1235);
    // route-02 freight = 12000, exFactory = 470000 => delivered = 482000, 482000 * 12.35 = 5,952,700
    assert.equal(second.order.deliveredFenPerTon, 482_000);
    assert.equal(second.order.estimatedFen, 5_952_700);
    assert.equal(second.account.reservedFen, 15_952_700);
    assert.equal(second.account.availableFen, 14_047_300);
  });
});

test('orders endpoints enforce cross-tenant isolation, roles, auth, read-only, preconditions, and input validation', async () => {
  await withDatabaseFile(async (dbPath) => {
    const dbInit = openClassroomDatabase(dbPath);
    try {
      dbInit.exec(`
        UPDATE accounts SET total_fen = 50000000, reserved_fen = 0 WHERE id = 'account-01';
        INSERT INTO buyers (id, name, status) VALUES ('buyer-02', '课堂买家 B', 'APPROVED');
        INSERT INTO sellers (id, name) VALUES ('seller-02', '课堂卖家 B');
        INSERT INTO identities (id, role, subject_id, display_name, token) VALUES
          ('user-buyer-02', 'buyer', 'buyer-02', '采购同学 B', 'classroom-buyer-2'),
          ('user-seller-02', 'seller', 'seller-02', '销售同学 B', 'classroom-seller-2');
        INSERT INTO accounts (id, buyer_id, status, total_fen, reserved_fen) VALUES
          ('account-02', 'buyer-02', 'ACTIVE', 50000000, 0);
        INSERT INTO delivery_addresses (
          id, buyer_id, code, name, address, province, city, district, status, updated_at
        ) VALUES (
          'address-b2', 'buyer-02', 'DST-B2-001', '买家 B 收货站', '买家 B 地址',
          '江苏省', '苏州市', '太仓市', 'APPROVED', '2026-12-20T00:00:00Z'
        );
      `);
      // Active quote on enabled source-01 (route-01 -> address-01)
      seedActiveQuote(dbInit, { id: 'quote-active', code: 'QTE-001', sourceSiteId: 'source-01' });
      // Expired quote
      seedActiveQuote(dbInit, {
        id: 'quote-expired',
        code: 'QTE-002',
        sourceSiteId: 'source-01',
        validUntil: '2020-01-01T00:00:00.000Z',
      });
      // Superseded quote
      seedActiveQuote(dbInit, {
        id: 'quote-superseded',
        code: 'QTE-003',
        sourceSiteId: 'source-01',
        status: 'SUPERSEDED',
      });
      // Revoked quote
      seedActiveQuote(dbInit, {
        id: 'quote-revoked',
        code: 'QTE-004',
        sourceSiteId: 'source-01',
        status: 'REVOKED',
      });
      // Quote on disabled source-08
      seedActiveQuote(dbInit, {
        id: 'quote-disabled-source',
        code: 'QTE-005',
        sourceSiteId: 'source-08',
      });
      // Quote on source-07 (route-08 to address-03 is DISABLED; no route to address-01)
      seedActiveQuote(dbInit, {
        id: 'quote-disabled-route',
        code: 'QTE-006',
        sourceSiteId: 'source-07',
      });
    } finally {
      dbInit.close();
    }

    await withServer({ dbPath }, async (origin, db) => {
      // 401 unauthenticated GET & POST
      const unauthGet = await fetch(`${origin}/api/orders`);
      assert.equal(unauthGet.status, 401);
      assert.equal(unauthGet.headers.get('www-authenticate'), 'Bearer');
      assert.equal((await unauthGet.json()).error.code, 'UNAUTHORIZED');

      const unauthPost = await postOrder(
        origin,
        {
          quoteId: 'quote-active',
          deliveryAddressId: 'address-01',
          plannedTons: 20,
          requiredArrivalAt: FUTURE_ARRIVAL,
        },
        null,
      );
      assert.equal(unauthPost.status, 401);
      assert.equal(unauthPost.headers.get('www-authenticate'), 'Bearer');

      // 403 seller & ops on POST; 403 ops on GET
      for (const token of ['classroom-seller', 'classroom-ops']) {
        const res = await postOrder(
          origin,
          {
            quoteId: 'quote-active',
            deliveryAddressId: 'address-01',
            plannedTons: 20,
            requiredArrivalAt: FUTURE_ARRIVAL,
          },
          token,
        );
        assert.equal(res.status, 403, token);
        assert.equal((await res.json()).error.code, 'FORBIDDEN');
      }

      const opsGet = await fetch(`${origin}/api/orders`, {
        headers: { Authorization: 'Bearer classroom-ops' },
      });
      assert.equal(opsGet.status, 403);
      assert.equal((await opsGet.json()).error.code, 'FORBIDDEN');

      // 405 method not allowed
      const putRes = await fetch(`${origin}/api/orders`, {
        method: 'PUT',
        headers: { Authorization: 'Bearer classroom-buyer' },
      });
      assert.equal(putRes.status, 405);
      assert.equal(putRes.headers.get('allow'), 'GET, POST');

      // 404 foreign or missing deliveryAddressId, missing quoteId
      for (const body of [
        {
          quoteId: 'quote-active',
          deliveryAddressId: 'address-b2',
          plannedTons: 20,
          requiredArrivalAt: FUTURE_ARRIVAL,
        },
        {
          quoteId: 'quote-active',
          deliveryAddressId: 'address-missing',
          plannedTons: 20,
          requiredArrivalAt: FUTURE_ARRIVAL,
        },
        {
          quoteId: 'quote-missing',
          deliveryAddressId: 'address-01',
          plannedTons: 20,
          requiredArrivalAt: FUTURE_ARRIVAL,
        },
      ]) {
        const res = await postOrder(origin, body);
        assert.equal(res.status, 404, JSON.stringify(body));
        assert.equal((await res.json()).error.code, 'NOT_FOUND');
      }

      // 409 expired/superseded/revoked quote, disabled source, disabled/missing route
      for (const body of [
        {
          quoteId: 'quote-expired',
          deliveryAddressId: 'address-01',
          plannedTons: 20,
          requiredArrivalAt: FUTURE_ARRIVAL,
        },
        {
          quoteId: 'quote-superseded',
          deliveryAddressId: 'address-01',
          plannedTons: 20,
          requiredArrivalAt: FUTURE_ARRIVAL,
        },
        {
          quoteId: 'quote-revoked',
          deliveryAddressId: 'address-01',
          plannedTons: 20,
          requiredArrivalAt: FUTURE_ARRIVAL,
        },
        {
          quoteId: 'quote-disabled-source',
          deliveryAddressId: 'address-01',
          plannedTons: 20,
          requiredArrivalAt: FUTURE_ARRIVAL,
        },
        {
          quoteId: 'quote-disabled-route',
          deliveryAddressId: 'address-03',
          plannedTons: 20,
          requiredArrivalAt: FUTURE_ARRIVAL,
        },
        {
          quoteId: 'quote-disabled-route',
          deliveryAddressId: 'address-01',
          plannedTons: 20,
          requiredArrivalAt: FUTURE_ARRIVAL,
        },
      ]) {
        const res = await postOrder(origin, body);
        assert.equal(res.status, 409, JSON.stringify(body));
        assert.equal((await res.json()).error.code, 'CONFLICT');
      }

      // 409 expired contract
      db.prepare("UPDATE contracts SET expires_at = '2020-01-01' WHERE id = 'contract-01'").run();
      const expiredContractRes = await postOrder(origin, {
        quoteId: 'quote-active',
        deliveryAddressId: 'address-01',
        plannedTons: 20,
        requiredArrivalAt: FUTURE_ARRIVAL,
      });
      assert.equal(expiredContractRes.status, 409);
      assert.equal((await expiredContractRes.json()).error.code, 'CONFLICT');
      db.prepare("UPDATE contracts SET expires_at = '2099-12-31' WHERE id = 'contract-01'").run();

      // 409 inactive account / unapproved buyer
      db.prepare("UPDATE accounts SET status = 'FROZEN' WHERE id = 'account-01'").run();
      const frozenAccRes = await postOrder(origin, {
        quoteId: 'quote-active',
        deliveryAddressId: 'address-01',
        plannedTons: 20,
        requiredArrivalAt: FUTURE_ARRIVAL,
      });
      assert.equal(frozenAccRes.status, 409);
      db.prepare("UPDATE accounts SET status = 'ACTIVE' WHERE id = 'account-01'").run();

      // 415 bad content type, 413 oversized body, 400 malformed JSON
      const badCt = await fetch(`${origin}/api/orders`, {
        method: 'POST',
        headers: { Authorization: 'Bearer classroom-buyer', 'Content-Type': 'text/plain' },
        body: '{}',
      });
      assert.equal(badCt.status, 415);

      const tooLarge = await postOrder(
        origin,
        JSON.stringify({
          quoteId: 'q'.repeat(20000),
          deliveryAddressId: 'address-01',
          plannedTons: 20,
          requiredArrivalAt: FUTURE_ARRIVAL,
        }),
      );
      assert.equal(tooLarge.status, 413);

      const badJson = await postOrder(origin, '{broken');
      assert.equal(badJson.status, 400);

      // 400 invalid inputs & idempotency-key
      const badIdemRes = await postOrder(
        origin,
        {
          quoteId: 'quote-active',
          deliveryAddressId: 'address-01',
          plannedTons: 20,
          requiredArrivalAt: FUTURE_ARRIVAL,
        },
        'classroom-buyer',
        { 'Idempotency-Key': '   ' },
      );
      assert.equal(badIdemRes.status, 400);

      for (const badBody of [
        [],
        null,
        {
          quoteId: '',
          deliveryAddressId: 'address-01',
          plannedTons: 20,
          requiredArrivalAt: FUTURE_ARRIVAL,
        },
        {
          quoteId: 'quote-active',
          deliveryAddressId: '',
          plannedTons: 20,
          requiredArrivalAt: FUTURE_ARRIVAL,
        },
        {
          quoteId: 'quote-active',
          deliveryAddressId: 'address-01',
          plannedTons: 0,
          requiredArrivalAt: FUTURE_ARRIVAL,
        },
        {
          quoteId: 'quote-active',
          deliveryAddressId: 'address-01',
          plannedTons: 500.01,
          requiredArrivalAt: FUTURE_ARRIVAL,
        },
        {
          quoteId: 'quote-active',
          deliveryAddressId: 'address-01',
          plannedTons: 20.123,
          requiredArrivalAt: FUTURE_ARRIVAL,
        },
        {
          quoteId: 'quote-active',
          deliveryAddressId: 'address-01',
          plannedTons: 20,
          requiredArrivalAt: '2020-01-01T00:00:00.000Z',
        },
        {
          quoteId: 'quote-active',
          deliveryAddressId: 'address-01',
          plannedTons: 20,
          requiredArrivalAt: '2099-06-15T08:00:00',
        },
        {
          quoteId: 'quote-active',
          deliveryAddressId: 'address-01',
          plannedTons: 20,
          requiredArrivalAt: '2099-02-30T08:00:00.000Z',
        },
        {
          quoteId: 'quote-active',
          deliveryAddressId: 'address-01',
          plannedTons: 20,
          requiredArrivalAt: FUTURE_ARRIVAL,
          extraField: true,
        },
      ]) {
        const res = await postOrder(origin, badBody);
        assert.equal(res.status, 400, JSON.stringify(badBody));
        assert.equal((await res.json()).error.code, 'INVALID_INPUT');
      }

      // Create one valid order for buyer-01/seller-01 and verify buyer-02 & seller-02 cannot see it
      const okRes = await postOrder(origin, {
        quoteId: 'quote-active',
        deliveryAddressId: 'address-01',
        plannedTons: 20,
        requiredArrivalAt: FUTURE_ARRIVAL,
      });
      assert.equal(okRes.status, 201);

      const buyer2Res = await fetch(`${origin}/api/orders`, {
        headers: { Authorization: 'Bearer classroom-buyer-2' },
      });
      assert.equal(buyer2Res.status, 200);
      assert.deepEqual((await buyer2Res.json()).orders, []);

      const seller2Res = await fetch(`${origin}/api/orders`, {
        headers: { Authorization: 'Bearer classroom-seller-2' },
      });
      assert.equal(seller2Res.status, 200);
      assert.deepEqual((await seller2Res.json()).orders, []);
    });

    // Read-only mode returns 403 READ_ONLY on POST while GET still works
    await withServer({ dbPath, readOnly: true }, async (origin) => {
      const postRes = await postOrder(origin, {
        quoteId: 'quote-active',
        deliveryAddressId: 'address-01',
        plannedTons: 20,
        requiredArrivalAt: FUTURE_ARRIVAL,
      });
      assert.equal(postRes.status, 403);
      assert.equal((await postRes.json()).error.code, 'READ_ONLY');

      const getRes = await fetch(`${origin}/api/orders`, {
        headers: { Authorization: 'Bearer classroom-buyer' },
      });
      assert.equal(getRes.status, 200);
      assert.equal((await getRes.json()).orders.length, 1);
    });
  });
});
