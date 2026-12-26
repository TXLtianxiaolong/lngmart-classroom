import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';

import { addLocationDirectories } from '../server/migrations/002-location-directories.js';
import { classroomSchemaVersion, openClassroomDatabase } from '../server/database.js';
import { createClassroomServer } from '../server/index.js';

async function withDatabaseFile(run) {
  const directory = await mkdtemp(join(tmpdir(), 'lngmart-quotes-test-'));
  try {
    await run(join(directory, 'classroom.sqlite'));
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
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

function futureIso(hours = 24) {
  return new Date(Date.now() + hours * 60 * 60 * 1000).toISOString();
}

function pastIso(hours = 2) {
  return new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
}

async function postQuote(origin, body, token = 'classroom-seller', extraHeaders = {}) {
  return fetch(`${origin}/api/quotes`, {
    method: 'POST',
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      'Content-Type': 'application/json',
      ...extraHeaders,
    },
    body: JSON.stringify(body),
  });
}

async function createV3Database(dbPath) {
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
    ).run(seed.account.id, seed.account.buyerId, seed.account.status, 12_345_600, 2_000_000);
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
    db.prepare(
      `
      INSERT INTO delivery_addresses (id, buyer_id, code, name, address, province, city, district, status, updated_at)
      VALUES ('address-custom', 'buyer-01', 'DST-SH-099', '自定义课堂站', '虚构大道 99 号', '上海市', '上海市', '嘉定区', 'APPROVED', '2026-12-15T00:00:00Z')
    `,
    ).run();
    db.exec('PRAGMA user_version = 3');
  } finally {
    db.close();
  }
}

test('fresh database initializes schema v4 with quotes table and constraints', () => {
  const db = openClassroomDatabase(':memory:');
  try {
    const { user_version: version } = db.prepare('PRAGMA user_version').get();
    assert.equal(version, classroomSchemaVersion);
    assert.ok(classroomSchemaVersion >= 4);

    const columns = db
      .prepare('PRAGMA table_info(quotes)')
      .all()
      .map((column) => column.name);
    assert.deepEqual(columns, [
      'id',
      'code',
      'seller_id',
      'source_site_id',
      'ex_factory_fen_per_ton',
      'valid_until',
      'status',
      'voided_at',
      'idempotency_key',
      'created_at',
    ]);

    assert.throws(() => {
      db.prepare(
        `
        INSERT INTO quotes (id, code, seller_id, source_site_id, ex_factory_fen_per_ton, valid_until, created_at)
        VALUES ('q-bad', 'QTE-999', 'seller-01', 'source-01', 0, '2099-01-01T00:00:00.000Z', '2026-12-26T00:00:00.000Z')
      `,
      ).run();
    });
  } finally {
    db.close();
  }
});

test('existing v3 classroom database upgrades losslessly to v4', async () => {
  await withDatabaseFile(async (dbPath) => {
    await createV3Database(dbPath);
    const db = openClassroomDatabase(dbPath);
    try {
      const { user_version: version } = db.prepare('PRAGMA user_version').get();
      assert.equal(version, classroomSchemaVersion);
      assert.ok(version >= 4);

      const account = db
        .prepare('SELECT total_fen, reserved_fen FROM accounts WHERE id = ?')
        .get('account-01');
      assert.equal(account.total_fen, 12_345_600);
      assert.equal(account.reserved_fen, 2_000_000);

      const customAddress = db
        .prepare('SELECT id, name, status FROM delivery_addresses WHERE id = ?')
        .get('address-custom');
      assert.equal(customAddress.id, 'address-custom');
      assert.equal(customAddress.name, '自定义课堂站');
      assert.equal(customAddress.status, 'APPROVED');

      const route = db
        .prepare('SELECT freight_fen_per_ton FROM routes WHERE id = ?')
        .get('route-01');
      assert.equal(route.freight_fen_per_ton, 20_000);
    } finally {
      db.close();
    }
  });
});

test('seller publishes quote, buyer reads delivered price across restart and station switch', async () => {
  await withDatabaseFile(async (dbPath) => {
    const validUntil = futureIso(24);
    let created;

    await withServer({ dbPath }, async (origin) => {
      const response = await postQuote(origin, {
        sourceSiteId: 'source-01',
        exFactoryFenPerTon: 480_000,
        validUntil,
      });
      assert.equal(response.status, 201);
      created = await response.json();
      assert.match(created.id, /^quote-/);
      assert.equal(created.code, 'QTE-001');
      assert.equal(created.sourceSiteId, 'source-01');
      assert.equal(created.exFactoryFenPerTon, 480_000);
      assert.equal(created.status, 'ACTIVE');
      assert.equal(created.activeRouteCount, 1);

      // Publish two more quotes reaching address-02 to verify delivered-price sorting.
      const q2 = await postQuote(origin, {
        sourceSiteId: 'source-03',
        exFactoryFenPerTon: 470_000,
        validUntil,
      });
      assert.equal(q2.status, 201);
      const q3 = await postQuote(origin, {
        sourceSiteId: 'source-02',
        exFactoryFenPerTon: 465_000,
        validUntil,
      });
      assert.equal(q3.status, 201);
    });

    // Restart server against the same SQLite database and read back.
    await withServer({ dbPath }, async (origin) => {
      const sellerRes = await fetch(`${origin}/api/quotes`, {
        headers: { Authorization: 'Bearer classroom-seller' },
      });
      assert.equal(sellerRes.status, 200);
      const sellerPayload = await sellerRes.json();
      assert.equal(sellerPayload.quotes.length, 3);
      assert.equal(sellerPayload.quotes.at(-1).id, created.id);
      // Privacy boundary: seller response must not leak buyer delivery address details.
      const serialized = JSON.stringify(sellerPayload);
      for (const secret of ['address-01', 'DST-JS-001', '太仓课堂收货站', 'deliveryAddressId']) {
        assert.ok(!serialized.includes(secret), `seller quotes leaked ${secret}`);
      }

      const buyerStation1 = await fetch(`${origin}/api/quotes?deliveryAddressId=address-01`, {
        headers: { Authorization: 'Bearer classroom-buyer' },
      });
      assert.equal(buyerStation1.status, 200);
      const station1Data = await buyerStation1.json();
      assert.equal(station1Data.deliveryAddress.id, 'address-01');
      assert.equal(station1Data.quotes.length, 1);
      assert.equal(station1Data.quotes[0].id, created.id);
      assert.equal(station1Data.quotes[0].exFactoryFenPerTon, 480_000);
      assert.equal(station1Data.quotes[0].freightFenPerTon, 20_000);
      assert.equal(station1Data.quotes[0].deliveredFenPerTon, 500_000);

      const buyerStation2 = await fetch(`${origin}/api/quotes?deliveryAddressId=address-02`, {
        headers: { Authorization: 'Bearer classroom-buyer' },
      });
      assert.equal(buyerStation2.status, 200);
      const station2Data = await buyerStation2.json();
      assert.deepEqual(
        station2Data.quotes.map((item) => [item.sourceSiteId, item.deliveredFenPerTon]),
        [
          ['source-02', 477_000],
          ['source-03', 485_000],
        ],
      );

      // Station 3 has no quotes published for its enabled source sites yet.
      const buyerStation3 = await fetch(`${origin}/api/quotes?deliveryAddressId=address-03`, {
        headers: { Authorization: 'Bearer classroom-buyer' },
      });
      assert.equal(buyerStation3.status, 200);
      assert.deepEqual((await buyerStation3.json()).quotes, []);
    });
  });
});

test('republishing on the same source supersedes old active quote and Idempotency-Key prevents duplicates', async () => {
  await withServer({ dbPath: ':memory:' }, async (origin) => {
    const validUntil = futureIso(24);

    // 1. Publish wrong low price 4000 with an idempotency key.
    const first = await postQuote(
      origin,
      { sourceSiteId: 'source-01', exFactoryFenPerTon: 400_000, validUntil },
      'classroom-seller',
      { 'Idempotency-Key': 'draft-key-1' },
    );
    assert.equal(first.status, 201);
    const q1 = await first.json();

    // 2. Retry with identical Idempotency-Key & payload returns original quote without duplicate.
    const retry = await postQuote(
      origin,
      { sourceSiteId: 'source-01', exFactoryFenPerTon: 400_000, validUntil },
      'classroom-seller',
      { 'Idempotency-Key': 'draft-key-1' },
    );
    assert.equal(retry.status, 200);
    const replayed = await retry.json();
    assert.equal(replayed.id, q1.id);
    assert.equal(replayed.code, q1.code);

    // 3. Reusing the same Idempotency-Key with a different payload returns 409 CONFLICT.
    const conflict = await postQuote(
      origin,
      { sourceSiteId: 'source-01', exFactoryFenPerTon: 480_000, validUntil },
      'classroom-seller',
      { 'Idempotency-Key': 'draft-key-1' },
    );
    assert.equal(conflict.status, 409);
    assert.equal((await conflict.json()).error.code, 'CONFLICT');

    // 4. Publish corrected price 4800 with a new key -> automatically supersedes q1.
    const second = await postQuote(
      origin,
      { sourceSiteId: 'source-01', exFactoryFenPerTon: 480_000, validUntil },
      'classroom-seller',
      { 'Idempotency-Key': 'draft-key-2' },
    );
    assert.equal(second.status, 201);
    const q2 = await second.json();

    const sellerQuotes = (
      await (
        await fetch(`${origin}/api/quotes`, {
          headers: { Authorization: 'Bearer classroom-seller' },
        })
      ).json()
    ).quotes;
    assert.equal(sellerQuotes.length, 2);
    const statusById = new Map(sellerQuotes.map((item) => [item.id, item.status]));
    assert.equal(statusById.get(q1.id), 'SUPERSEDED');
    assert.equal(statusById.get(q2.id), 'ACTIVE');

    // Buyer only sees the new 4800 quote (delivered 5000), never the old 4000 quote.
    const buyerQuotes = (
      await (
        await fetch(`${origin}/api/quotes?deliveryAddressId=address-01`, {
          headers: { Authorization: 'Bearer classroom-buyer' },
        })
      ).json()
    ).quotes;
    assert.equal(buyerQuotes.length, 1);
    assert.equal(buyerQuotes[0].id, q2.id);
    assert.equal(buyerQuotes[0].deliveredFenPerTon, 500_000);
  });
});

test('disabling a source site permanently revokes active quotes even after re-enabling', async () => {
  await withServer({ dbPath: ':memory:' }, async (origin) => {
    const validUntil = futureIso(24);
    const created = await (
      await postQuote(origin, {
        sourceSiteId: 'source-01',
        exFactoryFenPerTon: 480_000,
        validUntil,
      })
    ).json();

    const sitePayload = {
      name: '启海课堂 LNG 接收站',
      address: '如东县 · 启海示范港区 1 号',
      kind: 'RECEIVING_TERMINAL',
      province: '江苏省',
      city: '南通市',
      district: '如东县',
      location: { latitude: 32.423, longitude: 121.335 },
    };

    // Disable source-01 via catalog API.
    const disableRes = await fetch(`${origin}/api/source-sites/source-01`, {
      method: 'PUT',
      headers: {
        Authorization: 'Bearer classroom-seller',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ ...sitePayload, status: 'DISABLED' }),
    });
    assert.equal(disableRes.status, 200);

    // Re-enable source-01 via catalog API.
    const enableRes = await fetch(`${origin}/api/source-sites/source-01`, {
      method: 'PUT',
      headers: {
        Authorization: 'Bearer classroom-seller',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ ...sitePayload, status: 'ENABLED' }),
    });
    assert.equal(enableRes.status, 200);

    // Old quote must stay REVOKED and must NOT resurrect for buyer.
    const sellerQuotes = (
      await (
        await fetch(`${origin}/api/quotes`, {
          headers: { Authorization: 'Bearer classroom-seller' },
        })
      ).json()
    ).quotes;
    assert.equal(sellerQuotes.length, 1);
    assert.equal(sellerQuotes[0].id, created.id);
    assert.equal(sellerQuotes[0].status, 'REVOKED');

    const buyerQuotes = (
      await (
        await fetch(`${origin}/api/quotes?deliveryAddressId=address-01`, {
          headers: { Authorization: 'Bearer classroom-buyer' },
        })
      ).json()
    ).quotes;
    assert.equal(buyerQuotes.length, 0);

    // Seller can publish a fresh quote after re-enabling.
    const fresh = await postQuote(origin, {
      sourceSiteId: 'source-01',
      exFactoryFenPerTon: 490_000,
      validUntil,
    });
    assert.equal(fresh.status, 201);
    const buyerAfter = (
      await (
        await fetch(`${origin}/api/quotes?deliveryAddressId=address-01`, {
          headers: { Authorization: 'Bearer classroom-buyer' },
        })
      ).json()
    ).quotes;
    assert.equal(buyerAfter.length, 1);
    assert.equal(buyerAfter[0].exFactoryFenPerTon, 490_000);
  });
});

test('unroutable quotes show UNROUTABLE on seller side and validUntil cannot exceed contract expiry', async () => {
  await withDatabaseFile(async (dbPath) => {
    const db = openClassroomDatabase(dbPath);
    try {
      // Set contract-01 expiry to a concrete future date (Beijing date).
      db.prepare(`UPDATE contracts SET expires_at = '2027-01-10' WHERE id = 'contract-01'`).run();
    } finally {
      db.close();
    }

    await withServer({ dbPath }, async (origin) => {
      // Beyond Beijing end-of-day of 2027-01-10 must be rejected.
      const tooLate = await postQuote(origin, {
        sourceSiteId: 'source-01',
        exFactoryFenPerTon: 480_000,
        validUntil: '2027-01-11T00:00:00+08:00',
      });
      assert.equal(tooLate.status, 400);
      assert.equal((await tooLate.json()).error.code, 'INVALID_INPUT');

      // On Beijing 2027-01-10 23:59:59 is accepted.
      const withinContract = await postQuote(origin, {
        sourceSiteId: 'source-01',
        exFactoryFenPerTon: 480_000,
        validUntil: '2027-01-10T23:59:59+08:00',
      });
      assert.equal(withinContract.status, 201);
      assert.equal((await withinContract.json()).status, 'ACTIVE');
    });

    // Disable route-01 so source-01 has 0 active routes -> seller sees UNROUTABLE, not ACTIVE.
    const db2 = new DatabaseSync(dbPath);
    try {
      db2.prepare(`UPDATE routes SET status = 'DISABLED' WHERE id = 'route-01'`).run();
    } finally {
      db2.close();
    }

    await withServer({ dbPath }, async (origin) => {
      const sellerQuotes = (
        await (
          await fetch(`${origin}/api/quotes`, {
            headers: { Authorization: 'Bearer classroom-seller' },
          })
        ).json()
      ).quotes;
      assert.equal(sellerQuotes[0].status, 'UNROUTABLE');
      assert.equal(sellerQuotes[0].activeRouteCount, 0);

      const buyerQuotes = (
        await (
          await fetch(`${origin}/api/quotes?deliveryAddressId=address-01`, {
            headers: { Authorization: 'Bearer classroom-buyer' },
          })
        ).json()
      ).quotes;
      assert.equal(buyerQuotes.length, 0);
    });
  });
});

test('buyer query excludes disabled sources, disabled routes, expired quotes, and expired contracts', async () => {
  await withDatabaseFile(async (dbPath) => {
    await withServer({ dbPath }, async (origin) => {
      // source-07 has enabled route-07 -> address-02 and disabled route-08 -> address-03.
      const res7 = await postQuote(origin, {
        sourceSiteId: 'source-07',
        exFactoryFenPerTon: 450_000,
        validUntil: futureIso(24),
      });
      assert.equal(res7.status, 201);

      const res1 = await postQuote(origin, {
        sourceSiteId: 'source-01',
        exFactoryFenPerTon: 480_000,
        validUntil: futureIso(24),
      });
      assert.equal(res1.status, 201);

      const station2 = await (
        await fetch(`${origin}/api/quotes?deliveryAddressId=address-02`, {
          headers: { Authorization: 'Bearer classroom-buyer' },
        })
      ).json();
      assert.equal(station2.quotes.length, 1);
      assert.equal(station2.quotes[0].sourceSiteId, 'source-07');
      assert.equal(station2.quotes[0].deliveredFenPerTon, 480_500);

      // route-08 is DISABLED so address-03 must not receive source-07's quote.
      const station3 = await (
        await fetch(`${origin}/api/quotes?deliveryAddressId=address-03`, {
          headers: { Authorization: 'Bearer classroom-buyer' },
        })
      ).json();
      assert.equal(station3.quotes.length, 0);
    });

    // Mutate DB: disable source-01, insert an already-expired quote for source-02.
    const db = new DatabaseSync(dbPath);
    try {
      db.prepare(`UPDATE source_sites SET status = 'DISABLED' WHERE id = 'source-01'`).run();
      db.prepare(
        `
        INSERT INTO quotes (id, code, seller_id, source_site_id, ex_factory_fen_per_ton, valid_until, status, created_at)
        VALUES ('quote-expired', 'QTE-900', 'seller-01', 'source-02', 400000, ?, 'ACTIVE', ?)
      `,
      ).run(pastIso(1), pastIso(4));
    } finally {
      db.close();
    }

    await withServer({ dbPath }, async (origin) => {
      const sellerList = await (
        await fetch(`${origin}/api/quotes`, {
          headers: { Authorization: 'Bearer classroom-seller' },
        })
      ).json();
      const statusBySource = new Map(
        sellerList.quotes.map((item) => [
          item.sourceSiteId,
          { status: item.status, routes: item.activeRouteCount },
        ]),
      );
      assert.deepEqual(statusBySource.get('source-01'), { status: 'SOURCE_DISABLED', routes: 0 });
      assert.deepEqual(statusBySource.get('source-02'), { status: 'EXPIRED', routes: 1 });
      assert.deepEqual(statusBySource.get('source-07'), { status: 'ACTIVE', routes: 1 });

      const station1 = await (
        await fetch(`${origin}/api/quotes?deliveryAddressId=address-01`, {
          headers: { Authorization: 'Bearer classroom-buyer' },
        })
      ).json();
      assert.equal(station1.quotes.length, 0);

      const station2 = await (
        await fetch(`${origin}/api/quotes?deliveryAddressId=address-02`, {
          headers: { Authorization: 'Bearer classroom-buyer' },
        })
      ).json();
      assert.deepEqual(
        station2.quotes.map((item) => item.sourceSiteId),
        ['source-07'],
      );
    });

    // Expire contract-01: buyer sees no quotes, seller sees UNROUTABLE, and new publish is rejected.
    const db2 = new DatabaseSync(dbPath);
    try {
      db2.prepare(`UPDATE contracts SET expires_at = '2020-01-01' WHERE id = 'contract-01'`).run();
    } finally {
      db2.close();
    }

    await withServer({ dbPath }, async (origin) => {
      const station2 = await (
        await fetch(`${origin}/api/quotes?deliveryAddressId=address-02`, {
          headers: { Authorization: 'Bearer classroom-buyer' },
        })
      ).json();
      assert.equal(station2.quotes.length, 0);

      const sellerQuotes = (
        await (
          await fetch(`${origin}/api/quotes`, {
            headers: { Authorization: 'Bearer classroom-seller' },
          })
        ).json()
      ).quotes;
      const source7Quote = sellerQuotes.find((item) => item.sourceSiteId === 'source-07');
      assert.equal(source7Quote.status, 'UNROUTABLE');

      const blockedPublish = await postQuote(origin, {
        sourceSiteId: 'source-07',
        exFactoryFenPerTon: 455_000,
        validUntil: futureIso(24),
      });
      assert.equal(blockedPublish.status, 409);
      assert.equal((await blockedPublish.json()).error.code, 'CONFLICT');
    });
  });
});

test('quotes endpoints enforce authentication, roles, ownership, read-only mode, and input validation', async () => {
  await withDatabaseFile(async (dbPath) => {
    const db = openClassroomDatabase(dbPath);
    try {
      db.exec(`
        INSERT INTO sellers (id, name) VALUES ('seller-other', '另一课堂卖家');
        INSERT INTO source_sites (id, seller_id, code, name, address, kind, province, city, district, status, updated_at)
        VALUES ('source-other', 'seller-other', 'SRC-OTHER-1', '他方站点', '虚构路 1 号', 'DISTRIBUTION_DEPOT', '江苏省', '南通市', '如东县', 'ENABLED', '2026-12-12T00:00:00Z');
        INSERT INTO buyers (id, name, status) VALUES ('buyer-other', '另一课堂买家', 'APPROVED');
        INSERT INTO delivery_addresses (id, buyer_id, code, name, address, province, city, district, status, updated_at)
        VALUES
          ('address-other', 'buyer-other', 'DST-OTHER-1', '他方收货站', '虚构路 2 号', '江苏省', '苏州市', '太仓市', 'APPROVED', '2026-12-12T00:00:00Z'),
          ('address-pending', 'buyer-01', 'DST-PEND-1', '待审收货站', '虚构路 3 号', '江苏省', '苏州市', '太仓市', 'PENDING', '2026-12-12T00:00:00Z');
      `);
    } finally {
      db.close();
    }

    await withServer({ dbPath }, async (origin) => {
      // Unauthenticated
      assert.equal((await fetch(`${origin}/api/quotes`)).status, 401);
      assert.equal(
        (
          await postQuote(
            origin,
            { sourceSiteId: 'source-01', exFactoryFenPerTon: 480_000, validUntil: futureIso() },
            null,
          )
        ).status,
        401,
      );

      // Method not allowed
      const del = await fetch(`${origin}/api/quotes`, {
        method: 'DELETE',
        headers: { Authorization: 'Bearer classroom-seller' },
      });
      assert.equal(del.status, 405);
      assert.equal(del.headers.get('allow'), 'GET, POST');

      // Role restrictions
      assert.equal(
        (
          await fetch(`${origin}/api/quotes`, {
            headers: { Authorization: 'Bearer classroom-ops' },
          })
        ).status,
        403,
      );
      assert.equal(
        (
          await postQuote(
            origin,
            { sourceSiteId: 'source-01', exFactoryFenPerTon: 480_000, validUntil: futureIso() },
            'classroom-buyer',
          )
        ).status,
        403,
      );
      assert.equal(
        (
          await postQuote(
            origin,
            { sourceSiteId: 'source-01', exFactoryFenPerTon: 480_000, validUntil: futureIso() },
            'classroom-ops',
          )
        ).status,
        403,
      );

      // Disabled source site & cross-seller source site
      const disabledRes = await postQuote(origin, {
        sourceSiteId: 'source-08',
        exFactoryFenPerTon: 480_000,
        validUntil: futureIso(),
      });
      assert.equal(disabledRes.status, 409);
      assert.equal((await disabledRes.json()).error.code, 'CONFLICT');

      const otherSellerSite = await postQuote(origin, {
        sourceSiteId: 'source-other',
        exFactoryFenPerTon: 480_000,
        validUntil: futureIso(),
      });
      assert.equal(otherSellerSite.status, 404);

      // Invalid payloads
      for (const badBody of [
        { sourceSiteId: 'source-01', exFactoryFenPerTon: 0, validUntil: futureIso() },
        { sourceSiteId: 'source-01', exFactoryFenPerTon: -100, validUntil: futureIso() },
        { sourceSiteId: 'source-01', exFactoryFenPerTon: 4800.5, validUntil: futureIso() },
        { sourceSiteId: 'source-01', exFactoryFenPerTon: 100_000_001, validUntil: futureIso() },
        { sourceSiteId: 'source-01', exFactoryFenPerTon: 480_000, validUntil: pastIso() },
        {
          sourceSiteId: 'source-01',
          exFactoryFenPerTon: 480_000,
          validUntil: '2099-02-31T12:00:00Z',
        },
        {
          sourceSiteId: 'source-01',
          exFactoryFenPerTon: 480_000,
          validUntil: '2099-01-01 12:00:00',
        },
        {
          sourceSiteId: 'source-01',
          exFactoryFenPerTon: 480_000,
          validUntil: futureIso(),
          extra: 1,
        },
      ]) {
        const res = await postQuote(origin, badBody);
        assert.equal(res.status, 400, JSON.stringify(badBody));
        assert.equal((await res.json()).error.code, 'INVALID_INPUT');
      }

      // Buyer missing or unauthorized deliveryAddressId
      assert.equal(
        (
          await fetch(`${origin}/api/quotes`, {
            headers: { Authorization: 'Bearer classroom-buyer' },
          })
        ).status,
        400,
      );
      assert.equal(
        (
          await fetch(`${origin}/api/quotes?deliveryAddressId=address-other`, {
            headers: { Authorization: 'Bearer classroom-buyer' },
          })
        ).status,
        404,
      );
      assert.equal(
        (
          await fetch(`${origin}/api/quotes?deliveryAddressId=address-pending`, {
            headers: { Authorization: 'Bearer classroom-buyer' },
          })
        ).status,
        404,
      );
    });

    // Read-only mode blocks POST but allows GET
    await withServer({ dbPath, readOnly: true }, async (origin) => {
      const writeRes = await postQuote(origin, {
        sourceSiteId: 'source-01',
        exFactoryFenPerTon: 480_000,
        validUntil: futureIso(),
      });
      assert.equal(writeRes.status, 403);
      assert.equal((await writeRes.json()).error.code, 'READ_ONLY');

      const readRes = await fetch(`${origin}/api/quotes`, {
        headers: { Authorization: 'Bearer classroom-seller' },
      });
      assert.equal(readRes.status, 200);
    });
  });
});
