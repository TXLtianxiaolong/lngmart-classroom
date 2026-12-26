import assert from 'node:assert/strict';
import { test } from 'node:test';
import { restricted } from '../server/trade/funds.js';
import { fixture } from './trade-helpers.js';
import {
  deliver,
  interrupted,
  movement,
  propose,
  refused,
  request,
} from './fulfillment-helpers.js';
import {
  exampleE,
  interrupt,
  orderView,
  processReview,
  read,
  restrict,
  summary,
  totals,
  verify,
} from './finance-helpers.js';

const approve = 'approve-reviewed-amount';
const confirm = 'confirm-reviewed-settlement';

for (const kg of [0, 2000, 3600]) {
  test('02-G、02-H、06-H 本单实付 6.2 万元，保留其他 ' + kg + ' 千克订单的全部冻结', async (t) => {
    const f = await fixture(t);
    const { order, other, deposit } = await exampleE(f, kg);
    const signed = await f.act('buyer', order, approve);
    assert.equal(signed.heldFen, 10000000);
    assert.equal(signed.status, 'ISSUE');
    assert.equal(movement(f, order, 'DEBIT').length, 0);
    const settled = await f.act('seller', signed, confirm);
    assert.equal(settled.status, 'TERMINATED');
    assert.equal(settled.heldFen, 0);
    assert.equal(settled.settlement.amountFen, 6200000);
    assert.ok(!JSON.stringify(settled).includes('PAY-DEMO-E'));
    const otherFen = kg * 500;
    assert.deepEqual(totals(f), [1800000, otherFen, 1800000 - otherFen]);
    if (other) assert.equal((await orderView(f, other)).heldFen, otherFen);
    const byPayment = await read(f, 'ops', '/ledger?paymentNo=' + deposit.paymentNo);
    const byOrder = await read(f, 'ops', '/ledger?orderId=' + order.id);
    for (const rows of [byPayment.entries, byOrder.entries]) {
      assert.deepEqual(
        rows
          .filter((e) => e.type !== 'FREEZE')
          .map((e) => e.amountFen)
          .reverse(),
        [12000000, -12000000, 8000000, -10000000, -6200000],
      );
      assert.ok(
        rows
          .filter((e) => e.reviewId)
          .every((e) => e.orderId === order.id && e.paymentNo === deposit.paymentNo),
      );
    }
    const audit = await summary(f, settled);
    assert.equal(audit.result, 'MATCH');
    assert.equal(audit.review.verification.by, 'user-ops');
    assert.equal(audit.review.verification.buyerActor, 'user-buyer');
    assert.equal(audit.review.verification.sellerActor, 'user-seller');
    assert.equal(audit.review.verification.version, settled.settlement.version);
    assert.equal(audit.review.status, 'CORRECTED');
    assert.equal(restricted(f.db, 'buyer-01'), true);
    const closed = await processReview(f, audit.review, 'close', {
      reason: '复核回单与原单及流水一致',
    });
    assert.equal(closed.status, 'CLOSED');
    assert.equal(restricted(f.db, 'buyer-01'), false);
    assert.equal(movement(f, order, 'DEBIT').length, 1);
    assert.deepEqual(totals(f), [1800000, otherFen, 1800000 - otherFen]);
  });
}

test('02-I 仅补实际缺口 2,000 元，到账后重验并由双方确认', async (t) => {
  const f = await fixture(t);
  const { order, review } = await exampleE(f, 4000);
  assert.equal(order.review.shortfallFen, 200000);
  await refused(f, 'buyer', order, approve);
  await f.deposit(2000);
  await refused(f, 'buyer', order, approve);
  await verify(f, review, 8000000, order);
  const ready = await orderView(f, order);
  const signed = await f.act('buyer', ready, approve);
  const done = await f.act('seller', signed, confirm);
  assert.equal(done.status, 'TERMINATED');
  assert.deepEqual(totals(f), [2000000, 2000000, 0]);
  assert.equal(restricted(f.db, 'buyer-01'), true);
});

test('02-K 在四种资金变动与终态写入后逐一中断，重试、并发与断线重发不重记', async (t) => {
  const f = await fixture(t);
  const { order } = await exampleE(f);
  const signed = await f.act('buyer', order, approve);
  const send = (requestId) => request(f, 'seller', signed, confirm, { requestId });
  const once = () => send('settle-once');
  for (const type of ['REVERSE', 'REPOST', 'RELEASE', 'DEBIT', 'FINAL']) {
    await interrupt(t, f, type, once);
    assert.deepEqual(totals(f), [12000000, 10000000, 2000000]);
    assert.equal((await orderView(f, order)).version, signed.version);
    assert.equal(f.db.prepare('SELECT count(*) AS n FROM settlements').get().n, 0);
    assert.equal(f.db.prepare('SELECT count(*) AS n FROM ledger_entries').get().n, 2);
    assert.equal(f.db.prepare('SELECT status FROM deposits').get().status, 'POSTED');
    assert.equal(f.db.prepare('SELECT status FROM fund_reviews').get().status, 'VERIFIED');
  }
  const outcomes = await Promise.all([once(), send('competing')]);
  assert.deepEqual(outcomes.map((o) => o.status).sort(), [200, 409]);
  const repeat = await send(outcomes[0].status === 200 ? 'settle-once' : 'competing');
  assert.equal(repeat.data.status, 'TERMINATED');
  assert.deepEqual(totals(f), [1800000, 0, 1800000]);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM settlements').get().n, 1);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM ledger_entries').get().n, 6);
});

test('02-L 按装交割 19.8 吨，真实到账 99,000 元，直接合并结清无需补冻', async (t) => {
  const f = await fixture(t);
  const posted = await f.deposit();
  const delivered = await deliver(f, await f.order(), 19800);
  const open = await restrict(f, posted);
  const verified = await verify(f, open, 9900000, delivered);
  assert.equal(verified.verification.kind, 'normal');
  const signed = await f.act('buyer', await orderView(f, delivered), approve);
  const final = await f.act('seller', signed, confirm);
  assert.equal(final.status, 'COMPLETED');
  assert.equal(final.settlement.amountFen, 9900000);
  assert.equal((await summary(f, final)).result, 'MATCH');
  assert.deepEqual(totals(f), [0, 0, 0]);
});

test('零应付的合并处理只解冻，不写扣款', async (t) => {
  const f = await fixture(t);
  const posted = await f.deposit();
  const plan = await propose(f, await interrupted(f), { billedKg: 0, buyerFeeFen: 0 });
  await verify(f, await restrict(f, posted), 8000000, plan);
  const signed = await f.act('buyer', await orderView(f, plan), approve);
  const final = await f.act('seller', signed, confirm);
  assert.equal(final.status, 'TERMINATED');
  assert.equal(final.settlement.amountFen, 0);
  assert.equal(movement(f, plan, 'DEBIT').length, 0);
  assert.equal(movement(f, plan, 'RELEASE').length, 1);
  assert.deepEqual(totals(f), [8000000, 0, 8000000]);
});
