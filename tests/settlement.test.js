import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { runBuyerTool } from '../server/ai/buyer-tools.js';
import { runSellerTool } from '../server/ai/seller-tools.js';
import { openClassroomDatabase } from '../server/database.js';
import { createClassroomServer } from '../server/index.js';

async function fixture(t, total = 30000000) {
  const directory = mkdtempSync(join(tmpdir(), 'lng-settlement-'));
  const dbPath = join(directory, 'orders.sqlite');
  const db = openClassroomDatabase(dbPath);
  const servers = [];
  t.after(async () => {
    for (const server of servers) await new Promise((resolve) => server.close(resolve));
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  db.prepare('UPDATE accounts SET total_fen = ?').run(total);
  db.exec(`INSERT INTO quotes (id,code,seller_id,source_site_id,ex_factory_fen_per_ton,valid_until,status,created_at)
    VALUES ('q','QTE-001','seller-01','source-01',480000,'2099-12-30T15:59:00.000Z','ACTIVE','2026-12-01T00:00:00.000Z')`);
  async function start(readOnly = false) {
    const server = createClassroomServer({ dbPath, readOnly });
    servers.push(server);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return async (role, path, expected = 200, { body, key, method = 'POST' } = {}) => {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/api/orders${path}`, {
        method,
        headers: {
          ...(role && { Authorization: 'Bearer classroom-' + role }),
          ...(key && { 'Idempotency-Key': key }),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      });
      const result = await res.json();
      assert.equal(res.status, expected, path + ' ' + JSON.stringify(result));
      return result;
    };
  }
  const request = await start();
  async function deliver(loadedTons = 20) {
    const { order } = await request('buyer', '', 201, {
      body: {
        quoteId: 'q',
        deliveryAddressId: 'address-01',
        plannedTons: 20,
        requiredArrivalAt: '2099-06-15T08:00:00.000Z',
      },
    });
    const path = '/' + order.id;
    await request('seller', path + '/accept');
    await request('seller', path + '/start');
    await request('seller', path + '/fulfill', 200, {
      body: {
        loadedTons,
        unloadedTons: 19.9,
        loadingVoucherNo: 'LD',
        unloadingVoucherNo: 'UL',
      },
    });
    return path;
  }
  const snapshot = () =>
    ['orders', 'accounts', 'ledger_entries'].map((table) =>
      db.prepare('SELECT * FROM ' + table).all(),
    );
  return { db, request, deliver, start, snapshot };
}

test('fresh v8 and upgraded v7 preserve pending deliveries, balances and entries on restart', async (t) => {
  const { db, deliver, start, snapshot } = await fixture(t);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 8);
  const path = await deliver();
  const before = snapshot();
  db.exec(`DROP INDEX idx_orders_seller_confirm_idempotency;
    ALTER TABLE orders DROP COLUMN confirm_idempotency_key;
    ALTER TABLE orders DROP COLUMN seller_confirmed_at;
    ALTER TABLE orders DROP COLUMN buyer_confirmed_at;
    PRAGMA user_version=7;`);
  const request = await start();
  assert.deepEqual(snapshot(), before);
  const assistants = () => [
    runBuyerTool(db, 'buyer-01', 'list_buyer_orders'),
    runSellerTool(db, 'seller-01', 'list_orders'),
  ];
  await request('buyer', path + '/buyer-confirm');
  for (const result of assistants()) {
    assert.match(result.reply, /待卖家确认/);
    assert.match(result.items[0].value, /预计结算/);
    assert.ok(result.items[0].buyerConfirmedAt);
  }
  await request('seller', path + '/confirm');
  for (const result of assistants()) {
    assert.match(result.reply, /已完成/);
    assert.match(result.reply, /实扣 100,000.00 元/);
    assert.ok(result.items[0].sellerConfirmedAt);
    assert.equal(result.items[0].settledFen, 10000000);
  }
  const settled = snapshot();
  const restarted = await start();
  const { orders } = await restarted('buyer', '', 200, { method: 'GET' });
  assert.equal(orders[0].settledFen, 10000000);
  assert.deepEqual(snapshot(), settled);
});

test('buyer signs without moving funds, concurrent seller confirmations settle once and preserve other holds', async (t) => {
  const { db, request, deliver, snapshot } = await fixture(t);
  const path = await deliver(19.9);
  const other = await deliver();
  const before = snapshot();
  const { order } = await request('buyer', path + '/buyer-confirm', 200, { body: {} });
  assert.equal(order.status, 'PENDING_SELLER_CONFIRM');
  assert.ok(order.buyerConfirmedAt);
  assert.equal(order.sellerConfirmedAt, null);
  assert.equal(order.settledFen, null);
  assert.deepEqual(snapshot().slice(1), before.slice(1));
  const confirm = () => request('seller', path + '/confirm', 200, { key: 'key-1' });
  const results = await Promise.all([confirm(), confirm()]);
  assert.deepEqual(results.map((r) => r.duplicate).sort(), [false, true]);
  const finished = results[0].order;
  assert.deepEqual(results[1].order, finished);
  assert.equal(finished.status, 'COMPLETED');
  assert.equal(finished.settledFen, 9950000);
  assert.equal(finished.frozenFen, 0);
  assert.ok(finished.sellerConfirmedAt);
  assert.equal(finished.buyerConfirmedAt, order.buyerConfirmedAt);
  for (const result of results) {
    assert.equal('account' in result, false);
    assert.ok(!JSON.stringify(result).includes('key-1'));
  }
  for (const role of ['seller', 'buyer']) {
    const data = await request(role, '', 200, { method: 'GET' });
    assert.equal(data.writable, true);
    assert.deepEqual(
      data.orders.find((o) => o.id === order.id),
      finished,
    );
  }
  assert.deepEqual(
    Object.values(db.prepare('SELECT total_fen,reserved_fen FROM accounts').get()),
    [20050000, 10000000],
  );
  assert.deepEqual(
    db
      .prepare(
        `SELECT entry_type, amount_fen, balance_total_fen, balance_reserved_fen, created_by
      FROM ledger_entries WHERE reference_no = ? ORDER BY rowid`,
      )
      .all(order.orderNo)
      .map(Object.values),
    [
      ['FREEZE', 10000000, 30000000, 10000000, 'user-buyer'],
      ['UNFREEZE', 10000000, 30000000, 10000000, 'user-seller'],
      ['DEDUCT', 9950000, 20050000, 10000000, 'user-seller'],
    ],
  );
  await request('buyer', other + '/buyer-confirm');
  const after = snapshot();
  await request('seller', path + '/confirm', 409);
  await request('seller', path + '/confirm', 409, { key: 'key-2' });
  await request('seller', other + '/confirm', 409, { key: 'key-1' });
  assert.deepEqual(snapshot(), after);
});

test('invalid role, ownership, payload, method, read-only instance and skipped steps cannot mutate orders', async (t) => {
  const { db, request, deliver, start, snapshot } = await fixture(t);
  const path = await deliver();
  db.exec(`INSERT INTO buyers VALUES ('buyer-02','B','APPROVED');
    INSERT INTO sellers VALUES ('seller-02','S');
    INSERT INTO identities VALUES ('b2','buyer','buyer-02','B','classroom-b2'),('s2','seller','seller-02','S','classroom-s2')`);
  const readOnly = await start(true);
  const before = snapshot();
  for (const [role, action, wrong, other] of [
    ['buyer', '/buyer-confirm', 'seller', 'b2'],
    ['seller', '/confirm', 'buyer', 's2'],
  ]) {
    const endpoint = path + action;
    await request(null, endpoint, 401);
    await request(wrong, endpoint, 403);
    await request('ops', endpoint, 403);
    await request(other, endpoint, 404);
    await request(role, '/missing' + action, 404);
    await request(role, endpoint, 405, { method: 'GET' });
    await request(role, endpoint, 400, { body: { settlementFen: 1 } });
    assert.equal((await readOnly(role, endpoint, 403)).error.code, 'READ_ONLY');
    assert.equal((await readOnly(role, '', 200, { method: 'GET' })).writable, false);
  }
  await request('seller', path + '/confirm', 400, { key: 'x'.repeat(129) });
  await request('seller', path + '/confirm', 409);
  assert.deepEqual(snapshot(), before);
  await request('buyer', path + '/buyer-confirm');
  const confirmed = snapshot();
  await request('buyer', path + '/buyer-confirm', 409);
  assert.deepEqual(snapshot(), confirmed);
});

test('excess weight cannot consume other holds, top-up allows retry, failed deduction rolls back', async (t) => {
  const { db, request, deliver, snapshot } = await fixture(t, 20000000);
  const path = await deliver(21);
  await deliver();
  await request('buyer', path + '/buyer-confirm');
  const endpoint = path + '/confirm';
  const before = snapshot();
  assert.equal((await request('seller', endpoint, 409)).error.code, 'INSUFFICIENT_BALANCE');
  assert.deepEqual(snapshot(), before);
  db.exec("UPDATE accounts SET total_fen=20500000,status='DISABLED'");
  await request('seller', endpoint, 409);
  db.exec("UPDATE accounts SET status='ACTIVE', reserved_fen=0");
  await request('seller', endpoint, 409);
  db.exec(`UPDATE accounts SET reserved_fen=20000000;
    CREATE TRIGGER fail_deduction BEFORE INSERT ON ledger_entries WHEN NEW.entry_type='DEDUCT'
    BEGIN SELECT RAISE(ABORT,'test deduction failure'); END;`);
  const toppedUp = snapshot();
  await request('seller', endpoint, 500);
  assert.deepEqual(snapshot(), toppedUp);
  db.exec('DROP TRIGGER fail_deduction');
  assert.equal((await request('seller', endpoint)).order.settledFen, 10500000);
  await request('seller', endpoint, 409);
  assert.deepEqual(
    Object.values(db.prepare('SELECT total_fen,reserved_fen FROM accounts').get()),
    [10000000, 10000000],
  );
});
