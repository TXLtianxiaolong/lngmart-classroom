import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openClassroomDatabase } from '../server/database.js';
import { transaction } from '../server/trade/commands.js';
import { account, adjust, freeze, held, release, settle } from '../server/trade/funds.js';

const buyerId = 'buyer-01';
const first = { id: 'order-a', buyerId };
const second = { id: 'order-b', buyerId };

function fixture(t) {
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  db.exec('UPDATE accounts SET total_fen = 15000000, reserved_fen = 1000000');
  db.prepare('INSERT INTO opening_reserves VALUES (?,?)').run(buyerId, 1000000);
  return { db, identity: { id: 'user-buyer', role: 'buyer' }, now: new Date().toISOString() };
}

test('按单追加冻结与解冻始终保留期初及其他单占用', (t) => {
  const ctx = fixture(t);
  const { db } = ctx;
  transaction(db, () => {
    freeze(ctx, first, 10000000, 'FREEZE');
    freeze(ctx, second, 1000000, 'FREEZE');
    freeze(ctx, first, 500000, 'EXTRA_FREEZE');
    freeze(ctx, first, 100000, 'TERMINATION_FREEZE');
  });
  assert.equal(held(db, first.id), 10600000);
  assert.equal(account(db, buyerId).reservedFen, 12600000);
  assert.throws(() => transaction(db, () => freeze(ctx, first, 2500000, 'EXTRA_FREEZE')), {
    code: 'INSUFFICIENT_FUNDS',
  });
  transaction(db, () => release(ctx, first));
  transaction(db, () => release(ctx, first));
  assert.equal(account(db, buyerId).availableFen, 13000000);
  assert.equal(held(db, second.id), 1000000);
  assert.equal(held(db, first.id), 0);
  transaction(db, () => settle(ctx, second, 900000));
  assert.equal(account(db, buyerId).totalFen, 14100000);
  assert.equal(account(db, buyerId).reservedFen, 1000000);
  const flows = db.prepare('SELECT type FROM ledger_entries ORDER BY id').all();
  assert.deepEqual(
    flows.map((item) => item.type),
    ['FREEZE', 'FREEZE', 'EXTRA_FREEZE', 'TERMINATION_FREEZE', 'RELEASE', 'RELEASE', 'DEBIT'],
  );
});

test('资金变更随外层事务回滚，原有冻结不能被结算或调整挪用', (t) => {
  const ctx = fixture(t);
  const { db } = ctx;
  transaction(db, () => freeze(ctx, first, 10000000, 'FREEZE'));
  const before = account(db, buyerId);
  const operations = [
    () => freeze(ctx, second, 500000, 'FREEZE'),
    () => freeze(ctx, first, 500000, 'EXTRA_FREEZE'),
    () => freeze(ctx, first, 500000, 'TERMINATION_FREEZE'),
    () => release(ctx, first),
    () => settle(ctx, first, 9900000),
    () => adjust(ctx, second, 'adjust-1', 100000),
    () => adjust(ctx, second, 'adjust-2', -100000),
  ];
  for (const change of operations) {
    assert.throws(
      () =>
        transaction(db, () => {
          change();
          throw new Error('中断');
        }),
      /中断/,
    );
    assert.deepEqual(account(db, buyerId), before);
    assert.equal(held(db, first.id), 10000000);
    assert.equal(held(db, second.id), 0);
    assert.equal(db.prepare('SELECT count(*) AS n FROM ledger_entries').get().n, 1);
  }
  assert.throws(() => transaction(db, () => settle(ctx, first, 10000001)), {
    code: 'HOLD_CONFLICT',
  });
  assert.throws(() => transaction(db, () => adjust(ctx, second, 'adjust-3', 4000001)), {
    code: 'INSUFFICIENT_FUNDS',
  });
  assert.deepEqual(account(db, buyerId), before);
});
