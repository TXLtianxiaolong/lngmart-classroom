import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './trade-helpers.js';
import { begin, evidence } from './fulfillment-helpers.js';
test('共用-A 无身份、方法、角色与静态边界', async (t) => {
  const f = await fixture(t, { setupKey: 'private' });
  for (const token of [null, 'private', 'expired'])
    assert.equal((await f.api(token, '/orders')).status, 401);
  assert.equal((await f.api('ops', '/orders')).status, 403);
  assert.equal((await f.api('buyer', '/quotes', {}, 'DELETE')).status, 405);
  assert.equal((await f.api('seller', '/ledger')).status, 403);
  assert.equal((await f.api('buyer', '/setup')).status, 403);
  assert.equal((await f.api('seller', '/delivery-addresses/address-01/contact')).status, 403);
  assert.equal((await f.api('seller', '/orders', {})).status, 403);
  for (const path of [
    '/server/trade/core.js',
    '/trade/server.js',
    '/output/contract.txt',
    '/server/migrations/004-trade.sql',
    '/api/orders/sample/unknown',
  ])
    assert.equal((await fetch(f.origin + path)).status, 404);
  for (const file of [
    'client.js',
    'components.js',
    'orders.js',
    'order-ui.js',
    'order-actions.js',
    'order-details.js',
    'quotes.js',
    'deposits.js',
    'ledger.js',
    'trade.css',
    'orders.css',
  ])
    assert.equal((await fetch(f.origin + '/trade/' + file)).status, 200, file);
});
test('其他企业不能跨单读取或操作，运营没有履约权限', async (t) => {
  const f = await fixture(t);
  f.db.exec(`INSERT INTO buyers VALUES('b','买乙','APPROVED');
 INSERT INTO sellers VALUES('s','卖乙');
 INSERT INTO ops_organizations VALUES('o','运营乙');
 INSERT INTO identities VALUES('b','buyer','b','乙','b'),('s','seller','s','乙','s'),('o','ops','o','乙','o')`);
  await f.deposit();
  const loading = await begin(f, await f.order());
  const path = '/orders/' + loading.id;
  const ev = await evidence(f, loading, 'load');
  for (const role of ['s', 'b']) {
    assert.equal((await f.api(role, path)).status, 404);
    assert.deepEqual((await f.api(role, '/orders')).data.orders, []);
    assert.equal((await f.api(role, path + '/evidence/' + ev)).status, 404);
    assert.equal(
      (await f.api(role, path + '/request-help', { expectedVersion: loading.version })).status,
      404,
    );
  }
  assert.equal((await f.api('s', '/quotes')).data.quotes.length, 0);
  assert.equal((await f.api('b', '/quotes?deliveryAddressId=address-01')).status, 404);
  for (const method of ['GET', 'PUT'])
    assert.equal(
      (
        await f.api(
          'b',
          '/delivery-addresses/address-01/contact',
          method === 'GET' ? undefined : {},
          method,
        )
      ).status,
      404,
    );
  for (const endpoint of [
    '/bootstrap',
    '/ledger',
    '/coordination',
    '/deposits',
    '/fund-reviews',
    '/settlements/' + loading.id + '/summary',
  ])
    assert.equal((await f.api('o', endpoint)).status, 403);
  assert.equal((await f.api('ops', path + '/evidence/' + ev)).status, 404);
  assert.equal((await f.api('ops', path + '/confirm', {})).status, 403);
  assert.equal(f.db.prepare('SELECT reserved_fen FROM accounts').get().reserved_fen, 10000000);
});
test('只读实例允许查询，不可提交', async (t) => {
  const f = await fixture(t, { readOnly: true });
  assert.equal((await f.api('buyer', '/orders')).status, 200);
  assert.equal((await f.api('buyer', '/bootstrap')).data.tradeWritable, false);
  for (const [role, path] of [
    ['buyer', '/orders'],
    ['seller', '/quotes'],
    ['ops', '/deposits'],
  ])
    assert.equal((await f.api(role, path, {})).status, 403);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM command_results').get().n, 0);
});
