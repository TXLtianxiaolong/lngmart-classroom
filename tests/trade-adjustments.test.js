import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixture } from './trade-helpers.js';
import {
  balance,
  deliver,
  evidence,
  interruptedCommit,
  movement,
  refused,
  request,
  terminate,
} from './fulfillment-helpers.js';

async function terms(f, o, role, correctFen) {
  return {
    reason: '复核双方约定',
    correctFen,
    evidenceId: await evidence(f, o, 'adjustment', role),
  };
}
function current(o) {
  return { adjustmentId: o.adjustments.at(-1).id };
}
function approve(f, o, role) {
  return f.act(role, o, 'approve-adjustment', current(o));
}

test('06-E、06-G 示例 D 退回重提，不动原始结算，双方同意后退 1,000 元一次', async (t) => {
  const f = await fixture(t);
  await f.deposit();
  const o = await terminate(f);
  const form = await terms(f, o, 'buyer', 6050000);
  await refused(f, 'buyer', o, 'adjustments', { ...form, reason: ' ' });
  await refused(f, 'buyer', o, 'adjustments', { ...form, correctFen: -1 });
  const first = await f.act('buyer', o, 'adjustments', form);
  const id = current(first);
  await refused(f, 'seller', first, 'return-adjustment', { ...id, reason: '' });
  const back = await f.act('seller', first, 'return-adjustment', {
    ...id,
    reason: '以双方补充协议为准',
  });
  await refused(f, 'seller', back, 'resubmit-adjustment', id);
  const revised = await f.act('buyer', back, 'resubmit-adjustment', {
    ...id,
    ...(await terms(f, back, 'buyer', 6100000)),
  });
  assert.equal(revised.adjustments[0].versions[0].correctFen, 6050000);
  await refused(f, 'buyer', first, 'approve-adjustment', id);
  const one = await approve(f, revised, 'buyer');
  await refused(f, 'buyer', one, 'approve-adjustment', id);
  assert.equal((await balance(f)).availableFen, 5800000);
  interruptedCommit(f, 'seller', one, 'approve-adjustment', id);
  const done = await f.act('seller', one, 'approve-adjustment', { ...id, requestId: 'approval' });
  await f.act('seller', one, 'approve-adjustment', { ...id, requestId: 'approval' });
  assert.equal(done.status, 'TERMINATED');
  assert.deepEqual(done.settlement, o.settlement);
  assert.deepEqual(done.termination, o.termination);
  assert.equal(done.adjustments[0].deltaFen, -100000);
  assert.equal((await balance(f)).availableFen, 5900000);
  assert.equal(movement(f, o, 'REFUND').length, 1);
  const path = '/orders/' + o.id + '/adjustments/' + id.adjustmentId;
  assert.equal((await f.api('seller', path)).data.status, 'DONE');
  assert.equal((await f.api('ops', path)).status, 403);
  assert.equal(
    (await f.api('ops', '/ledger?adjustmentId=' + id.adjustmentId)).data.entries.length,
    1,
  );
  const again = await f.act('seller', done, 'adjustments', await terms(f, o, 'seller', 6150000));
  assert.equal(again.adjustments.at(-1).paidFen, 6100000);
  const paid = await approve(f, await approve(f, again, 'seller'), 'buyer');
  assert.equal((await balance(f)).availableFen, 5850000);
  const zero = await f.act('buyer', paid, 'adjustments', await terms(f, o, 'buyer', 6150000));
  const finished = await approve(f, await approve(f, zero, 'buyer'), 'seller');
  assert.equal(finished.adjustments.at(-1).deltaFen, 0);
  assert.equal(finished.adjustments.at(-1).status, 'DONE');
  assert.equal(movement(f, o, 'ADJUSTMENT').length, 1);
  assert.equal(movement(f, o, 'DEBIT')[0].total_delta_fen, -6200000);
});

test('06-F 可用 900 元不足补扣 1,000 元，补足后双方须重新签字', async (t) => {
  const f = await fixture(t);
  await f.deposit();
  const o = await terminate(f);
  await f.order(11420);
  assert.equal((await balance(f)).availableFen, 90000);
  const proposal = await f.act('seller', o, 'adjustments', await terms(f, o, 'seller', 6300000));
  const early = await approve(f, proposal, 'buyer');
  assert.deepEqual(early.adjustments[0].approvals, []);
  const blocked = await approve(f, early, 'seller');
  assert.equal(blocked.adjustments[0].retryRequired, true);
  assert.deepEqual(blocked.adjustments[0].approvals, []);
  assert.equal(movement(f, o, 'ADJUSTMENT').length, 0);
  await f.deposit(100);
  const one = await approve(f, blocked, 'seller');
  assert.equal((await balance(f)).availableFen, 100000);
  const done = await approve(f, one, 'buyer');
  assert.equal((await balance(f)).availableFen, 0);
  assert.equal(done.adjustments[0].deltaFen, 100000);
  assert.equal(done.status, 'TERMINATED');
});

test('06-D 原扣款与确认金额有差异时，调整按流水累计实付退补并保留原差异', async (t) => {
  const f = await fixture(t);
  await f.deposit();
  const signed = await f.act('buyer', await deliver(f, await f.order(), 19800), 'buyer-confirm');
  const order = await f.act('seller', signed, 'confirm');
  // 只在隔离测试库模拟原扣 10 万而实装仅值 9.9 万。
  f.db
    .prepare(
      "UPDATE ledger_entries SET total_delta_fen=-10000000 WHERE type='DEBIT' AND order_id=?",
    )
    .run(order.id);
  f.db.exec('UPDATE accounts SET total_fen=2000000');
  const draft = await f.act('buyer', order, 'adjustments', await terms(f, order, 'buyer', 9900000));
  assert.equal(draft.adjustments[0].paidFen, 10000000);
  assert.equal(draft.paidFen, 10000000);
  assert.equal(draft.adjustments[0].deltaFen, -100000);
  const done = await approve(f, await approve(f, draft, 'buyer'), 'seller');
  const summary = (await f.api('ops', '/settlements/' + done.id + '/summary')).data;
  assert.equal(summary.differenceFen, 100000);
  assert.equal(summary.paidFen, 9900000);
  assert.equal(done.paidFen, 9900000);
  assert.equal((await balance(f)).totalFen, 2100000);
});

test('普通单并发新建最多一张调整单，受限时双方同意也不能补扣', async (t) => {
  const f = await fixture(t);
  const deposit = await f.deposit();
  const signed = await f.act('buyer', await deliver(f, await f.order()), 'buyer-confirm');
  const done = await f.act('seller', signed, 'confirm');
  const responses = await Promise.all(
    ['buyer', 'seller'].map(async (role) =>
      request(f, role, done, 'adjustments', await terms(f, done, role, 10100000)),
    ),
  );
  assert.equal(responses.filter((r) => r.status === 409).length, 1);
  const draft = responses.find((r) => r.status < 300).data;
  assert.equal(draft.adjustments.length, 1);
  await f.post('ops', '/fund-reviews', { depositId: deposit.id, reason: '核对付款单' });
  const denied = await approve(f, await approve(f, draft, 'seller'), 'buyer');
  assert.equal(denied.status, 'COMPLETED');
  assert.equal(denied.adjustments[0].status, 'PENDING');
  assert.equal(movement(f, done, 'ADJUSTMENT').length, 0);
  assert.equal((await balance(f)).availableFen, 2000000);
});
