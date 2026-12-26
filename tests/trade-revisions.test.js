import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixture } from './trade-helpers.js';
import { balance, deliver, evidence, fulfill, movement, refused } from './fulfillment-helpers.js';

test('05-D、05-E、05-H 退回与重提绑定当前轮次，卸货更正保留有效多装授权', async (t) => {
  const f = await fixture(t);
  await f.deposit();
  const first = await deliver(f, await f.order(), 21000);
  await refused(f, 'buyer', first, 'return-delivery', { reason: ' ' });
  const returned = await f.act('buyer', first, 'return-delivery', { reason: '错传另一车次' });
  assert.equal(returned.status, 'CORRECTING');
  await refused(f, 'seller', returned, 'fulfill', { unloadedKg: 21000 });
  await refused(f, 'buyer', returned, 'fulfill');
  await refused(f, 'seller', returned, 'confirm');
  const second = await fulfill(f, returned, 20900);
  assert.equal(second.delivery.version, 2);
  assert.equal(second.deliveries[0].returnReason, '错传另一车次');
  assert.deepEqual(second.load, first.load);
  await refused(f, 'buyer', first, 'buyer-confirm');
  await refused(f, 'buyer', first, 'return-delivery', { reason: '旧页' });
  const returnedAgain = await f.act('buyer', second, 'return-delivery', { reason: '第二轮退回' });
  const form = { unloadedKg: 21000, evidenceId: await evidence(f, returnedAgain, 'unload') };
  await refused(f, 'seller', returned, 'fulfill', form);
  const final = await f.act('seller', returnedAgain, 'fulfill', form);
  assert.equal(final.deliveries[1].returnReason, '第二轮退回');
  const approved = await f.act('buyer', final, 'buyer-confirm');
  assert.equal(approved.buyerConfirmation.version, 3);
  assert.equal(movement(f, first, 'EXTRA_FREEZE').length, 1);
  assert.equal((await balance(f)).reservedFen, 10500000);
});

test('普通交货退回后按 20 吨重提，买家核对新版本与原单价', async (t) => {
  const f = await fixture(t);
  await f.deposit();
  const first = await deliver(f, await f.order(), 20000, 19000);
  const returned = await f.act('buyer', first, 'return-delivery', { reason: '重量录错' });
  const second = await fulfill(f, returned);
  const signed = await f.act('buyer', second, 'buyer-confirm');
  assert.equal(signed.delivery.unloadedKg, 20000);
  assert.equal(signed.buyerConfirmation.amountFen, 10000000);
  assert.equal(signed.buyerConfirmation.version, 2);
});
