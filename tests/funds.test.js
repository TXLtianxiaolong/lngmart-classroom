import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './trade-helper.js';
import { account, release } from '../server/funds.js';
test('差一分拒绝，刚好足额，释放仅限本单', async (t) => {
  const { quote, pay, api, buy, db, count } = await fixture(t);
  await pay(7999999);
  const data = await quote();
  await api('buyer', 'orders', data, 409);
  assert.equal(count('orders'), 0);
  await pay(8000001, 'p2');
  const a = await buy(data),
    b = await buy({ ...data, requestId: '2' });
  assert.equal(account(db, a.buyerId).availableFen, 0);
  db.exec('BEGIN IMMEDIATE');
  release(db, a, 8000000);
  assert.throws(() => release(db, a, 8000000));
  db.exec('COMMIT');
  assert.equal(account(db, b.buyerId).reservedFen, b.reservedFen);
});
