import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './trade-helpers.js';

test('01-A 零余额按站点核实运费和报价，卖家能回查同一次发布', async (t) => {
  const f = await fixture(t);
  const q = await f.quote({ requestId: 'one' });
  assert.deepEqual(await f.quote({ requestId: 'one' }), q);
  const list = await f.api('seller', '/quotes');
  assert.equal(list.data.quotes.length, 1);
  const path = '/quotes?deliveryAddressId=address-01';
  const {
    data: {
      quotes: [a],
    },
  } = await f.api('buyer', path);
  assert.equal(a.priceFenPerTon, 500000);
  assert.equal(a.freightFenPerTon, 20000);
  assert.equal(a.id, q.id);
  f.db.exec("UPDATE routes SET freight_fen_per_ton=22000 WHERE id='route-01'");
  assert.equal((await f.api('buyer', path)).data.quotes[0].priceFenPerTon, 502000);
  f.advance(86400000);
  assert.deepEqual((await f.api('buyer', path)).data.quotes, []);
});
test('01-B 权属、状态、无线路、期限、非法价格', async (t) => {
  const f = await fixture(t);
  const body = await f.quote();
  f.db.exec(`INSERT INTO buyers VALUES('foreign','乙','APPROVED');
 INSERT INTO delivery_addresses(id,buyer_id,name,address,status) VALUES
 ('x','foreign','他站','外部','APPROVED'),('y','buyer-01','无线路','本地','APPROVED');`);
  assert.equal((await f.api('buyer', '/quotes?deliveryAddressId=x')).status, 404);
  assert.deepEqual((await f.api('buyer', '/quotes?deliveryAddressId=y')).data.quotes, []);
  const path = '/quotes?deliveryAddressId=address-01';
  for (const table of ['routes', 'source_sites']) {
    f.db.exec('UPDATE ' + table + " SET status='DISABLED'");
    assert.deepEqual((await f.api('buyer', path)).data.quotes, []);
    if (table === 'source_sites')
      assert.equal((await f.api('seller', '/quotes', body)).status, 409);
    f.db.exec('UPDATE ' + table + " SET status='ENABLED'");
  }
  for (const params of [
    { exFactoryFenPerTon: -1 },
    { exFactoryFenPerTon: 0 },
    { exFactoryFenPerTon: 12.34 },
    { expiresAt: new Date(f.now()).toISOString() },
    { expiresAt: '2099-02-30T13:00:00Z' },
  ]) {
    assert.equal((await f.api('seller', '/quotes', { ...body, ...params })).status, 400);
  }
  assert.equal(
    (await f.api('seller', '/quotes', { ...body, sourceSiteId: 'missing' })).status,
    404,
  );
  assert.equal((await f.api('buyer', '/quotes', body)).status, 403);
  assert.equal((await f.api('seller', '/quotes')).data.quotes.length, 1);
});
