import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClassroomServer } from '../server/index.js';
import { openClassroomDatabase } from '../server/database.js';

const image =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'lng-'));
  const dbPath = join(dir, 'test.sqlite');
  let server;
  async function restart(readOnly = false) {
    if (server) await new Promise((resolve) => server.close(resolve));
    server = createClassroomServer({ dbPath, readOnly });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
  }
  await restart();
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    rmSync(dir, { recursive: true });
  });
  async function call(role, path, data, status = 200) {
    const res = await fetch('http://127.0.0.1:' + server.address().port + '/api/trade/' + path, {
      headers: { Authorization: 'Bearer classroom-' + role },
      method: data ? 'POST' : 'GET',
      body: JSON.stringify(data),
    });
    const result = await res.json();
    assert.equal(res.status, status, path + JSON.stringify(result));
    return result;
  }
  const buyer = call.bind(null, 'buyer'),
    seller = call.bind(null, 'seller'),
    ops = call.bind(null, 'ops');
  const quote = {
    sourceId: 'source-01',
    factoryFenPerTon: 380000,
    expiresAt: new Date(Date.now() + 3600000).toISOString(),
  };
  const { quoteId } = await seller('quotes', quote);
  const deposit = { buyerId: 'buyer-01', amountFen: 8000000, paymentNo: 'P001' };
  const order = {
    quoteId,
    addressId: 'address-01',
    priceFenPerTon: 400000,
    quantityKg: 20000,
    arrivalAt: quote.expiresAt,
    requestId: 'key',
  };
  return { buyer, seller, ops, quote, deposit, order, restart, dbPath };
}
test('同源多价、换站、失效、重复到账和订单重启', async (t) => {
  const { buyer, seller, ops, quote, deposit, order, restart, dbPath } = await fixture(t);
  await seller('quotes', quote);
  assert.equal((await buyer('quotes')).quotes.length, 2);
  assert.equal((await buyer('quotes?addressId=address-02')).quotes.length, 0);
  await buyer('orders', order, 409);
  assert.deepEqual(await buyer('orders'), []);
  await ops('deposits', deposit);
  await ops('deposits', deposit, 409);
  await buyer('orders', { ...order, priceFenPerTon: 1 }, 409);
  await buyer('orders', order);
  await buyer('orders', order, 409);
  await restart();
  assert.equal((await seller('orders')).length, 1);
  const { accounts, entries } = await ops('ledger');
  assert.equal(accounts[0].totalFen, 8000000);
  assert.equal(accounts[0].reservedFen, 8000000);
  assert.equal(entries.length, 2);
  const db = openClassroomDatabase(dbPath);
  db.exec("UPDATE routes SET status='DISABLED'");
  assert.equal((await buyer('quotes')).quotes.length, 0);
  db.exec("UPDATE routes SET status='ENABLED';UPDATE source_sites SET status='DISABLED'");
  assert.equal((await buyer('quotes')).quotes.length, 0);
  db.exec(
    "UPDATE source_sites SET status='ENABLED';UPDATE trade_quotes SET expiresAt='2000-01-01'",
  );
  db.close();
  assert.equal((await buyer('quotes')).quotes.length, 0);
  await restart(true);
  await seller('quotes', quote, 403);
});
test('按装结算、凭证权限、补差重试与核账', async (t) => {
  const { buyer, seller, ops, deposit, order } = await fixture(t);
  await ops('deposits', deposit);
  const ref = await buyer('orders', order);
  await seller('settle', ref, 409);
  await buyer('accept', ref, 403);
  await seller('accept', ref);
  await seller('start', ref);
  const proof = {
    ...ref,
    loadedKg: 20100,
    unloadedKg: 19900,
    loadedImage: image,
    unloadedImage: image,
  };
  await seller('fulfill', { ...proof, loadedImage: 'bad' }, 400);
  await seller('fulfill', proof);
  await ops('proofs?orderId=' + ref.orderId, undefined, 403);
  assert.equal((await buyer('proofs?orderId=' + ref.orderId)).loadedImage, image);
  await seller('receive', ref, 403);
  await buyer('receive', ref);
  await seller('settle', ref, 409);
  assert.equal((await buyer('orders'))[0].status, 'confirmed');
  assert.equal((await ops('ledger')).accounts[0].reservedFen, 8000000);
  await ops('deposits', { ...deposit, paymentNo: 'P002', amountFen: 40000 });
  await seller('settle', ref);
  await seller('settle', ref, 409);
  const { entries, accounts } = await ops('ledger?reference=' + ref.orderId);
  assert.deepEqual(
    entries.map((e) => [e.kind, e.amountFen]),
    [
      ['debit', 8040000],
      ['reserve', 8000000],
    ],
  );
  assert.equal(accounts[0].totalFen, 0);
  assert.equal(accounts[0].reservedFen, 0);
  assert.equal((await buyer('orders'))[0].status, 'completed');
});

test('半分向上舍入，按卸结算仅释放当前订单冻结', async (t) => {
  const { buyer, seller, ops, deposit, quote, order, dbPath } = await fixture(t);
  const db = openClassroomDatabase(dbPath);
  db.exec("UPDATE contracts SET settlement_basis='UNLOADED_WEIGHT'");
  db.close();
  await ops('deposits', deposit);
  const { quoteId } = await seller('quotes', { ...quote, factoryFenPerTon: 380500 });
  const small = { ...order, quoteId, quantityKg: 3, priceFenPerTon: 400500 };
  const ref = await buyer('orders', small);
  await buyer('orders', { ...small, requestId: 'second' });
  assert.equal((await ops('ledger')).accounts[0].reservedFen, 2404);
  await seller('accept', ref);
  await seller('start', ref);
  await seller('fulfill', {
    ...ref,
    loadedKg: 3,
    unloadedKg: 1,
    loadedImage: image,
    unloadedImage: image,
  });
  await buyer('receive', ref);
  await seller('settle', ref);
  const { accounts } = await ops('ledger');
  assert.equal(accounts[0].reservedFen, 1202);
  assert.equal(accounts[0].totalFen, 8000000 - 401);
});
