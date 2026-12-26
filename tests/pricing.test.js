import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './trade-helper.js';
import { amount } from '../server/pricing.js';
test('整单四舍五入，拒绝非整千克及不安全金额', () => {
  assert.equal(amount(400050, 1010), 404051);
  for (const kg of [1.1, 0, -1, Number.MAX_SAFE_INTEGER]) assert.throws(() => amount(400050, kg));
});
test('有效原报价允许晚到站，三价变化需确认', async (t) => {
  const { quote, pay, buy, db, api, count } = await fixture(t);
  await pay(16000000);
  const data = await quote();
  await quote(390000);
  db.exec('UPDATE routes SET freight_fen_per_ton=30000');
  const { error } = await api('buyer', 'orders', data, 409);
  assert.equal(error.code, 'PRICE_CHANGED');
  assert.equal(error.latest.estimatedFen, 8200000);
  assert.equal(count('orders'), 0);
  const { factoryFenPerTon, freightFenPerTon, deliveredFenPerTon } = error.latest;
  assert.equal(
    (await buy({ ...data, factoryFenPerTon, freightFenPerTon, deliveredFenPerTon })).estimatedFen,
    8200000,
  );
  await pay(200000, 'topup');
  data.requestId = 'next';
  db.exec('UPDATE routes SET freight_fen_per_ton=20000');
  assert.equal((await buy(data)).estimatedFen, 8000000);
});
test('归属、合同、货源、线路及到期均重验', async (t) => {
  const { quote, pay, api, db, count } = await fixture(t);
  await pay();
  const data = await quote();
  db.exec(
    "INSERT INTO buyers VALUES('other','其他企业','APPROVED'); INSERT INTO delivery_addresses(id,buyer_id,name,address,status) VALUES('other','other','其他站','其他地址','APPROVED')",
  );
  await api('buyer', 'orders', { ...data, deliveryAddressId: 'other' }, 400);
  for (const [table, assignment, original] of [
    ['routes', "status='DISABLED'", "status='ENABLED'"],
    ['contracts', "status='SUSPENDED'", "status='ACTIVE'"],
    ['source_sites', "status='DISABLED'", "status='ENABLED'"],
    ['quotes', 'expires_at=1', 'expires_at=1'],
  ]) {
    db.exec('UPDATE ' + table + ' SET ' + assignment);
    await api('buyer', 'orders', data, 409);
    db.exec('UPDATE ' + table + ' SET ' + original);
  }
  assert.equal(count('orders'), 0);
});
