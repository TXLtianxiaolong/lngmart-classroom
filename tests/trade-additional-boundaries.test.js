import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { createClassroomServer } from '../server/index.js';

const future = () => new Date(Date.now() + 86400000).toISOString();
const quote = { action: 'quote', sourceId: 'source-01', priceFenPerTon: 380000 };

async function start(t, dbPath = ':memory:') {
  const server = createClassroomServer({ dbPath });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  let closed = false;
  const stop = async () => {
    if (!closed) {
      closed = true;
      await new Promise((resolve) => server.close(resolve));
    }
  };
  t.after(stop);
  const origin = 'http://127.0.0.1:' + server.address().port;
  async function api(role, body, expected = 200, path = '/api/trade') {
    const response = await fetch(origin + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        Authorization: 'Bearer classroom-' + role,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    const data = await response.json();
    assert.equal(response.status, expected, JSON.stringify(data));
    return data;
  }
  const publish = (role = 'seller', expected = 200) =>
    api(role, { ...quote, expiresAt: future() }, expected);
  const pay = (paymentNo, amountFen, link = {}) =>
    api('ops', { action: 'deposit', buyerId: 'buyer-01', paymentNo, amountFen, ...link });
  const place = (quoteId, requestId) =>
    api('buyer', {
      action: 'order',
      quoteId,
      requestId,
      addressId: 'address-01',
      deliveredFenPerTon: 400000,
      weightKg: 20000,
      arrivalAt: future(),
    });
  const act = (role, orderId, action, version, extra = {}, expected = 200) =>
    api(role, { orderId, action, version, ...extra }, expected);
  const order = async (role, id) => (await api(role)).orders.find((o) => o.id === id);
  async function balances(total, frozen) {
    const buyer = (await api('buyer', undefined, 200, '/api/bootstrap')).account;
    const ops = (await api('ops', undefined, 200, '/api/bootstrap')).accounts.find(
      (a) => a.buyerId === buyer.buyerId,
    );
    for (const a of [buyer, ops]) {
      assert.deepEqual(
        [a.totalFen, a.reservedFen, a.availableFen],
        [total, frozen, total - frozen],
      );
    }
  }
  async function dispatch(id) {
    await act('seller', id, 'accept', 0);
    await act('seller', id, 'dispatch', 0);
  }
  return { api, stop, publish, pay, place, act, order, balances, dispatch };
}

test('跨卖家发布被拒且合法报价在重新启动后仍由双方按身份读取', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'lng-boundary-restart-'));
  const dbPath = join(dir, 'fixture.sqlite');
  let first, restarted;
  t.after(async () => {
    await first?.stop();
    await restarted?.stop();
    rmSync(dbPath, { force: true });
    rmdirSync(dir);
  });
  first = await start(t, dbPath);
  const fixture = new DatabaseSync(dbPath);
  try {
    fixture.exec(
      "INSERT INTO sellers VALUES ('s-other','另一卖家'); INSERT INTO identities VALUES ('u-other','seller','s-other','另一卖家','classroom-other')",
    );
  } finally {
    fixture.close();
  }
  await first.publish('other', 403);
  assert.deepEqual((await first.api('seller')).quotes, []);
  assert.deepEqual((await first.api('buyer')).quotes, []);
  const { id } = await first.publish();
  const sellerBefore = (await first.api('seller')).quotes;
  const buyerBefore = (await first.api('buyer')).quotes;
  assert.equal(sellerBefore[0].id, id);
  assert.equal(buyerBefore[0].id, id);
  await first.stop();
  restarted = await start(t, dbPath);
  assert.deepEqual((await restarted.api('seller')).quotes, sellerBefore);
  assert.deepEqual((await restarted.api('buyer')).quotes, buyerBefore);
  assert.deepEqual((await restarted.api('other')).quotes, []);
  await restarted.stop();
});

test('两单同车不同趟凭证错配退回，只能确认对应订单的新凭证版本', async (t) => {
  const { api, publish, pay, place, act, order, balances, dispatch } = await start(t);
  const { id: quoteId } = await publish();
  await pay('P01', 16000000);
  const { id: a } = await place(quoteId, 'A');
  const { id: b } = await place(quoteId, 'B');
  const proof = { loadedKg: 20000, unloadedKg: 19900 };
  const tripA = { ...proof, trip: '苏A12345-01', loadProof: 'A-装', unloadProof: 'A-卸' };
  const tripB = { ...proof, trip: '苏A12345-02', loadProof: 'B-装', unloadProof: 'B-卸' };
  await dispatch(a);
  await dispatch(b);
  await act('seller', a, 'submit', 0, { ...tripA, unloadProof: tripB.unloadProof });
  await act('seller', b, 'submit', 0, tripB);
  const reason = '同车不同趟，卸货凭证应归入另一订单';
  await act('buyer', a, 'return', 1, { reason });
  await balances(16000000, 16000000);
  await act('buyer', b, 'confirm', 1);
  await act('seller', b, 'confirm', 1);
  await balances(8000000, 8000000);
  await act('seller', a, 'submit', 1, tripA);
  await act('buyer', a, 'confirm', 1, {}, 409);
  await act('buyer', a, 'confirm', 2);
  await act('buyer', a, 'confirm', 2, {}, 409);
  await balances(8000000, 8000000);
  await act('seller', a, 'confirm', 2);
  await act('seller', a, 'confirm', 2, {}, 409);
  await balances(0, 0);
  for (const role of ['buyer', 'seller']) {
    const oa = await order(role, a);
    const ob = await order(role, b);
    assert.equal(oa.status, '已完成');
    assert.equal(ob.status, '已完成');
    assert.deepEqual(
      oa.records.map((r) => [r.version, r.trip, r.unloadProof, r.reason]),
      [
        [1, tripA.trip, tripB.unloadProof, reason],
        [2, tripA.trip, tripA.unloadProof, null],
      ],
    );
    assert.deepEqual(
      ob.records.map((r) => [r.version, r.trip, r.unloadProof]),
      [[1, tripB.trip, tripB.unloadProof]],
    );
  }
  const { ledger } = await api('ops');
  assert.deepEqual(
    ledger.filter((x) => x.type === '扣款').map((x) => [x.orderId, x.version, x.amountFen]),
    [
      [a, 2, 8000000],
      [b, 1, 8000000],
    ],
  );
});

test('精确补款后重复确认与取消合意重放均不产生额外资金动作', async (t) => {
  const { api, publish, pay, place, act, order, balances, dispatch } = await start(t);
  const { id: quoteId } = await publish();
  await pay('P01', 16000000);
  const { id: completed } = await place(quoteId, 'complete');
  const { id: cancelled } = await place(quoteId, 'cancel');
  await dispatch(completed);
  await act('seller', completed, 'submit', 0, {
    trip: 'T1',
    loadedKg: 20100,
    unloadedKg: 19900,
    loadProof: 'L1',
    unloadProof: 'U1',
  });
  await act('buyer', completed, 'confirm', 1);
  await act('seller', completed, 'confirm', 1, {}, 409);
  await pay('P02', 40000, { orderId: completed, version: 1 });
  await balances(16040000, 16040000);
  await act('seller', completed, 'confirm', 1);
  const before = (await api('ops')).ledger;
  await act('seller', completed, 'confirm', 1, {}, 409);
  assert.deepEqual((await api('ops')).ledger, before);
  await balances(8000000, 8000000);
  await act('seller', cancelled, 'accept', 0);
  await act('buyer', cancelled, 'cancel', 0);
  await act('seller', cancelled, 'cancel', 0);
  const after = (await api('ops')).ledger;
  await act('seller', cancelled, 'cancel', 0, {}, 409);
  await act('buyer', cancelled, 'cancel', 0, {}, 409);
  assert.deepEqual((await api('ops')).ledger, after);
  await balances(8000000, 0);
  assert.equal((await order('buyer', completed)).settledFen, 8040000);
  assert.equal((await order('buyer', cancelled)).status, '已取消');
  assert.deepEqual(
    after.filter((x) => x.type === '扣款').map((x) => [x.orderId, x.amountFen]),
    [[completed, 8040000]],
  );
  assert.deepEqual(
    after.filter((x) => x.orderId === cancelled).map((x) => [x.type, x.amountFen]),
    [
      ['解冻', 8000000],
      ['冻结', 8000000],
    ],
  );
});

test('新版减量已释放 400 元补冻后，重复买家 V2 确认不能再次解冻', async (t) => {
  const { api, publish, pay, place, act, order, balances, dispatch } = await start(t);
  const { id: quoteId } = await publish();
  await pay('P01', 8000000);
  const { id } = await place(quoteId, 'reduced-weight');
  await dispatch(id);
  const proof = {
    trip: 'T1',
    loadedKg: 20100,
    unloadedKg: 19900,
    loadProof: 'L1',
    unloadProof: 'U1',
  };
  await act('seller', id, 'submit', 0, proof);
  await act('buyer', id, 'confirm', 1);
  await pay('P02', 40000, { orderId: id, version: 1 });
  await balances(8040000, 8040000);
  await act('seller', id, 'return', 1, { reason: '装货净重录入有误' });
  await act('seller', id, 'submit', 1, { ...proof, loadedKg: 19900 });
  await balances(8040000, 8040000);
  await act('buyer', id, 'confirm', 2);
  await balances(8040000, 8000000);
  const ledger = (await api('ops')).ledger;
  assert.deepEqual(
    ledger.filter((x) => x.type === '解冻').map((x) => [x.orderId, x.version, x.amountFen]),
    [[id, 2, 40000]],
  );
  await act('buyer', id, 'confirm', 2, {}, 409);
  assert.deepEqual((await api('ops')).ledger, ledger);
  assert.equal((await order('buyer', id)).status, '待卖家确认');
  await balances(8040000, 8000000);
  await act('seller', id, 'confirm', 2);
  await balances(80000, 0);
  const final = (await api('ops')).ledger;
  assert.deepEqual(
    final.filter((x) => x.type === '解冻').map((x) => [x.orderId, x.version, x.amountFen]),
    [
      [id, 2, 8000000],
      [id, 2, 40000],
    ],
  );
  assert.deepEqual(
    final.filter((x) => x.type === '扣款').map((x) => [x.orderId, x.version, x.amountFen]),
    [[id, 2, 7960000]],
  );
});
