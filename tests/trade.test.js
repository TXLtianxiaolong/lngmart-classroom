import assert from 'node:assert/strict';
import { test } from 'node:test';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createClassroomServer } from '../server/index.js';
import { openClassroomDatabase } from '../server/database.js';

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

async function setup(t, readOnly = false) {
  const dir = mkdtempSync(join(tmpdir(), 'lng-trade-'));
  const dbPath = join(dir, 'test.sqlite');
  const setupKey = crypto.randomUUID();
  const server = createClassroomServer({ dbPath, readOnly, setupKey });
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
  async function prepare() {
    await api('seller', quote());
    const q = (await api('buyer')).quotes.find((q) => q.addressId === 'address-01');
    assert.equal(q.deliveredFenPerTon, 400000);
    await api('ops', payment);
    return {
      action: 'order',
      quoteId: q.id,
      addressId: q.addressId,
      weightKg: 20000,
      arrivalAt: future(),
      deliveredFenPerTon: q.deliveredFenPerTon,
      requestId: crypto.randomUUID(),
    };
  }
  async function place() {
    const body = await prepare();
    await api('buyer', body);
    const orderId = (await api('buyer')).orders[0].id;
    assert.equal((await api('seller')).orders[0].id, orderId);
    const act = (role, action, version = 0, extra = {}, status) =>
      api(role, { action, orderId, version, ...extra }, status);
    const current = async () => (await api('buyer')).orders.find((o) => o.id === orderId);
    const deliver = async (loadedKg = 20000) => {
      await act('seller', 'accept');
      await act('seller', 'dispatch');
      await act('seller', 'submit', 0, { ...receipt, loadedKg });
      await act('buyer', 'confirm', 1);
    };
    const topup = (status) =>
      api('ops', { ...payment, orderId, version: 1, amountFen: 40000, paymentNo: 'P02' }, status);
    return { act, current, deliver, topup };
  }
  const configure = (settlementBasis, key = setupKey) =>
    fetch(origin + '/api/setup/metering', {
      method: 'PUT',
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ settlementBasis }),
    });
  return { api, db, dbPath, prepare, place, balance, configure };
}

test('仅私有课堂配置可切换计量，旧页须重选，已成交按卸订单不受后续修改影响', async (t) => {
  const { api, db, prepare, configure, balance } = await setup(t);
  const order = await prepare();
  for (const role of ['buyer', 'seller', 'ops'])
    assert.equal((await configure('UNLOADED_WEIGHT', 'classroom-' + role)).status, 403);
  assert.equal((await configure('other')).status, 400);
  db.exec('UPDATE contracts SET settlement_basis=NULL');
  assert.equal((await api('buyer')).quotes.length, 0);
  await api('buyer', order, 409);
  assert.equal((await configure('UNLOADED_WEIGHT')).status, 200);
  assert.equal((await api('buyer')).quotes[0].settlementBasis, 'UNLOADED_WEIGHT');
  await api('buyer', order, 409);
  await api('buyer', { ...order, settlementBasis: 'LOADED_WEIGHT' }, 409);
  await balance(8000000, 0);
  const { id: orderId } = await api('buyer', { ...order, settlementBasis: 'UNLOADED_WEIGHT' });
  assert.equal((await configure('LOADED_WEIGHT')).status, 200);
  for (const action of ['accept', 'dispatch']) await api('seller', { action, orderId, version: 0 });
  await api('seller', { action: 'submit', orderId, version: 0, ...receipt });
  for (const role of ['buyer', 'seller'])
    await api(role, { action: 'confirm', orderId, version: 1 });
  for (const role of ['buyer', 'seller', 'ops']) {
    const data = await api(role);
    assert.equal(data.orders[0].settlementBasis, 'UNLOADED_WEIGHT');
    assert.equal(data.orders[0].settledFen, 7960000);
    assert.equal(data.orders[0].requestId, role === 'buyer' ? order.requestId : undefined);
  }
  await balance(40000, 0);
  const ro = await setup(t, true);
  assert.equal((await ro.configure('UNLOADED_WEIGHT')).status, 403);
});

test('交易身份、只读实例、格式及金额边界', async (t) => {
  const { api, balance } = await setup(t);
  await api('unknown', undefined, 401);
  await api('buyer', payment, 403);
  await api('ops', quote(), 403);
  await api('buyer', null, 400);
  for (const amountFen of [0, -1, 0.1, Number.MAX_SAFE_INTEGER + 1, '100'])
    await api('ops', { ...payment, amountFen }, 400);
  await api('seller', { ...quote(), expiresAt: '2000-01-01T00:00:00Z' }, [400, 409]);
  await balance(0, 0);
  const ro = await setup(t, true);
  await ro.api('ops', payment, 403);
  await ro.balance(0, 0);
});

test('变价、失效线路与旧页不能越过核价，余额不足不写订单', async (t) => {
  const { db, api, prepare, balance } = await setup(t);
  const order = await prepare();
  for (const [table, where] of [
    ['routes', "source_site_id='source-01'"],
    ['source_sites', "id='source-01'"],
  ]) {
    db.exec('UPDATE ' + table + " SET status='DISABLED' WHERE " + where);
    assert.equal((await api('buyer')).quotes.length, 0);
    await api('buyer', order, [404, 409]);
    db.exec('UPDATE ' + table + " SET status='ENABLED' WHERE " + where);
  }
  db.exec("UPDATE routes SET freight_fen_per_ton=22000 WHERE source_site_id='source-01'");
  await api('buyer', order, 409);
  await api('buyer', { ...order, deliveredFenPerTon: 402000 }, 409);
  await balance(8000000, 0);
  assert.equal((await api('buyer')).orders.length, 0);
  await api('ops', { ...payment, paymentNo: 'P03', amountFen: 100000 });
  await api('buyer', { ...order, deliveredFenPerTon: 402000 });
  await balance(8100000, 8040000);
});

test('并发、重放、越权、按装结算及重启读回', async (t) => {
  const { api, db, dbPath, prepare, balance } = await setup(t);
  const order = await prepare();
  await api('ops', payment, [200, 409]);
  const results = await Promise.all(
    [order, { ...order, requestId: crypto.randomUUID() }].map((body) =>
      api('buyer', body, [200, 409]),
    ),
  );
  assert.equal(results.filter((x) => x.error).length, 1);
  await api('buyer', order, [200, 409]);
  const orders = (await api('seller')).orders;
  assert.equal(orders.length, 1);
  const orderId = orders[0].id;
  db.exec(
    "INSERT INTO sellers VALUES ('s2','其他卖家');INSERT INTO identities VALUES('u2','seller','s2','其他','classroom-other')",
  );
  assert.equal((await api('other')).orders.length, 0);
  const act = (role, action, version = 0, extra = {}, expected) =>
    api(role, { action, version, orderId, ...extra }, expected);
  await act('other', 'accept', 0, {}, [403, 404]);
  await act('buyer', 'accept', 0, {}, [403, 409]);
  await act('seller', 'accept');
  await act('seller', 'dispatch');
  await act('seller', 'submit', 0, { ...receipt, loadProof: '' }, 400);
  await act('seller', 'submit', 0, receipt);
  await act('seller', 'confirm', 1, {}, [403, 409]);
  await act('buyer', 'confirm', 1);
  await balance(8000000, 8000000);
  await Promise.all([1, 2].map(() => act('seller', 'confirm', 1, {}, [200, 409])));
  await balance(0, 0);
  const ledger = (await api('ops')).ledger;
  for (const type of ['到账', '冻结', '扣款'])
    assert.deepEqual(
      ledger.filter((x) => x.type === type).map((x) => x.amountFen),
      [8000000],
    );
  const reopened = openClassroomDatabase(dbPath);
  try {
    assert.equal(reopened.prepare('SELECT status FROM trade_orders').get().status, '已完成');
  } finally {
    reopened.close();
  }
});

for (const first of ['reject', 'cancel', 'dispatch'])
  test('拒单及发车竞争 ' + first, async (t) => {
    const { place, balance } = await setup(t);
    const { act, current } = await place();
    if (first === 'reject') {
      await act('seller', 'reject');
      await act('seller', 'reject', 0, {}, [200, 409]);
      await act('seller', 'accept', 0, {}, 409);
    } else {
      await act('seller', 'accept');
      await act('buyer', 'cancel');
      await act('buyer', 'cancel', 0, {}, [200, 409]);
      assert.equal((await current()).status, '已接单');
      await act('seller', first);
      await act('seller', first === 'dispatch' ? 'cancel' : 'dispatch', 0, {}, 409);
    }
    assert.equal(
      (await current()).status,
      { reject: '已拒单', cancel: '已取消', dispatch: '履约中' }[first],
    );
    await balance(8000000, first === 'dispatch' ? 8000000 : 0);
  });

for (const when of ['退回前', '退回后', '新版确认后'])
  test('更正与补冻 ' + when, async (t) => {
    const { place, balance, api } = await setup(t);
    const { act, current, deliver, topup } = await place();
    await deliver(20100);
    await act('seller', 'confirm', 1, {}, 409);
    await balance(8000000, 8000000);
    if (when === '退回前') {
      await topup();
      await balance(8040000, 8040000);
    }
    await act('seller', 'return', 1, { reason: '净重有误' });
    if (when === '退回后') {
      await topup();
      await balance(8040000, 8000000);
    }
    const loadedKg = when === '新版确认后' ? 20050 : 19900;
    await act('seller', 'submit', 1, { ...receipt, loadedKg });
    await act('buyer', 'confirm', 1, {}, 409);
    await act('buyer', 'confirm', 2);
    if (when === '新版确认后') await topup();
    await topup([200, 409]);
    await balance(8040000, Math.max(8000000, loadedKg * 400));
    await act('seller', 'confirm', 2);
    await balance(8040000 - loadedKg * 400, 0);
    assert.equal((await current()).records.length, 2);
    assert.equal(
      (await api('seller')).orders[0].records.find((x) => x.version === 1).reason,
      '净重有误',
    );
  });

test('建单写入失败回滚后可重试，过期报价不可选', async (t) => {
  const { db, prepare, api, balance } = await setup(t);
  const body = await prepare();
  db.exec(
    "CREATE TRIGGER fault BEFORE INSERT ON trade_ledger WHEN NEW.type='冻结' BEGIN SELECT RAISE(ABORT,'test rollback'); END",
  );
  await api('buyer', body, 500);
  await balance(8000000, 0);
  assert.equal((await api('buyer')).orders.length, 0);
  db.exec('DROP TRIGGER fault');
  await api('buyer', body);
  await balance(8000000, 8000000);
  db.exec("UPDATE trade_quotes SET expiresAt='2000-01-01T00:00:00.000Z'");
  assert.equal((await api('buyer')).quotes.length, 0);
  await api('buyer', { ...body, requestId: crypto.randomUUID() }, 409);
});

test('买家核错车次退回，卖家重提后旧页面不能确认', async (t) => {
  const { place, balance } = await setup(t);
  const { act, current } = await place();
  await act('seller', 'accept');
  await act('seller', 'dispatch');
  await act('seller', 'submit', 0, { ...receipt, unloadProof: '另一车次02' });
  await act('buyer', 'return', 1, { reason: '车次不符' });
  assert.equal((await current()).status, '待更正');
  await balance(8000000, 8000000);
  await act('seller', 'submit', 1, receipt);
  await act('buyer', 'confirm', 1, {}, 409);
  await act('buyer', 'confirm', 2);
  await act('seller', 'confirm', 2);
  await balance(0, 0);
});

test('补款及扣款流水失败回滚后恢复', async (t) => {
  const { db, place, balance, api } = await setup(t);
  const { act, current, deliver, topup } = await place();
  await deliver(20100);
  const fail = (type) =>
    db.exec(
      "CREATE TRIGGER fault BEFORE INSERT ON trade_ledger WHEN NEW.type='" +
        type +
        "' BEGIN SELECT RAISE(ABORT,'test rollback'); END",
    );
  fail('补冻');
  await topup(500);
  await balance(8000000, 8000000);
  db.exec('DROP TRIGGER fault');
  await topup();
  fail('扣款');
  await act('seller', 'confirm', 1, {}, 500);
  assert.equal((await current()).status, '待卖家确认');
  await balance(8040000, 8040000);
  db.exec('DROP TRIGGER fault');
  await act('seller', 'confirm', 1);
  await balance(0, 0);
  assert.equal((await api('ops')).ledger.filter((x) => x.type === '扣款').length, 1);
});
