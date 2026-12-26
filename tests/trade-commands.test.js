import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture } from './trade-helpers.js';
test('重复请求守卫与写入中断，回滚订单、冻结、流水及回执', async (t) => {
  const f = await fixture(t);
  await f.deposit();
  const q = await f.quote();
  const before = f.db.prepare('SELECT count(*) AS n FROM command_results').get().n;
  f.db.exec(`CREATE TRIGGER stop_receipt BEFORE INSERT ON command_results WHEN NEW.path='/orders'
 BEGIN SELECT RAISE(ABORT,'interrupted'); END;`);
  const body = {
    requestId: 'first',
    quoteId: q.id,
    orderedKg: 20000,
    priceFenPerTon: 500000,
    contactName: '甲',
    contactPhone: '13800000000',
    deliveryAddressId: 'address-01',
    arrivalDueAt: q.expiresAt,
  };
  const error = t.mock.method(console, 'error', () => {});
  assert.equal((await f.api('buyer', '/orders', body)).status, 500);
  assert.match(error.mock.calls[0].arguments[0].message, /interrupted/);
  error.mock.restore();
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM command_results').get().n, before);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM orders').get().n, 0);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM ledger_entries').get().n, 1);
  assert.equal(f.db.prepare('SELECT reserved_fen FROM accounts').get().reserved_fen, 0);
  f.db.exec('DROP TRIGGER stop_receipt');
  const o = await f.post('buyer', '/orders', body);
  assert.deepEqual(await f.post('buyer', '/orders', body), o);
  assert.equal((await f.api('buyer', '/orders', { ...body, orderedKg: 3000 })).status, 409);
  await f.act('seller', o, 'accept');
  const stale = await f.api('buyer', '/orders/' + o.id + '/cancel', { expectedVersion: o.version });
  assert.equal(stale.data.error.code, 'STALE');
  assert.equal(f.db.prepare('SELECT reserved_fen FROM accounts').get().reserved_fen, 10000000);
});
