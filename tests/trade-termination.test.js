import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixture } from './trade-helpers.js';
import { orderView, processReview, restrict, verify } from './finance-helpers.js';
import {
  balance,
  begin,
  dispatch,
  evidence,
  interrupted,
  interruptedCommit,
  movement,
  propose,
  refused,
} from './fulfillment-helpers.js';

test('04-H 示例 B 只卸 12 吨，双方确认前保留冻结，按 62,000 元唯一结清', async (t) => {
  const f = await fixture(t);
  await f.deposit();
  const issue = await interrupted(f);
  const invalid = {
    deliveredKg: 12000,
    billedKg: 12000,
    basis: '双方认可',
    buyerFeeFen: 200000,
    sellerFeeFen: 100000,
    feeReason: '滞留费',
    evidenceId: await evidence(f, issue, 'termination'),
  };
  for (const overrides of [
    { deliveredKg: -1 },
    { billedKg: -1 },
    { basis: '' },
    { buyerFeeFen: -1 },
    { sellerFeeFen: -1 },
    { evidenceId: '' },
    { payableFen: 6300000 },
    { feeReason: '' },
    { cargoFen: 5000000 },
  ]) {
    await refused(f, 'seller', issue, 'propose-termination', { ...invalid, ...overrides });
  }
  const first = await propose(f, issue, { buyerFeeFen: 400000 });
  assert.equal(first.status, 'ISSUE');
  await refused(f, 'seller', first, 'confirm-termination');
  await refused(f, 'buyer', first, 'return-termination', { reason: '' });
  const returned = await f.act('buyer', first, 'return-termination', { reason: '未认可费用' });
  assert.equal(returned.heldFen, 10000000);
  assert.equal(movement(f, first, 'DEBIT').length, 0);
  const plan = await f.act('seller', returned, 'propose-termination', invalid);
  assert.equal(plan.termination.cargoFen, 6000000);
  assert.equal(plan.termination.payableFen, 6200000);
  assert.equal(plan.terminations[0].returnReason, '未认可费用');
  await refused(f, 'buyer', first, 'approve-termination');
  const approved = await f.act('buyer', plan, 'approve-termination');
  assert.equal(approved.status, 'TERMINATION_CONFIRM');
  assert.equal(approved.heldFen, 10000000);
  interruptedCommit(f, 'seller', approved, 'confirm-termination');
  const done = await f.act('seller', approved, 'confirm-termination', { requestId: 'end' });
  const retry = await f.act('seller', approved, 'confirm-termination', { requestId: 'end' });
  assert.deepEqual(retry.settlement, done.settlement);
  assert.equal(done.status, 'TERMINATED');
  assert.equal(done.heldFen, 0);
  assert.equal(done.settlement.amountFen, 6200000);
  assert.equal(movement(f, done, 'DEBIT').length, 1);
  assert.equal(movement(f, done, 'RELEASE').length, 1);
  assert.equal((await balance(f)).availableFen, 5800000);
});

test('05-I 示例 C 短款不补冻，真实到账后主动确认一次，保留另一单', async (t) => {
  const f = await fixture(t);
  await f.deposit(113000);
  await f.order(2000);
  const plan = await propose(f, await interrupted(f), { billedKg: 20000, buyerFeeFen: 500000 });
  const shortage = await refused(f, 'buyer', plan, 'approve-termination');
  assert.match(shortage.message, /2,000/);
  assert.equal((await balance(f)).reservedFen, 11000000);
  await f.deposit(2000);
  await refused(f, 'seller', plan, 'confirm-termination');
  interruptedCommit(f, 'buyer', plan, 'approve-termination');
  const approved = await f.act('buyer', plan, 'approve-termination');
  assert.equal(approved.termination.extraFrozenFen, 500000);
  const done = await f.act('seller', approved, 'confirm-termination');
  assert.equal(done.settlement.amountFen, 10500000);
  const { totalFen, reservedFen, availableFen } = await balance(f);
  assert.deepEqual([totalFen, reservedFen, availableFen], [1000000, 1000000, 0]);
  assert.equal(movement(f, done, 'TERMINATION_FREEZE').length, 1);
});

test('05-J 重复收运费的方案不能确认，退回重提零应付只解冻', async (t) => {
  const f = await fixture(t);
  await f.deposit();
  const loading = await begin(f, await f.order());
  const issue = await f.act('seller', loading, 'report-issue', {
    reason: '事故未交货',
    deliveredKg: 0,
  });
  const first = await propose(f, issue, { feeReason: '运费' });
  assert.equal(first.termination.duplicateFreight, true);
  await refused(f, 'buyer', first, 'approve-termination');
  const back = await f.act('buyer', first, 'return-termination', { reason: '到站价已含运费' });
  const plan = await propose(f, back, {
    deliveredKg: 0,
    billedKg: 0,
    buyerFeeFen: 0,
    sellerFeeFen: 100000,
  });
  await refused(f, 'buyer', first, 'approve-termination');
  const done = await f.act(
    'seller',
    await f.act('buyer', plan, 'approve-termination'),
    'confirm-termination',
  );
  assert.equal(done.status, 'TERMINATED');
  assert.equal(done.settlement.amountFen, 0);
  assert.equal(movement(f, done, 'DEBIT').length, 0);
  assert.equal(movement(f, done, 'RELEASE').length, 1);
  assert.equal((await balance(f)).availableFen, 12000000);
});

test('异常费用已确认后暂停核实错款，解除后双方按原进度恢复，不重复补冻', async (t) => {
  const f = await fixture(t);
  const deposit = await f.deposit();
  const plan = await propose(f, await interrupted(f), { billedKg: 20000, buyerFeeFen: 500000 });
  const approved = await f.act('buyer', plan, 'approve-termination');
  const review = await restrict(f, deposit);
  const paused = await orderView(f, approved);
  assert.equal(paused.status, 'ISSUE');
  await refused(f, 'seller', paused, 'confirm-termination');
  const corrected = await processReview(f, await verify(f, review, 11900000), 'correct');
  await processReview(f, corrected, 'close', { reason: '原付款单已复核' });
  const released = await orderView(f, approved);
  await refused(f, 'buyer', released, 'approve-termination');
  const restored = await f.act(
    'buyer',
    await f.act('seller', released, 'agree-resume'),
    'agree-resume',
  );
  assert.equal(restored.status, 'TERMINATION_CONFIRM');
  assert.deepEqual(restored.buyerConfirmation, approved.buyerConfirmation);
  const done = await f.act('seller', restored, 'confirm-termination');
  assert.equal(done.settlement.amountFen, 10500000);
  assert.equal(movement(f, approved, 'TERMINATION_FREEZE').length, 1);
  assert.equal((await balance(f)).availableFen, 1400000);
});

test('05-O 多装授权与终止确认独立，只追加 1,000 元', async (t) => {
  const f = await fixture(t);
  await f.deposit();
  const sent = await dispatch(f, await f.order(), 21000);
  const issue = await f.act('buyer', sent, 'report-issue', { reason: '途中故障' });
  const plan = await propose(f, issue, {
    deliveredKg: 21000,
    billedKg: 21000,
    buyerFeeFen: 100000,
  });
  await refused(f, 'seller', plan, 'confirm-termination');
  assert.equal(plan.heldFen, 10500000);
  const approved = await f.act('buyer', plan, 'approve-termination', { requestId: 'terminate' });
  await f.act('buyer', plan, 'approve-termination', { requestId: 'terminate' });
  assert.equal(approved.heldFen, 10600000);
  const done = await f.act('seller', approved, 'confirm-termination');
  assert.equal(movement(f, done, 'TERMINATION_FREEZE')[0].reserved_delta_fen, 100000);
  assert.equal((await balance(f)).availableFen, 1400000);
});
