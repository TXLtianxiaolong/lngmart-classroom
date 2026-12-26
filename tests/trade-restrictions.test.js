import assert from 'node:assert/strict';
import { test } from 'node:test';
import { restricted } from '../server/trade/funds.js';
import { fixture } from './trade-helpers.js';
import { deliver, evidence, movement, refused } from './fulfillment-helpers.js';
import {
  interrupt,
  orderView,
  pathFor,
  processReview,
  restrict,
  totals,
  verify,
} from './finance-helpers.js';

const proof = { reason: '原流水、冲正和正确重登与收款回单核对一致' };

test('02-D 未装货订单保留冻结，暂停新增占用，可按规则取消，运营复核后解除', async (t) => {
  const f = await fixture(t);
  const posted = await f.deposit(210000);
  const order = await f.order(30000);
  const review = await restrict(f, posted);
  assert.deepEqual(totals(f), [21000000, 15000000, 6000000]);
  const pending = await orderView(f, order);
  assert.equal(pending.status, 'PENDING');
  assert.equal(pending.restricted, true);
  assert.equal((await f.api('buyer', '/bootstrap')).data.fundsRestricted, true);
  assert.deepEqual((await f.api('ops', '/bootstrap')).data.restrictedBuyerIds, ['buyer-01']);
  assert.equal('fundsRestricted' in (await f.api('seller', '/bootstrap')).data, false);
  const quote = await f.quote();
  const response = await f.api('buyer', '/orders', {
    quoteId: quote.id,
    orderedKg: 1000,
    priceFenPerTon: 500000,
    deliveryAddressId: 'address-01',
    arrivalDueAt: new Date(f.now() + 3600000).toISOString(),
    contactName: '测试',
    contactPhone: '13800000000',
  });
  assert.equal(response.data.error.code, 'FUNDS_RESTRICTED');
  const accepted = await f.act('seller', pending, 'accept');
  await refused(f, 'seller', accepted, 'start');
  const request = await f.act('seller', accepted, 'request-cancellation', { reason: '库存不足' });
  const cancelled = await f.act('buyer', request, 'answer-cancellation', {
    cancellationId: request.cancellation.id,
    agree: true,
  });
  assert.equal(cancelled.status, 'CANCELLED');
  assert.equal(cancelled.restricted, true);
  assert.deepEqual(totals(f), [21000000, 0, 21000000]);
  const verified = await verify(f, review, 12000000);
  const corrected = await processReview(f, verified, 'correct');
  assert.equal(restricted(f.db, 'buyer-01'), true);
  assert.equal(
    (await f.api('ops', pathFor(corrected, 'close'), { expectedVersion: corrected.version }))
      .status,
    400,
  );
  await processReview(f, corrected, 'close', proof);
  assert.equal(restricted(f.db, 'buyer-01'), false);
  assert.deepEqual(totals(f), [12000000, 0, 12000000]);
  assert.equal((await orderView(f, order)).status, 'CANCELLED');
});

test('02-E 补足 3 万后重验，保留原冻结成组纠错，重登中断账款全部还原', async (t) => {
  const f = await fixture(t);
  const posted = await f.deposit(210000);
  const order = await f.act('seller', await f.order(30000), 'accept');
  const open = await restrict(f, posted);
  const insufficient = await verify(f, open, 12000000);
  assert.equal(insufficient.verification.mode, 'WAIT');
  assert.equal(insufficient.verification.shortfallFen, 3000000);
  await f.deposit(30000);
  const verified = await verify(f, insufficient, 12000000);
  assert.equal(verified.verification.mode, 'KEEP');
  const correct = () =>
    f.api('ops', pathFor(verified, 'correct'), {
      expectedVersion: verified.version,
      requestId: 'handle-once',
    });
  await interrupt(t, f, 'REPOST', correct);
  assert.deepEqual(totals(f), [24000000, 15000000, 9000000]);
  assert.equal(
    f.db.prepare("SELECT COUNT(*) AS n FROM ledger_entries WHERE type='REVERSE'").get().n,
    0,
  );
  const corrected = (await correct()).data;
  assert.equal(corrected.status, 'CORRECTED');
  assert.equal((await correct()).data.status, 'CORRECTED');
  assert.deepEqual(totals(f), [15000000, 15000000, 0]);
  assert.equal(restricted(f.db, 'buyer-01'), true);
  await processReview(f, corrected, 'close', proof);
  const restored = await orderView(f, order, 'seller');
  assert.equal(restored.status, 'ACCEPTED');
  assert.ok(restored.actions.includes('start'));
  assert.equal(movement(f, order, 'FREEZE').length, 1);
});

test('02-F 待卖家确认被暂停，复核后仍需双方恢复才允许本单结清', async (t) => {
  const f = await fixture(t);
  const posted = await f.deposit(210000);
  const delivered = await deliver(f, await f.order(30000), 30000);
  const checked = await f.act('buyer', delivered, 'buyer-confirm');
  const open = await restrict(f, posted);
  const paused = await orderView(f, checked, 'seller');
  assert.equal(paused.status, 'ISSUE');
  assert.equal(paused.previousStatus, 'SELLER_CONFIRM');
  assert.deepEqual(paused.buyerConfirmation, checked.buyerConfirmation);
  await refused(f, 'seller', paused, 'confirm');
  await refused(f, 'buyer', paused, 'agree-resume');
  await f.deposit(30000);
  const verified = await verify(f, open, 12000000);
  const corrected = await processReview(f, verified, 'correct');
  await processReview(f, corrected, 'close', proof);
  const first = await f.act('buyer', await orderView(f, checked), 'agree-resume');
  assert.equal(first.status, 'ISSUE');
  const resumed = await f.act('seller', first, 'agree-resume');
  assert.equal(resumed.status, 'SELLER_CONFIRM');
  assert.equal(resumed.dispatchedAt, checked.dispatchedAt);
  const done = await f.act('seller', resumed, 'confirm');
  assert.equal(done.status, 'COMPLETED');
  assert.deepEqual(totals(f), [0, 0, 0]);
  assert.equal(movement(f, done, 'DEBIT').length, 1);
});

test('已结清订单不重开，受限时禁止调整补扣，多个核实事项分别解除', async (t) => {
  const f = await fixture(t);
  const initial = await f.deposit(120000);
  const extra = await f.deposit(10000);
  const buyer = await f.act('buyer', await deliver(f, await f.order()), 'buyer-confirm');
  const done = await f.act('seller', buyer, 'confirm');
  const one = await restrict(f, initial);
  const two = await restrict(f, extra);
  const first = await processReview(f, await verify(f, one, 11900000), 'correct');
  await processReview(f, first, 'close', proof);
  assert.equal(restricted(f.db, 'buyer-01'), true);
  const ready = await orderView(f, done);
  assert.equal(ready.status, 'COMPLETED');
  const evidenceId = await evidence(f, ready, 'adjustment', 'buyer');
  const pending = await f.act('buyer', ready, 'adjustments', {
    reason: '核对补差',
    correctFen: 10100000,
    evidenceId,
  });
  const params = { adjustmentId: pending.adjustments[0].id };
  const mine = await f.act('buyer', pending, 'approve-adjustment', params);
  const blocked = await f.act('seller', mine, 'approve-adjustment', params);
  assert.equal(blocked.adjustments[0].status, 'PENDING');
  assert.equal(movement(f, done, 'ADJUSTMENT').length, 0);
  assert.equal(movement(f, done, 'DEBIT').length, 1);
  const second = await processReview(f, await verify(f, two, 900000), 'correct');
  await processReview(f, second, 'close', proof);
  assert.equal(restricted(f.db, 'buyer-01'), false);
});
