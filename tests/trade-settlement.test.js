import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixture } from './trade-helpers.js';
import {
  balance,
  deliver,
  interruptedCommit,
  movement,
  refused,
  request,
} from './fulfillment-helpers.js';

test('05-B、05-C 最终确认中断、并发与丢失响应重试，一单扣一次，保留其他占用', async (t) => {
  const f = await fixture(t);
  await f.deposit();
  const other = await f.order(2000);
  const o = await f.act('buyer', await deliver(f, await f.order()), 'buyer-confirm');
  interruptedCommit(f, 'seller', o, 'confirm');
  const calls = await Promise.all(
    ['first', 'second'].map((requestId) => request(f, 'seller', o, 'confirm', { requestId })),
  );
  const success = calls.findIndex((r) => r.status < 300);
  assert.ok(success >= 0);
  assert.equal(calls[1 - success].status, 409);
  const done = await f.act('seller', o, 'confirm', { requestId: ['first', 'second'][success] });
  assert.equal(done.status, 'COMPLETED');
  assert.equal(done.heldFen, 0);
  assert.equal(done.settlement.amountFen, 10000000);
  await refused(f, 'seller', done, 'confirm');
  const { totalFen, availableFen, reservedFen } = await balance(f);
  assert.deepEqual([totalFen, availableFen, reservedFen], [2000000, 1000000, 1000000]);
  assert.equal((await f.api('buyer', '/orders/' + other.id)).data.heldFen, 1000000);
  assert.equal(movement(f, o, 'RELEASE').length, 1);
  assert.equal(movement(f, o, 'DEBIT').length, 1);
  assert.equal(
    f.db.prepare('SELECT count(*) AS n FROM settlements WHERE order_id=?').get(o.id).n,
    1,
  );
});

for (const [kg, due] of [
  [19800, 9900000],
  [19999, 9999500],
  [20000, 10000000],
  [21000, 10500000],
]) {
  test('05-F、05-G 按实装 ' + kg + ' 千克结算，少装不退款、多装不重复补冻', async (t) => {
    const f = await fixture(t);
    await f.deposit();
    const delivered = await deliver(f, await f.order(), kg, kg - 10);
    const approved = await f.act('buyer', delivered, 'buyer-confirm');
    const before = await balance(f);
    assert.equal(before.totalFen, 12000000);
    assert.equal(before.reservedFen, Math.max(10000000, due));
    const done = await f.act('seller', approved, 'confirm');
    assert.equal(done.orderedKg, 20000);
    assert.equal(done.settlement.amountFen, due);
    assert.equal(done.settlement.kind, 'normal');
    assert.equal(movement(f, done, 'EXTRA_FREEZE').length, kg > 20000 ? 1 : 0);
    assert.equal(movement(f, done, 'REFUND').length, 0);
    assert.equal(movement(f, done, 'DEBIT')[0].total_delta_fen, -due);
    assert.equal((await balance(f)).availableFen, 12000000 - due);
  });
}
