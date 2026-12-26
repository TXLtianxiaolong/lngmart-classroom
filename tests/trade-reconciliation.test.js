import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixture } from './trade-helpers.js';
import { read, summary, totals } from './finance-helpers.js';
import { deliver, evidence, interrupted, propose, terminate } from './fulfillment-helpers.js';

async function complete(f, kg = 20000) {
  const delivered = await deliver(f, await f.order(), kg);
  const signed = await f.act('buyer', delivered, 'buyer-confirm');
  return f.act('seller', signed, 'confirm');
}

test('06-C 未结、取消、拒单和超时关闭的复核不计入其他冻结', async (t) => {
  const f = await fixture(t);
  await f.deposit(500000);
  await f.order(2000);
  const pending = await f.order();
  assert.equal((await summary(f, pending)).result, 'PENDING');
  const cancelled = await f.act('buyer', pending, 'cancel');
  const rejected = await f.act('seller', await f.order(), 'reject', { reason: '无货' });
  const submitted = await f.order();
  const confirmed = await f.act('buyer', await deliver(f, await f.order()), 'buyer-confirm');
  assert.equal((await summary(f, confirmed)).result, 'PENDING');
  f.advance(31 * 60000);
  await f.deposit(1);
  const expired = await read(f, 'buyer', '/orders/' + submitted.id);
  assert.equal(expired.status, 'EXPIRED');
  for (const order of [cancelled, rejected, expired]) {
    const data = await summary(f, order);
    assert.equal(data.result, 'MATCH');
    assert.equal(data.expectedFen, 0);
    assert.equal(data.debitCount, 0);
    assert.equal(data.heldFen, 0);
  }
});

for (const [kg, expectedFen] of [
  [20000, 10000000],
  [19800, 9900000],
  [21000, 10500000],
]) {
  test('05-N、06-C、06-D 复算 ' + kg + ' 千克，注入原始多扣 1,000 元并核实只读', async (t) => {
    const f = await fixture(t);
    await f.deposit();
    const order = await complete(f, kg);
    const before = await summary(f, order);
    assert.equal(before.expectedFen, expectedFen);
    assert.equal(before.debitedFen, expectedFen);
    assert.equal(before.debitCount, 1);
    assert.equal(before.initialFen, 10000000);
    assert.equal(before.extraFen, kg > 20000 ? 500000 : 0);
    assert.equal(before.heldFen, 0);
    assert.equal(before.result, 'MATCH');
    if (kg > 20000) {
      assert.ok(before.approvedAt <= before.dispatchedAt);
      assert.ok(before.dispatchedAt <= before.buyerConfirmedAt);
    }
    const balance = totals(f);
    f.db
      .prepare(
        "UPDATE ledger_entries SET total_delta_fen=total_delta_fen-100000 WHERE order_id=? AND type='DEBIT'",
      )
      .run(order.id);
    const mismatch = await summary(f, order);
    assert.equal(mismatch.result, 'MISMATCH');
    assert.equal(mismatch.differenceFen, 100000);
    assert.equal(mismatch.expectedFen, expectedFen);
    assert.equal(mismatch.debitedFen, expectedFen + 100000);
    assert.ok(mismatch.differences.some((issue) => issue.includes('多扣')));
    assert.deepEqual(await summary(f, order), mismatch);
    assert.deepEqual(totals(f), balance);
  });
}

test('06-B 异常明细独立复算并区分额外补冻', async (t) => {
  const f = await fixture(t);
  await f.deposit(240000);
  const first = await terminate(f);
  const firstSummary = await summary(f, first);
  assert.equal(firstSummary.expectedFen, 6200000);
  assert.equal(firstSummary.termination.cargoFen, 6000000);
  assert.equal(firstSummary.termination.buyerFeeFen, 200000);
  assert.equal(firstSummary.result, 'MATCH');
  const plan = await propose(f, await interrupted(f), { billedKg: 20000, buyerFeeFen: 500000 });
  const buyer = await f.act('buyer', plan, 'approve-termination');
  const second = await f.act('seller', buyer, 'confirm-termination');
  const data = await summary(f, second);
  assert.equal(data.expectedFen, 10500000);
  assert.equal(data.terminationExtraFen, 500000);
  assert.equal(data.result, 'MATCH');
});

test('06-B、06-D 调整单与原订单双向核对，单独保留初次扣款差异', async (t) => {
  const f = await fixture(t);
  await f.deposit();
  const order = await terminate(f);
  const draft = await f.act('buyer', order, 'adjustments', {
    evidenceId: await evidence(f, order, 'adjustment', 'buyer'),
    correctFen: 6100000,
    reason: '只承担一千元额外费用',
  });
  const adjustmentId = draft.adjustments[0].id;
  const signed = await f.act('buyer', draft, 'approve-adjustment', { adjustmentId });
  await f.act('seller', signed, 'approve-adjustment', { adjustmentId });
  const rows = await read(f, 'ops', '/ledger?adjustmentId=' + adjustmentId);
  assert.equal(rows.entries[0].type, 'REFUND');
  assert.equal(rows.entries[0].orderId, order.id);
  assert.equal(rows.entries[0].amountFen, 100000);
  const result = await summary(f, order);
  assert.equal(result.expectedFen, 6200000);
  assert.equal(result.debitedFen, 6200000);
  assert.equal(result.paidFen, 6100000);
  assert.equal(result.adjustments[0].deltaFen, -100000);
  assert.equal(result.result, 'MATCH');
  assert.deepEqual(totals(f), [5900000, 0, 5900000]);
  f.db
    .prepare("UPDATE ledger_entries SET total_delta_fen=-6300000 WHERE order_id=? AND type='DEBIT'")
    .run(order.id);
  const discrepancy = await summary(f, order);
  assert.equal(discrepancy.result, 'MISMATCH');
  assert.equal(discrepancy.differenceFen, 100000);
  assert.equal(discrepancy.paidFen, 6200000);
});
