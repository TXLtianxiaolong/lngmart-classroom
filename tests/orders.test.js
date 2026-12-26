import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './trade-helper.js';
test('并发重发、丢响应重试、新购与余额竞争', async (t) => {
  const { api, quote, pay, buy, count, db } = await fixture(t);
  await pay(16000000);
  const data = await quote();
  const [a, b] = await Promise.all([buy(data), buy(data)]);
  assert.equal(a.id, b.id);
  assert.equal(count('ledger'), 2);
  assert.equal((await api('buyer', 'bootstrap')).account.availableFen, 8000000);
  await api('buyer', 'orders', { ...data, quantityKg: 1 }, 409);
  const results = await Promise.all(
    ['2', '3'].map((requestId) => api('buyer', 'orders', { ...data, requestId }, [200, 409])),
  );
  assert.equal(results.filter((r) => r.order).length, 1);
  db.exec('UPDATE quotes SET expires_at=1');
  assert.equal((await buy(data)).id, a.id);
  assert.equal(count('orders'), 2);
  assert.equal(count('ledger'), 3);
});
test('调价、余额不足及写流水失败无半笔写入', async (t) => {
  const { api, quote, pay, count, db } = await fixture(t);
  const data = await quote();
  await api('buyer', 'orders', data, 409);
  await pay();
  db.exec('UPDATE quotes SET factory_fen_per_ton=390000');
  await api('buyer', 'orders', data, 409);
  db.exec(
    "UPDATE quotes SET factory_fen_per_ton=380000;CREATE TRIGGER fail BEFORE INSERT ON ledger BEGIN SELECT RAISE(ABORT,'test');END",
  );
  await api('buyer', 'orders', data, 500);
  assert.equal(count('orders'), 0);
  assert.equal(count('ledger'), 1);
  assert.equal((await api('buyer', 'bootstrap')).account.reservedFen, 0);
});
test('重启后交易快照与双方权限、状态', async (t) => {
  const { pay, buy, db, start, stop } = await fixture(t);
  await pay();
  const order = await buy(),
    path = 'orders/' + order.id;
  assert.equal(order.status, 'PENDING');
  await stop();
  db.exec(
    "UPDATE quotes SET factory_fen_per_ton=333333;INSERT INTO sellers VALUES('s2','other'); INSERT INTO identities VALUES('other','seller','s2','other','classroom-other')",
  );
  const read = await start(true);
  for (const role of ['buyer', 'seller']) {
    const { orders } = await read(role, 'orders');
    assert.equal(orders[0].orderNo, order.id);
    assert.equal(orders[0].factoryFenPerTon, 380000);
  }
  await read('seller', path + '/accept', {}, 403);
  const write = await start();
  await write('other', path, undefined, 404);
  await write('ops', path, undefined, 403);
  await write('other', path + '/accept', {}, 404);
  await write('buyer', path + '/accept', {}, 403);
  await write('seller', path + '/start', {}, 409);
  assert.equal((await write('seller', path + '/accept', {})).order.status, 'ACCEPTED');
  await write('seller', path + '/accept', {}, 409);
  assert.equal((await write('seller', path + '/start', {})).order.status, 'DELIVERING');
});
