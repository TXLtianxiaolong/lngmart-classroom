import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './trade-helpers.js';
async function draft(f) {
  return {
    quoteId: (await f.quote()).id,
    contactPhone: '13800000001',
    contactName: '乙',
    deliveryAddressId: 'address-01',
    orderedKg: 20000,
    arrivalDueAt: new Date(f.now() + 86400000).toISOString(),
    priceFenPerTon: 500000,
  };
}
function count(f, table = 'orders') {
  return f.db.prepare('SELECT count(*) AS n FROM ' + table).get().n;
}
test('01-B 旧报价、失效线路或货源不建单，运费变更须确认', async (t) => {
  const f = await fixture(t);
  await f.deposit();
  const body = await draft(f);
  assert.equal(
    (await f.api('buyer', '/orders', { ...body, stationVersion: 'superseded' })).status,
    409,
  );
  for (const table of ['routes', 'source_sites']) {
    f.db.exec('UPDATE ' + table + " SET status='DISABLED'");
    assert.equal((await f.api('buyer', '/orders', body)).data.error.code, 'REQUOTE');
    f.db.exec('UPDATE ' + table + " SET status='ENABLED'");
  }
  f.db.exec('UPDATE routes SET freight_fen_per_ton=22000');
  const changed = await f.api('buyer', '/orders', body);
  assert.match(changed.data.error.message, /5020/);
  assert.equal(count(f), 0);
  assert.equal(count(f, 'ledger_entries'), 1);
  const updated = await f.post('buyer', '/orders', { ...body, priceFenPerTon: 502000 });
  assert.equal(updated.heldFen, 10040000);
  f.advance(86400000);
  assert.equal((await f.api('buyer', '/orders', body)).data.error.code, 'REQUOTE');
});
test('03-B 缺口、等额、资格、时间、联系人、吨位及金额防伪', async (t) => {
  const f = await fixture(t);
  await f.deposit(90000);
  const body = await draft(f);
  const first = await f.api('buyer', '/orders', body);
  assert.match(first.data.error.message, /10,000/);
  await f.deposit(10000);
  for (const overrides of [
    { contactPhone: '12' },
    { contactName: ' ' },
    { orderedKg: 0 },
    { orderedKg: 1.2 },
    { arrivalDueAt: null },
    { arrivalDueAt: new Date(f.now()).toISOString() },
    { estimatedFen: 1 },
    { priceFenPerTon: 1 },
    { deliveryAddressId: 'unknown' },
  ]) {
    assert.ok((await f.api('buyer', '/orders', { ...body, ...overrides })).status >= 400);
  }
  assert.equal(count(f), 0);
  f.db.exec("UPDATE contracts SET status='EXPIRED'");
  assert.equal((await f.api('buyer', '/orders', body)).status, 409);
  f.db.exec("UPDATE contracts SET status='ACTIVE'");
  assert.equal((await f.post('buyer', '/orders', body)).account.availableFen, 0);
});
test('03-A、03-C 同一余额并发建单与原请求重试只冻结一次', async (t) => {
  const f = await fixture(t);
  await f.deposit();
  const data = await draft(f);
  const attempts = [
    { ...data, requestId: 'a' },
    { ...data, requestId: 'b' },
  ];
  const results = await Promise.all(attempts.map((v) => f.api('buyer', '/orders', v)));
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  const i = results.findIndex((r) => r.status === 200);
  const retry = await f.post('buyer', '/orders', attempts[i]);
  assert.equal(retry.id, results[i].data.id);
  assert.equal(retry.account.availableFen, 2000000);
  assert.equal(count(f), 1);
  assert.equal(count(f, 'ledger_entries'), 2);
});
test('03-D 默认联系人和订单快照独立，保存后修改不影响历史订单', async (t) => {
  const f = await fixture(t);
  const path = '/delivery-addresses/address-01/contact';
  assert.equal((await f.api('buyer', path)).data.contactName, '');
  for (const name of ['甲', '丙']) {
    const contact = { contactName: name, contactPhone: '13800000000' };
    assert.equal((await f.api('buyer', path, contact, 'PUT')).status, 200);
    if (name === '甲') {
      await f.deposit();
      await f.post('buyer', '/orders', await draft(f));
    }
    assert.deepEqual((await f.api('buyer', path)).data, contact);
  }
  f.db.exec("UPDATE delivery_addresses SET address='新址'");
  const current = (await f.api('buyer', '/orders')).data.orders[0];
  assert.equal(current.contactName, '乙');
  assert.notEqual(current.station.address, '新址');
});
