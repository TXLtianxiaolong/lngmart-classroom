import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixture } from './trade-helpers.js';
import { deliver, refused, request } from './fulfillment-helpers.js';
import { exampleE, orderView, pathFor, read, restrict, totals, verify } from './finance-helpers.js';

for (const [kg, reserved, missing] of [
  [0, 0, 0],
  [2000, 1000000, 0],
  [3600, 1800000, 0],
  [4000, 2000000, 200000],
]) {
  test('例 E 核实其他冻结 ' + reserved + ' 分，仅缺 ' + missing + ' 分', async (t) => {
    const f = await fixture(t);
    const { order, review } = await exampleE(f, kg);
    const v = review.verification;
    assert.equal(v.otherHeldFen, reserved);
    assert.equal(v.payableFen, 6200000);
    assert.equal(v.shortfallFen, missing);
    assert.equal(v.mode, missing ? 'SHORT' : 'COMBINED');
    assert.equal(order.review.shortfallFen, missing);
    assert.equal(order.actions.includes('approve-reviewed-amount'), !missing);
    assert.deepEqual(totals(f), [12000000, 10000000 + reserved, 2000000 - reserved]);
    const seller = await orderView(f, order, 'seller');
    for (const key of [
      'otherHeldFen',
      'totalFen',
      'actualFen',
      'shortfallFen',
      'paymentNo',
      'realTotalFen',
      'availableFen',
      'PAY-DEMO-E',
    ]) {
      assert.equal(JSON.stringify(seller).includes(key), false, key);
    }
    assert.equal(seller.review.amountFen, 6200000);
  });
}

test('未装货、交付争议与已结订单均不能借核实转为结清', async (t) => {
  const f = await fixture(t);
  const payment = await f.deposit(320000);
  const initial = await f.order();
  const buyer = await f.act('buyer', await deliver(f, await f.order()), 'buyer-confirm');
  const closed = await f.act('seller', buyer, 'confirm');
  const issue = await f.act('buyer', await deliver(f, await f.order()), 'report-issue', {
    reason: '装货记录存在争议',
  });
  const review = await restrict(f, payment);
  for (const order of [initial, issue, closed]) {
    const { status, data } = await f.api('ops', pathFor(review, 'verify'), {
      reason: '核实真实到账',
      actualFen: 18000000,
      orderId: order.id,
      expectedVersion: review.version,
    });
    assert.equal(status, 409);
    assert.equal(data.error.code, 'NOT_ELIGIBLE');
  }
  assert.deepEqual(totals(f), [22000000, 20000000, 2000000]);
  assert.equal((await orderView(f, closed)).status, 'COMPLETED');
});

test('02-J 运营不得代扣，超时只提醒，争议与新版本废止旧核实', async (t) => {
  const f = await fixture(t);
  const { order, review } = await exampleE(f);
  await refused(f, 'seller', order, 'confirm-reviewed-settlement');
  await refused(f, 'ops', order, 'approve-reviewed-amount');
  await refused(f, 'ops', order, 'confirm-reviewed-settlement');
  await refused(f, 'seller', order, 'approve-reviewed-amount');
  assert.equal((await f.api('buyer', '/fund-reviews')).status, 403);
  assert.equal(
    (await f.api('seller', pathFor(review, 'correct'), { expectedVersion: review.version })).status,
    403,
  );
  f.advance(61 * 60000);
  const { scan } = await import('../server/trade/deadlines.js');
  scan(f.db, { now: f.now, remindMinutes: 30, escalateMinutes: 60 });
  const delayed = await orderView(f, order);
  assert.equal(delayed.status, 'ISSUE');
  assert.equal(delayed.review.buyerConfirmedAt, undefined);
  assert.ok(delayed.notices.length >= 2);
  const signed = await f.act('buyer', delayed, 'approve-reviewed-amount');
  f.advance(61 * 60000);
  scan(f.db, { now: f.now, remindMinutes: 30, escalateMinutes: 60 });
  assert.ok((await orderView(f, signed)).notices.length >= 4);
  const dispute = await f.act('buyer', signed, 'report-issue', { reason: '费用未达成一致' });
  assert.equal(dispute.review.stale, true);
  await refused(f, 'seller', signed, 'confirm-reviewed-settlement');
  await refused(f, 'seller', dispute, 'confirm-reviewed-settlement');
  assert.deepEqual(totals(f), [12000000, 10000000, 2000000]);
});

test('02-J 核实后余额变化及新金额均须运营重验，买家重新确认', async (t) => {
  const f = await fixture(t);
  const { order } = await exampleE(f);
  const signed = await f.act('buyer', order, 'approve-reviewed-amount');
  await f.deposit(1000);
  const stale = await orderView(f, signed);
  assert.equal(stale.review.stale, true);
  const refusedResult = await request(f, 'seller', signed, 'confirm-reviewed-settlement');
  assert.equal(refusedResult.status, 409);
  const [latest] = (await read(f, 'ops', '/fund-reviews')).reviews;
  assert.equal(latest.verification.stale, true);
  const newReview = await verify(f, latest, 8100000, order);
  assert.equal(newReview.verification.buyerConfirmedAt, undefined);
  const next = await orderView(f, order);
  assert.ok(next.actions.includes('approve-reviewed-amount'));
  await refused(f, 'seller', next, 'confirm-reviewed-settlement');
  await refused(f, 'seller', signed, 'confirm-reviewed-settlement');
  assert.deepEqual(totals(f), [12100000, 10000000, 2100000]);
});
