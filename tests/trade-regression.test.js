import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './trade-helpers.js';
import { movement, request, deliver } from './fulfillment-helpers.js';
import { summary, totals } from './finance-helpers.js';
import { api } from '../web/trade/client.js';

test('04-O 卖家取消与开始装货并发，交替发起顺序共 20 轮', async (t) => {
  const f = await fixture(t);
  await f.deposit(2400000);
  const wins = {};
  for (let i = 0; i < 20; i++) {
    const order = await f.act('seller', await f.order(), 'accept');
    const actions = ['request-cancellation', 'start'];
    if (i % 2) actions.reverse();
    const responses = await Promise.all(
      actions.map((a) =>
        request(f, 'seller', order, a, a === 'start' ? {} : { reason: '库存不足' }),
      ),
    );
    const ok = responses.filter((r) => r.status >= 200 && r.status < 300);
    assert.equal(ok.length, 1);
    assert.equal(responses.filter((r) => r.status === 409).length, 1);
    const { data } = await f.api('buyer', '/orders/' + order.id);
    assert.equal(data.version, order.version + 1);
    assert.equal(data.status, ok[0].data.status);
    assert.equal(
      data.status,
      actions[responses.indexOf(ok[0])] === 'start' ? 'FULFILLING' : 'CANCELLING',
    );
    assert.equal(data.heldFen, 10000000);
    for (const type of ['RELEASE', 'DEBIT']) assert.equal(movement(f, order, type).length, 0);
    wins[data.status] = (wins[data.status] || 0) + 1;
  }
  t.diagnostic(JSON.stringify(wins));
  assert.deepEqual(totals(f), [240000000, 200000000, 40000000]);
});
for (const [name, change, expected] of [
  [
    '发车版本缺失',
    (o) => {
      o.dispatchLoadVersion = 999;
    },
    '无法核对发车时的装货版本',
  ],
  [
    '确认人不一致',
    (o) => {
      o.settlement.actorId = 'test-other';
    },
    '双方确认记录、版本或应付金额不符',
  ],
  [
    '发车前多装授权版本不符',
    (o) => {
      o.load.approvedVersion = 999;
    },
    '多装授权版本或时间不符',
  ],
]) {
  test('运营对账识别' + name + '，不改账', async (t) => {
    const f = await fixture(t);
    await f.deposit();
    const shipped = await deliver(f, await f.order(), 21000);
    const done = await f.act('seller', await f.act('buyer', shipped, 'buyer-confirm'), 'confirm');
    assert.equal((await summary(f, done)).result, 'MATCH');
    const before = totals(f);
    const doc = JSON.parse(
      f.db.prepare('SELECT document FROM orders WHERE id=?').get(done.id).document,
    );
    change(doc);
    f.db.prepare('UPDATE orders SET document=? WHERE id=?').run(JSON.stringify(doc), done.id);
    const out = await summary(f, done);
    assert.equal(out.result, 'MISMATCH');
    assert.ok(out.differences.includes(expected));
    assert.deepEqual(totals(f), before);
    assert.equal(movement(f, done, 'DEBIT').length, 1);
  });
}
test('前端收到 HTTP 409 后保留状态、错误码和提示，不自动重发', async (t) => {
  const mock = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ error: { code: 'STALE', message: '订单已更新' } }, { status: 409 }),
  );
  await assert.rejects(api({}, '/orders/test/start', { expectedVersion: 1 }), {
    code: 'STALE',
    message: '订单已更新',
    status: 409,
  });
  assert.equal(mock.mock.callCount(), 1);
});
