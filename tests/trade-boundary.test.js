import assert from 'node:assert/strict';
import { test } from 'node:test';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createClassroomServer } from '../server/index.js';

const future = () => new Date(Date.now() + 86400000).toISOString();
const quote = () => ({
  action: 'quote',
  sourceId: 'source-01',
  priceFenPerTon: 380000,
  expiresAt: future(),
});
const payment = { action: 'deposit', buyerId: 'buyer-01', paymentNo: 'P01', amountFen: 8000000 };
const receipt = {
  trip: '苏A12345-01',
  loadedKg: 20000,
  unloadedKg: 19900,
  loadProof: '启海磅单-01',
  unloadProof: '太仓签收-01',
};

async function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'lng-trade-boundary-'));
  const dbPath = join(dir, 'test.sqlite');
  const server = createClassroomServer({ dbPath });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const db = new DatabaseSync(dbPath);
  t.after(async () => {
    db.close();
    await new Promise((resolve) => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  async function api(role, body, expected = 200, path = '/api/trade') {
    const response = await fetch(origin + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: 'Bearer classroom-' + role, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await response.json();
    assert.ok(
      [expected].flat().includes(response.status),
      JSON.stringify({ role, body, expected, status: response.status, data }),
    );
    if (!response.ok) assert.ok(data.error.message);
    return data;
  }
  async function balance(total, reserved) {
    for (const role of ['buyer', 'ops']) {
      const data = await api(role, undefined, 200, '/api/bootstrap');
      const a = data.account ?? data.accounts[0];
      assert.deepEqual(
        [a.totalFen, a.reservedFen, a.availableFen],
        [total, reserved, total - reserved],
      );
    }
  }
  async function place() {
    await api('seller', quote());
    const q = (await api('buyer')).quotes.find((item) => item.addressId === 'address-01');
    await api('ops', payment);
    const body = {
      action: 'order',
      quoteId: q.id,
      addressId: q.addressId,
      weightKg: 20000,
      arrivalAt: future(),
      deliveredFenPerTon: q.deliveredFenPerTon,
      requestId: crypto.randomUUID(),
    };
    await api('buyer', body);
    const orderId = (await api('buyer')).orders[0].id;
    const act = (role, action, version = 0, extra = {}, status) =>
      api(role, { action, orderId, version, ...extra }, status);
    const current = async () => (await api('buyer')).orders.find((o) => o.id === orderId);
    const deliver = async (loadedKg = 20000) => {
      await act('seller', 'accept');
      await act('seller', 'dispatch');
      await act('seller', 'submit', 0, { ...receipt, loadedKg });
      await act('buyer', 'confirm', 1);
    };
    const topup = (status, extra = {}) =>
      api(
        'ops',
        { ...payment, orderId, version: 1, amountFen: 40000, paymentNo: 'P02', ...extra },
        status,
      );
    return { orderId, body, act, current, deliver, topup };
  }
  return { api, db, place, balance };
}

test('并发竞态：接单/拒单 仅一方生效且无重复冻结/释放', async (t) => {
  const { place, balance, api } = await setup(t);
  const { act, current } = await place();
  const results = await Promise.all([
    act('seller', 'accept', 0, {}, [200, 409]),
    act('seller', 'reject', 0, {}, [200, 409]),
  ]);
  const okCount = results.filter((r) => !r.error).length;
  assert.equal(okCount, 1);
  const order = await current();
  assert.ok(['已接单', '已拒单'].includes(order.status));
  const expectedReserved = order.status === '已接单' ? 8000000 : 0;
  await balance(8000000, expectedReserved);
  const ledger = (await api('ops')).ledger;
  assert.equal(ledger.filter((x) => x.type === '冻结').length, 1);
  assert.equal(ledger.filter((x) => x.type === '解冻').length, order.status === '已拒单' ? 1 : 0);
});

test('并发竞态：取消/发车 仅一方生效且流水一致', async (t) => {
  const { place, balance, api } = await setup(t);
  const { act, current } = await place();
  await act('seller', 'accept');
  await act('buyer', 'cancel');
  const results = await Promise.all([
    act('seller', 'cancel', 0, {}, [200, 409]),
    act('seller', 'dispatch', 0, {}, [200, 409]),
  ]);
  const okCount = results.filter((r) => !r.error).length;
  assert.equal(okCount, 1);
  const order = await current();
  assert.ok(['已取消', '履约中'].includes(order.status));
  const expectedReserved = order.status === '履约中' ? 8000000 : 0;
  await balance(8000000, expectedReserved);
  const ledger = (await api('ops')).ledger;
  assert.equal(ledger.filter((x) => x.type === '冻结').length, 1);
});

test('并发竞态：买家确认/退回 仅一方生效', async (t) => {
  const { place, balance } = await setup(t);
  const { act, current } = await place();
  await act('seller', 'accept');
  await act('seller', 'dispatch');
  await act('seller', 'submit', 0, receipt);
  const results = await Promise.all([
    act('buyer', 'confirm', 1, {}, [200, 409]),
    act('buyer', 'return', 1, { reason: '磅单有误' }, [200, 409]),
  ]);
  const okCount = results.filter((r) => !r.error).length;
  assert.equal(okCount, 1);
  const order = await current();
  assert.ok(['待卖家确认', '待更正'].includes(order.status));
  await balance(8000000, 8000000);
});

test('并发竞态：卖家最终确认/退回 仅一方生效且不重复扣款', async (t) => {
  const { place, balance, api } = await setup(t);
  const { act, current, deliver } = await place();
  await deliver(20000);
  const results = await Promise.all([
    act('seller', 'confirm', 1, {}, [200, 409]),
    act('seller', 'return', 1, { reason: '净重需核对' }, [200, 409]),
  ]);
  const okCount = results.filter((r) => !r.error).length;
  assert.equal(okCount, 1);
  const order = await current();
  assert.ok(['已完成', '待更正'].includes(order.status));
  const ledger = (await api('ops')).ledger;
  if (order.status === '已完成') {
    await balance(0, 0);
    assert.equal(ledger.filter((x) => x.type === '扣款').length, 1);
  } else {
    await balance(8000000, 8000000);
    assert.equal(ledger.filter((x) => x.type === '扣款').length, 0);
  }
});

test('补款与幂等：待更正时登记旧版补款仅入账不补冻', async (t) => {
  const { place, balance, api } = await setup(t);
  const { act, current, deliver, topup } = await place();
  await deliver(20100);
  await act('seller', 'return', 1, { reason: '净重多报' });
  await topup(200);
  await balance(8040000, 8000000);
  assert.equal((await current()).records.length, 1);
  assert.equal((await api('ops')).ledger.filter((x) => x.type === '补冻').length, 0);
  // 重复登记同一 P02 幂等，不重复入账
  await topup([200, 409]);
  await balance(8040000, 8000000);
  assert.equal((await api('ops')).ledger.filter((x) => x.type === '到账').length, 2);
});

test('补款：新版已确认且缺口小于补款额时登记旧版补款，仅按新版本缺口补冻', async (t) => {
  const { place, balance, api } = await setup(t);
  const { act, deliver, topup } = await place();
  await deliver(20100);
  await act('seller', 'return', 1, { reason: '净重多报' });
  // 重提 20.05 吨并确认：缺口 20000 分 < 补款额 40000 分
  await act('seller', 'submit', 1, { ...receipt, loadedKg: 20050 });
  await act('buyer', 'confirm', 2);
  await topup(200);
  await balance(8040000, 8020000);
  const topupLedger = (await api('ops')).ledger.filter((x) => x.type === '补冻');
  assert.deepEqual(
    topupLedger.map((x) => x.amountFen),
    [20000],
  );
  await act('seller', 'confirm', 2);
  await balance(20000, 0);
});

test('补冻后退回重提减量释放多余补冻（部分释放）', async (t) => {
  const { place, balance } = await setup(t);
  const { act, deliver, topup } = await place();
  await deliver(20100);
  await topup(200);
  await balance(8040000, 8040000);
  await act('seller', 'return', 1, { reason: '实装应为20.05吨' });
  await act('seller', 'submit', 1, { ...receipt, loadedKg: 20050 });
  await act('buyer', 'confirm', 2);
  // max(0, B - max(0, S - F)) = max(0, 40000 - max(0, 8020000 - 8000000)) = 20000 释放
  await balance(8040000, 8020000);
  await act('seller', 'confirm', 2);
  await balance(20000, 0);
});

test('跨企业与角色越权：另一买家、另一卖家及 ops 调用写接口被拒且数据不变', async (t) => {
  const { db, place, balance, api } = await setup(t);
  const { act } = await place();
  db.exec(
    "INSERT INTO sellers VALUES ('s2','其他卖家');INSERT INTO identities VALUES('u-s2','seller','s2','其他卖家','classroom-seller2');" +
      "INSERT INTO buyers (id, name, status) VALUES ('b2','其他买家','ENABLED');INSERT INTO identities VALUES('u-b2','buyer','b2','其他买家','classroom-buyer2');",
  );
  // 另一买家、另一卖家看不到他人订单
  assert.equal((await api('buyer2')).orders.length, 0);
  assert.equal((await api('seller2')).orders.length, 0);

  // 另一卖家、另一买家、ops 越权操作
  await act('seller2', 'accept', 0, {}, [403, 404]);
  await act('buyer2', 'cancel', 0, {}, [403, 404]);
  await act('ops', 'accept', 0, {}, [403, 404]);
  await act('ops', 'cancel', 0, {}, [403, 404]);
  await act('ops', 'confirm', 0, {}, [403, 404]);
  await balance(8000000, 8000000);
});
