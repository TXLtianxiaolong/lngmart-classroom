import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';

import { createClassroomServer } from '../server/index.js';

const future = () => new Date(Date.now() + 86400000).toISOString();

async function setup(t) {
  const server = createClassroomServer({ dbPath: ':memory:', setupKey: 'quote-test-setup' });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  async function api(role, body, status = 200, path = '/api/trade', method) {
    const response = await fetch(origin + path, {
      method: method ?? (body === undefined ? 'GET' : 'POST'),
      headers: {
        Authorization: 'Bearer ' + (role === 'setup' ? 'quote-test-setup' : 'classroom-' + role),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    return data;
  }
  async function balances(total, frozen) {
    const buyer = (await api('buyer', undefined, 200, '/api/bootstrap')).account;
    const ops = (await api('ops', undefined, 200, '/api/bootstrap')).accounts.find(
      (account) => account.buyerId === buyer.buyerId,
    );
    for (const account of [buyer, ops]) {
      assert.deepEqual(
        [account.totalFen, account.reservedFen, account.availableFen],
        [total, frozen, total - frozen],
      );
    }
  }
  const publish = (sourceId) =>
    api('seller', { action: 'quote', sourceId, priceFenPerTon: 380000, expiresAt: future() });
  const deposit = (paymentNo, amountFen, link = {}) =>
    api('ops', { action: 'deposit', buyerId: 'buyer-01', paymentNo, amountFen, ...link });
  const place = (quoteId, addressId, requestId, extra = {}, status = 200) =>
    api(
      'buyer',
      {
        action: 'order',
        requestId,
        quoteId,
        addressId,
        weightKg: 20000,
        deliveredFenPerTon: 400000,
        arrivalAt: future(),
        ...extra,
      },
      status,
    );
  const act = (role, orderId, action, version, extra = {}, status = 200) =>
    api(role, { orderId, action, version, ...extra }, status);
  return { api, publish, deposit, place, act, balances };
}

test('两个站点分别有有效报价：选择必须匹配报价及站点，成交后不随运费更新', async (t) => {
  const { api, publish, deposit, place, balances } = await setup(t);
  const { id: q1 } = await publish('source-01');
  const { id: q2 } = await publish('source-02');
  const { quotes } = await api('buyer');
  assert.ok(quotes.some((q) => q.id === q1 && q.addressId === 'address-01'));
  assert.ok(quotes.some((q) => q.id === q2 && q.addressId === 'address-02'));
  await deposit('P01', 8100000);
  for (const [quoteId, addressId] of [
    [q1, 'address-02'],
    [q2, 'address-01'],
    ['missing', 'address-01'],
  ]) {
    const error = await place(quoteId, addressId, 'not-created', {}, 409);
    assert.equal(error.error.code, 'QUOTE_UNAVAILABLE');
  }
  await balances(8100000, 0);
  assert.deepEqual((await api('buyer')).orders, []);
  await api(
    'setup',
    {
      sourceSiteId: 'source-01',
      deliveryAddressId: 'address-01',
      freightFenPerTon: 22000,
    },
    200,
    '/api/routes/route-01',
    'PUT',
  );
  assert.equal((await place(q1, 'address-01', 'reprice', {}, 409)).error.code, 'PRICE_CHANGED');
  const { id } = await place(q1, 'address-01', 'reprice', { deliveredFenPerTon: 402000 });
  await api(
    'setup',
    {
      sourceSiteId: 'source-01',
      deliveryAddressId: 'address-01',
      freightFenPerTon: 15000,
    },
    200,
    '/api/routes/route-01',
    'PUT',
  );
  for (const role of ['buyer', 'seller']) {
    const order = (await api(role)).orders.find((row) => row.id === id);
    assert.equal(order.deliveredFenPerTon, 402000);
    assert.equal(order.estimatedFen, 8040000);
  }
  assert.equal((await api('buyer')).quotes.find((q) => q.id === q1).deliveredFenPerTon, 395000);
  await balances(8100000, 8040000);
});

test('同一企业三单分别完成、拒单和取消：指定补款不外流，各单流水独立', async (t) => {
  const { api, publish, deposit, place, act, balances } = await setup(t);
  const { id: quoteId } = await publish('source-01');
  await deposit('P01', 24000000);
  const { id: completed } = await place(quoteId, 'address-01', 'complete');
  const { id: rejected } = await place(quoteId, 'address-01', 'reject');
  const { id: cancelled } = await place(quoteId, 'address-01', 'cancel');
  await balances(24000000, 24000000);
  await act('seller', completed, 'accept', 0);
  await act('seller', completed, 'dispatch', 0);
  await act('seller', completed, 'submit', 0, {
    trip: 'T1',
    loadedKg: 20100,
    unloadedKg: 19900,
    loadProof: 'L1',
    unloadProof: 'U1',
  });
  await act('buyer', completed, 'confirm', 1);
  assert.equal(
    (await act('seller', completed, 'confirm', 1, {}, 409)).error.code,
    'INSUFFICIENT_FUNDS',
  );
  await balances(24000000, 24000000);
  await deposit('P02', 40000, { orderId: completed, version: 1 });
  await balances(24040000, 24040000);
  assert.equal(
    (await place(quoteId, 'address-01', 'competes', { weightKg: 100 }, 409)).error.code,
    'INSUFFICIENT_FUNDS',
  );
  await act('seller', completed, 'confirm', 1);
  await balances(16000000, 16000000);
  await act('seller', rejected, 'reject', 0);
  await balances(16000000, 8000000);
  await act('seller', cancelled, 'accept', 0);
  await act('buyer', cancelled, 'cancel', 0);
  await act('seller', cancelled, 'cancel', 0);
  await balances(16000000, 0);
  const { orders, ledger } = await api('ops');
  assert.equal(orders.length, 3);
  const statuses = new Map(orders.map((o) => [o.id, [o.status, o.reservedFen]]));
  assert.deepEqual(statuses.get(completed), ['已完成', 0]);
  assert.deepEqual(statuses.get(rejected), ['已拒单', 0]);
  assert.deepEqual(statuses.get(cancelled), ['已取消', 0]);
  for (const id of [rejected, cancelled]) {
    assert.deepEqual(
      ledger.filter((x) => x.orderId === id).map((x) => [x.type, x.amountFen]),
      [
        ['解冻', 8000000],
        ['冻结', 8000000],
      ],
    );
  }
  assert.deepEqual(
    ledger
      .filter((x) => x.paymentNo === 'P02')
      .map((x) => [x.orderId, x.version, x.type, x.amountFen]),
    [
      [completed, 1, '补冻', 40000],
      [completed, 1, '到账', 40000],
    ],
  );
  assert.deepEqual(
    ledger.filter((x) => x.type === '扣款').map((x) => [x.orderId, x.version, x.amountFen]),
    [[completed, 1, 8040000]],
  );
});
