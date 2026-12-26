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
import { DepositError, createDeposit, readDeposits } from '../server/deposits.js';
import { addLocationDirectories } from '../server/migrations/002-location-directories.js';

async function withDatabaseFile(run) {
  const directory = await mkdtemp(join(tmpdir(), 'lngmart-deposits-test-'));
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

function createDepositsTestServer({ dbPath = ':memory:', readOnly = false } = {}) {
  const db = openClassroomDatabase(dbPath);
  const server = createServer((request, response) => {
    const path = request.url?.split('?', 1)[0];
    (async () => {
      if (path === '/api/deposits') {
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
            return sendJson(response, 200, readDeposits(db, request, { readOnly }));
          }
          const { created, duplicate, deposit, account } = await createDeposit(db, request, {
            readOnly,
          });
          return sendJson(response, created ? 201 : 200, { duplicate, deposit, account });
        } catch (error) {
          if (!(error instanceof DepositError)) throw error;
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
  const { server, db } = createDepositsTestServer(options);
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

async function postDeposit(origin, body, token = 'classroom-ops', extraHeaders = {}) {
  return fetch(`${origin}/api/deposits`, {
    method: 'POST',
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      'Content-Type': 'application/json',
      ...extraHeaders,
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

async function createV4Database(dbPath, { legacyMissingQuoteStatus = false } = {}) {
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
    ).run(seed.account.id, seed.account.buyerId, seed.account.status, 15_000_000, 3_000_000);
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
    if (legacyMissingQuoteStatus) {
      db.exec(`
        CREATE TABLE quotes (
          id TEXT PRIMARY KEY,
          code TEXT NOT NULL UNIQUE,
          seller_id TEXT NOT NULL REFERENCES sellers(id),
          source_site_id TEXT NOT NULL REFERENCES source_sites(id),
          ex_factory_fen_per_ton INTEGER NOT NULL CHECK (ex_factory_fen_per_ton > 0),
          valid_until TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
      `);
      db.prepare(
        `
        INSERT INTO quotes (id, code, seller_id, source_site_id, ex_factory_fen_per_ton, valid_until, created_at)
        VALUES ('quote-v4-legacy', 'QTE-001', 'seller-01', 'source-01', 480000, '2099-01-01T00:00:00.000Z', '2026-12-20T00:00:00.000Z')
      `,
      ).run();
    } else {
      db.exec(
        await readFile(new URL('../server/migrations/004-quotes.sql', import.meta.url), 'utf8'),
      );
      db.prepare(
        `
        INSERT INTO quotes (id, code, seller_id, source_site_id, ex_factory_fen_per_ton, valid_until, status, created_at)
        VALUES ('quote-v4-01', 'QTE-001', 'seller-01', 'source-01', 480000, '2099-01-01T00:00:00.000Z', 'ACTIVE', '2026-12-20T00:00:00.000Z')
      `,
      ).run();
    }
    db.exec('PRAGMA user_version = 4');
  } finally {
    db.close();
  }
}

test('fresh database initializes schema v5 with deposits and ledger_entries tables and CHECK constraints', () => {
  const db = openClassroomDatabase(':memory:');
  try {
    const { user_version: version } = db.prepare('PRAGMA user_version').get();
    assert.equal(version, classroomSchemaVersion);
    assert.ok(classroomSchemaVersion >= 5);

    const depositColumns = db
      .prepare('PRAGMA table_info(deposits)')
      .all()
      .map((column) => column.name);
    assert.deepEqual(depositColumns, [
      'id',
      'buyer_id',
      'account_id',
      'payment_no',
      'amount_fen',
      'recorded_by',
      'created_at',
    ]);

    const ledgerColumns = db
      .prepare('PRAGMA table_info(ledger_entries)')
      .all()
      .map((column) => column.name);
    assert.deepEqual(ledgerColumns, [
      'id',
      'account_id',
      'buyer_id',
      'entry_type',
      'reference_type',
      'reference_id',
      'reference_no',
      'amount_fen',
      'balance_total_fen',
      'balance_reserved_fen',
      'created_by',
      'created_at',
    ]);

    const indexNames = new Set(
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index'")
        .all()
        .map((row) => row.name),
    );
    for (const expected of [
      'idx_deposits_created',
      'idx_deposits_buyer_created',
      'idx_ledger_created',
      'idx_ledger_ref_no',
    ]) {
      assert.ok(indexNames.has(expected), `missing index ${expected}`);
    }

    // deposits.amount_fen > 0
    assert.throws(() => {
      db.prepare(
        `
        INSERT INTO deposits (id, buyer_id, account_id, payment_no, amount_fen, recorded_by, created_at)
        VALUES ('dep-bad', 'buyer-01', 'account-01', 'PAY-BAD-0', 0, 'user-ops', '2026-12-26T00:00:00.000Z')
      `,
      ).run();
    });

    // ledger_entries.entry_type CHECK
    assert.throws(() => {
      db.prepare(
        `
        INSERT INTO ledger_entries (
          id, account_id, buyer_id, entry_type, reference_type, reference_id, reference_no,
          amount_fen, balance_total_fen, balance_reserved_fen, created_by, created_at
        )
        VALUES ('led-1', 'account-01', 'buyer-01', 'REFUND', 'DEPOSIT', 'dep-1', 'PAY-1', 100, 100, 0, 'user-ops', '2026-12-26T00:00:00.000Z')
      `,
      ).run();
    });

    // ledger_entries.reference_type CHECK
    assert.throws(() => {
      db.prepare(
        `
        INSERT INTO ledger_entries (
          id, account_id, buyer_id, entry_type, reference_type, reference_id, reference_no,
          amount_fen, balance_total_fen, balance_reserved_fen, created_by, created_at
        )
        VALUES ('led-2', 'account-01', 'buyer-01', 'DEPOSIT', 'OTHER', 'dep-1', 'PAY-1', 100, 100, 0, 'user-ops', '2026-12-26T00:00:00.000Z')
      `,
      ).run();
    });

    // ledger_entries.amount_fen > 0
    assert.throws(() => {
      db.prepare(
        `
        INSERT INTO ledger_entries (
          id, account_id, buyer_id, entry_type, reference_type, reference_id, reference_no,
          amount_fen, balance_total_fen, balance_reserved_fen, created_by, created_at
        )
        VALUES ('led-3', 'account-01', 'buyer-01', 'DEPOSIT', 'DEPOSIT', 'dep-1', 'PAY-1', 0, 100, 0, 'user-ops', '2026-12-26T00:00:00.000Z')
      `,
      ).run();
    });

    // ledger_entries.balance_reserved_fen BETWEEN 0 AND balance_total_fen
    assert.throws(() => {
      db.prepare(
        `
        INSERT INTO ledger_entries (
          id, account_id, buyer_id, entry_type, reference_type, reference_id, reference_no,
          amount_fen, balance_total_fen, balance_reserved_fen, created_by, created_at
        )
        VALUES ('led-4', 'account-01', 'buyer-01', 'DEPOSIT', 'DEPOSIT', 'dep-1', 'PAY-1', 100, 100, 150, 'user-ops', '2026-12-26T00:00:00.000Z')
      `,
      ).run();
    });

    // ledger_entries UNIQUE (entry_type, reference_type, reference_no)
    db.prepare(
      `
      INSERT INTO ledger_entries (
        id, account_id, buyer_id, entry_type, reference_type, reference_id, reference_no,
        amount_fen, balance_total_fen, balance_reserved_fen, created_by, created_at
      )
      VALUES ('led-ok', 'account-01', 'buyer-01', 'DEPOSIT', 'DEPOSIT', 'dep-1', 'PAY-UNIQUE', 100, 100, 0, 'user-ops', '2026-12-26T00:00:00.000Z')
    `,
    ).run();
    assert.throws(() => {
      db.prepare(
        `
        INSERT INTO ledger_entries (
          id, account_id, buyer_id, entry_type, reference_type, reference_id, reference_no,
          amount_fen, balance_total_fen, balance_reserved_fen, created_by, created_at
        )
        VALUES ('led-dup', 'account-01', 'buyer-01', 'DEPOSIT', 'DEPOSIT', 'dep-2', 'PAY-UNIQUE', 100, 200, 0, 'user-ops', '2026-12-26T00:00:00.000Z')
      `,
      ).run();
    });
  } finally {
    db.close();
  }
});

test('existing v4 classroom database upgrades losslessly to v5 preserving quotes and custom balance', async () => {
  await withDatabaseFile(async (dbPath) => {
    await createV4Database(dbPath);
    const db = openClassroomDatabase(dbPath);
    try {
      const { user_version: version } = db.prepare('PRAGMA user_version').get();
      assert.equal(version, classroomSchemaVersion);
      assert.ok(version >= 5);

      const account = db
        .prepare('SELECT total_fen, reserved_fen FROM accounts WHERE id = ?')
        .get('account-01');
      assert.equal(account.total_fen, 15_000_000);
      assert.equal(account.reserved_fen, 3_000_000);

      const quote = db
        .prepare('SELECT id, code, ex_factory_fen_per_ton, status FROM quotes WHERE id = ?')
        .get('quote-v4-01');
      assert.equal(quote.id, 'quote-v4-01');
      assert.equal(quote.code, 'QTE-001');
      assert.equal(quote.ex_factory_fen_per_ton, 480_000);
      assert.equal(quote.status, 'ACTIVE');

      assert.equal(db.prepare('SELECT COUNT(*) AS count FROM deposits').get().count, 0);
      assert.equal(db.prepare('SELECT COUNT(*) AS count FROM ledger_entries').get().count, 0);
    } finally {
      db.close();
    }
  });

  // Also confirm a legacy dev v4 database missing quotes.status upgrades cleanly to v5.
  await withDatabaseFile(async (dbPath) => {
    await createV4Database(dbPath, { legacyMissingQuoteStatus: true });
    const db = openClassroomDatabase(dbPath);
    try {
      const { user_version: version } = db.prepare('PRAGMA user_version').get();
      assert.equal(version, classroomSchemaVersion);
      assert.ok(version >= 5);

      const quote = db.prepare('SELECT id, status FROM quotes WHERE id = ?').get('quote-v4-legacy');
      assert.equal(quote.id, 'quote-v4-legacy');
      assert.equal(quote.status, 'ACTIVE');

      assert.equal(db.prepare('SELECT COUNT(*) AS count FROM deposits').get().count, 0);
      assert.equal(db.prepare('SELECT COUNT(*) AS count FROM ledger_entries').get().count, 0);
    } finally {
      db.close();
    }
  });
});

test('first deposit updates balance, writes DEPOSIT ledger entry, syncs ops & buyer bootstrap, and persists across reopen', async () => {
  await withDatabaseFile(async (dbPath) => {
    let firstDeposit;

    await withServer({ dbPath }, async (origin, db) => {
      const res1 = await postDeposit(origin, {
        buyerId: 'buyer-01',
        paymentNo: 'PAY-20261226-001',
        amountFen: 10_000_000,
      });
      assert.equal(res1.status, 201);
      const body1 = await res1.json();
      assert.equal(body1.duplicate, false);
      firstDeposit = body1.deposit;
      assert.match(firstDeposit.id, /^deposit-/);
      assert.equal(firstDeposit.buyerId, 'buyer-01');
      assert.equal(firstDeposit.buyerName, '课堂买家 A');
      assert.equal(firstDeposit.accountId, 'account-01');
      assert.equal(firstDeposit.paymentNo, 'PAY-20261226-001');
      assert.equal(firstDeposit.amountFen, 10_000_000);
      assert.equal(firstDeposit.recordedBy, 'user-ops');
      assert.equal(firstDeposit.recordedByName, '运营同学');
      assert.ok(Date.parse(firstDeposit.createdAt) > 0);

      assert.deepEqual(body1.account, {
        id: 'account-01',
        buyerId: 'buyer-01',
        buyerName: '课堂买家 A',
        status: 'ACTIVE',
        totalFen: 10_000_000,
        reservedFen: 0,
        availableFen: 10_000_000,
      });

      const ledgerRows = db.prepare('SELECT * FROM ledger_entries').all();
      assert.equal(ledgerRows.length, 1);
      assert.match(ledgerRows[0].id, /^ledger-/);
      assert.equal(ledgerRows[0].account_id, 'account-01');
      assert.equal(ledgerRows[0].buyer_id, 'buyer-01');
      assert.equal(ledgerRows[0].entry_type, 'DEPOSIT');
      assert.equal(ledgerRows[0].reference_type, 'DEPOSIT');
      assert.equal(ledgerRows[0].reference_id, firstDeposit.id);
      assert.equal(ledgerRows[0].reference_no, 'PAY-20261226-001');
      assert.equal(ledgerRows[0].amount_fen, 10_000_000);
      assert.equal(ledgerRows[0].balance_total_fen, 10_000_000);
      assert.equal(ledgerRows[0].balance_reserved_fen, 0);
      assert.equal(ledgerRows[0].created_by, 'user-ops');
      assert.equal(ledgerRows[0].created_at, firstDeposit.createdAt);

      // Simulate existing frozen funds and post a second deposit to confirm reservedFen is untouched.
      db.prepare('UPDATE accounts SET reserved_fen = ? WHERE id = ?').run(2_500_000, 'account-01');

      const res2 = await postDeposit(origin, {
        buyerId: 'buyer-01',
        paymentNo: 'PAY-20261226-002',
        amountFen: 5_000_000,
      });
      assert.equal(res2.status, 201);
      const body2 = await res2.json();
      assert.deepEqual(body2.account, {
        id: 'account-01',
        buyerId: 'buyer-01',
        buyerName: '课堂买家 A',
        status: 'ACTIVE',
        totalFen: 15_000_000,
        reservedFen: 2_500_000,
        availableFen: 12_500_000,
      });

      const ledger2 = db
        .prepare('SELECT * FROM ledger_entries WHERE reference_no = ?')
        .get('PAY-20261226-002');
      assert.equal(ledger2.balance_total_fen, 15_000_000);
      assert.equal(ledger2.balance_reserved_fen, 2_500_000);

      // Verify readBootstrap returns identical balances for ops and buyer.
      const opsBootstrap = readBootstrap(db, 'Bearer classroom-ops');
      const buyerBootstrap = readBootstrap(db, 'Bearer classroom-buyer');
      const opsAccount = opsBootstrap.accounts.find((item) => item.buyerId === 'buyer-01');
      assert.deepEqual(opsAccount, buyerBootstrap.account);
      assert.equal(opsAccount.totalFen, 15_000_000);
      assert.equal(opsAccount.reservedFen, 2_500_000);
      assert.equal(opsAccount.availableFen, 12_500_000);
    });

    // Reopen database in a fresh server instance and verify persistence.
    await withServer({ dbPath }, async (origin, db) => {
      const listRes = await fetch(`${origin}/api/deposits`, {
        headers: { Authorization: 'Bearer classroom-ops' },
      });
      assert.equal(listRes.status, 200);
      const listPayload = await listRes.json();
      assert.equal(listPayload.writable, true);
      assert.equal(listPayload.deposits.length, 2);
      assert.equal(listPayload.deposits[0].paymentNo, 'PAY-20261226-002');
      assert.equal(listPayload.deposits[1].id, firstDeposit.id);
      assert.equal(listPayload.deposits[1].paymentNo, 'PAY-20261226-001');

      const buyerBootstrap = readBootstrap(db, 'Bearer classroom-buyer');
      assert.equal(buyerBootstrap.account.totalFen, 15_000_000);
      assert.equal(buyerBootstrap.account.reservedFen, 2_500_000);
      assert.equal(buyerBootstrap.account.availableFen, 12_500_000);
    });
  });
});

test('duplicate paymentNo is idempotent for identical payload and returns 409 CONFLICT for mismatched amount or buyer', async () => {
  await withServer({ dbPath: ':memory:' }, async (origin, db) => {
    db.exec(`
      INSERT INTO buyers (id, name, status) VALUES ('buyer-02', '课堂买家 B', 'APPROVED');
      INSERT INTO accounts (id, buyer_id, status, total_fen, reserved_fen)
      VALUES ('account-02', 'buyer-02', 'ACTIVE', 0, 0);
    `);

    const firstRes = await postDeposit(origin, {
      buyerId: 'buyer-01',
      paymentNo: 'PAY-20261226-DUP',
      amountFen: 10_000_000,
    });
    assert.equal(firstRes.status, 201);
    const first = await firstRes.json();
    assert.equal(first.duplicate, false);

    // Same buyerId + paymentNo (with outer whitespace trimmed) + amountFen -> 200, duplicate: true, no double credit.
    const dupRes = await postDeposit(origin, {
      buyerId: 'buyer-01',
      paymentNo: '  PAY-20261226-DUP  ',
      amountFen: 10_000_000,
    });
    assert.equal(dupRes.status, 200);
    const dup = await dupRes.json();
    assert.equal(dup.duplicate, true);
    assert.equal(dup.deposit.id, first.deposit.id);
    assert.equal(dup.deposit.createdAt, first.deposit.createdAt);
    assert.equal(dup.account.totalFen, 10_000_000);
    assert.equal(dup.account.availableFen, 10_000_000);

    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM deposits').get().count, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM ledger_entries').get().count, 1);

    // Same paymentNo with different amountFen -> 409 CONFLICT, balance unchanged.
    const diffAmountRes = await postDeposit(origin, {
      buyerId: 'buyer-01',
      paymentNo: 'PAY-20261226-DUP',
      amountFen: 5_000_000,
    });
    assert.equal(diffAmountRes.status, 409);
    const diffAmountErr = await diffAmountRes.json();
    assert.equal(diffAmountErr.error.code, 'CONFLICT');
    assert.match(diffAmountErr.error.message, /PAY-20261226-DUP/);

    // Same paymentNo with different buyerId -> 409 CONFLICT, neither buyer balance changes.
    const diffBuyerRes = await postDeposit(origin, {
      buyerId: 'buyer-02',
      paymentNo: 'PAY-20261226-DUP',
      amountFen: 10_000_000,
    });
    assert.equal(diffBuyerRes.status, 409);
    assert.equal((await diffBuyerRes.json()).error.code, 'CONFLICT');

    assert.equal(
      db.prepare('SELECT total_fen FROM accounts WHERE buyer_id = ?').get('buyer-01').total_fen,
      10_000_000,
    );
    assert.equal(
      db.prepare('SELECT total_fen FROM accounts WHERE buyer_id = ?').get('buyer-02').total_fen,
      0,
    );
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM deposits').get().count, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM ledger_entries').get().count, 1);
  });
});

test('deposits endpoints enforce authentication, roles, read-only mode, preconditions, and input validation', async () => {
  await withDatabaseFile(async (dbPath) => {
    const dbInit = openClassroomDatabase(dbPath);
    try {
      dbInit.exec(`
        INSERT INTO buyers (id, name, status) VALUES
          ('buyer-pending', '待审核买家', 'PENDING'),
          ('buyer-no-account', '未开户买家', 'APPROVED'),
          ('buyer-frozen-acc', '冻结账户买家', 'APPROVED');
        INSERT INTO accounts (id, buyer_id, status, total_fen, reserved_fen) VALUES
          ('account-pending', 'buyer-pending', 'ACTIVE', 0, 0),
          ('account-frozen', 'buyer-frozen-acc', 'FROZEN', 0, 0);
      `);
    } finally {
      dbInit.close();
    }

    await withServer({ dbPath }, async (origin, db) => {
      // 401 unauthenticated on GET & POST
      const unauthGet = await fetch(`${origin}/api/deposits`);
      assert.equal(unauthGet.status, 401);
      assert.equal(unauthGet.headers.get('www-authenticate'), 'Bearer');
      assert.equal((await unauthGet.json()).error.code, 'UNAUTHORIZED');

      const unauthPost = await postDeposit(
        origin,
        { buyerId: 'buyer-01', paymentNo: 'PAY-UNAUTH', amountFen: 1000 },
        null,
      );
      assert.equal(unauthPost.status, 401);
      assert.equal(unauthPost.headers.get('www-authenticate'), 'Bearer');
      assert.equal((await unauthPost.json()).error.code, 'UNAUTHORIZED');

      // 403 buyer & seller on GET & POST
      for (const token of ['classroom-buyer', 'classroom-seller']) {
        const getRes = await fetch(`${origin}/api/deposits`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        assert.equal(getRes.status, 403);
        assert.equal((await getRes.json()).error.code, 'FORBIDDEN');

        const postRes = await postDeposit(
          origin,
          { buyerId: 'buyer-01', paymentNo: 'PAY-ROLE', amountFen: 1000 },
          token,
        );
        assert.equal(postRes.status, 403);
        assert.equal((await postRes.json()).error.code, 'FORBIDDEN');
      }

      // 404 unknown buyer
      const unknownBuyer = await postDeposit(origin, {
        buyerId: 'buyer-missing',
        paymentNo: 'PAY-404',
        amountFen: 1000,
      });
      assert.equal(unknownBuyer.status, 404);
      assert.equal((await unknownBuyer.json()).error.code, 'NOT_FOUND');

      // 409 unapproved buyer, buyer without account, buyer with inactive account
      for (const buyerId of ['buyer-pending', 'buyer-no-account', 'buyer-frozen-acc']) {
        const res = await postDeposit(origin, {
          buyerId,
          paymentNo: 'PAY-PRECOND-' + buyerId,
          amountFen: 1000,
        });
        assert.equal(res.status, 409, buyerId);
        assert.equal((await res.json()).error.code, 'CONFLICT');
      }

      // 415 unsupported content-type
      const badContentType = await fetch(`${origin}/api/deposits`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer classroom-ops',
          'Content-Type': 'text/plain',
        },
        body: JSON.stringify({ buyerId: 'buyer-01', paymentNo: 'PAY-CT', amountFen: 1000 }),
      });
      assert.equal(badContentType.status, 415);
      assert.equal((await badContentType.json()).error.code, 'UNSUPPORTED_MEDIA_TYPE');

      // 413 payload too large (> 16384 bytes)
      const tooLarge = await postDeposit(
        origin,
        JSON.stringify({ buyerId: 'buyer-01', paymentNo: 'A'.repeat(20000), amountFen: 1000 }),
      );
      assert.equal(tooLarge.status, 413);
      assert.equal((await tooLarge.json()).error.code, 'TOO_LARGE');

      // 400 malformed JSON
      const malformed = await postDeposit(origin, '{bad json');
      assert.equal(malformed.status, 400);
      assert.equal((await malformed.json()).error.code, 'INVALID_INPUT');

      // 400 invalid inputs & extra fields
      for (const badBody of [
        [],
        null,
        { buyerId: '', paymentNo: 'PAY-1', amountFen: 1000 },
        { buyerId: '   ', paymentNo: 'PAY-1', amountFen: 1000 },
        { buyerId: 123, paymentNo: 'PAY-1', amountFen: 1000 },
        { buyerId: 'buyer-01', paymentNo: '', amountFen: 1000 },
        { buyerId: 'buyer-01', paymentNo: '   ', amountFen: 1000 },
        { buyerId: 'buyer-01', paymentNo: 'PAY 001', amountFen: 1000 },
        { buyerId: 'buyer-01', paymentNo: 'PAY\t001', amountFen: 1000 },
        { buyerId: 'buyer-01', paymentNo: 'PAY\u0000001', amountFen: 1000 },
        { buyerId: 'buyer-01', paymentNo: 'P'.repeat(65), amountFen: 1000 },
        { buyerId: 'buyer-01', paymentNo: 'PAY-ZERO', amountFen: 0 },
        { buyerId: 'buyer-01', paymentNo: 'PAY-NEG', amountFen: -100 },
        { buyerId: 'buyer-01', paymentNo: 'PAY-FLOAT', amountFen: 12.5 },
        { buyerId: 'buyer-01', paymentNo: 'PAY-STR', amountFen: '1000' },
        { buyerId: 'buyer-01', paymentNo: 'PAY-HUGE', amountFen: 100_000_000_001 },
        { buyerId: 'buyer-01', paymentNo: 'PAY-EXTRA', amountFen: 1000, extra: true },
      ]) {
        const res = await postDeposit(origin, badBody);
        assert.equal(res.status, 400, JSON.stringify(badBody));
        assert.equal((await res.json()).error.code, 'INVALID_INPUT');
      }

      // 400 safe integer overflow when account total + amountFen exceeds Number.MAX_SAFE_INTEGER
      db.prepare('UPDATE accounts SET total_fen = ? WHERE id = ?').run(
        Number.MAX_SAFE_INTEGER,
        'account-01',
      );
      const overflowRes = await postDeposit(origin, {
        buyerId: 'buyer-01',
        paymentNo: 'PAY-OVERFLOW',
        amountFen: 1,
      });
      assert.equal(overflowRes.status, 400);
      assert.equal((await overflowRes.json()).error.code, 'INVALID_INPUT');
      // Restore balance to 0 and verify zero deposits/ledger entries were written.
      db.prepare('UPDATE accounts SET total_fen = 0 WHERE id = ?').run('account-01');
      assert.equal(db.prepare('SELECT COUNT(*) AS count FROM deposits').get().count, 0);
      assert.equal(db.prepare('SELECT COUNT(*) AS count FROM ledger_entries').get().count, 0);
    });

    // Read-only mode blocks POST with 403 READ_ONLY while GET returns writable: false
    await withServer({ dbPath, readOnly: true }, async (origin, db) => {
      const writeRes = await postDeposit(origin, {
        buyerId: 'buyer-01',
        paymentNo: 'PAY-RO',
        amountFen: 1000,
      });
      assert.equal(writeRes.status, 403);
      assert.equal((await writeRes.json()).error.code, 'READ_ONLY');

      const readRes = await fetch(`${origin}/api/deposits`, {
        headers: { Authorization: 'Bearer classroom-ops' },
      });
      assert.equal(readRes.status, 200);
      const payload = await readRes.json();
      assert.equal(payload.writable, false);
      assert.deepEqual(payload.deposits, []);

      assert.equal(
        db.prepare('SELECT total_fen FROM accounts WHERE id = ?').get('account-01').total_fen,
        0,
      );
    });
  });
});
