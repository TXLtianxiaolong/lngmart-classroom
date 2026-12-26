import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixture } from './trade-helpers.js';
import {
  balance,
  begin,
  interruptedCommit,
  load,
  movement,
  refused,
} from './fulfillment-helpers.js';

test('04-K、05-L 同意多装才全额补冻，未授权、短款、补款本身都不能发车', async (t) => {
  const f = await fixture(t);
  await f.deposit(103000);
  const o = await load(f, await begin(f, await f.order()), 21000);
  assert.equal(o.progress, 'EXTRA');
  for (const action of ['dispatch', 'fulfill', 'confirm', 'approve-extra'])
    await refused(f, 'seller', o, action);
  await refused(f, 'buyer', o, 'buyer-confirm');
  const short = await refused(f, 'buyer', o, 'approve-extra');
  assert.equal(short.code, 'INSUFFICIENT_FUNDS');
  assert.match(short.message, /2,000/);
  const seller = (await f.api('seller', '/orders/' + o.id)).data;
  assert.equal(seller.account, undefined);
  assert.equal(seller.shortfallFen, undefined);
  assert.equal((await balance(f)).reservedFen, 10000000);
  await f.deposit(2000);
  await refused(f, 'seller', o, 'dispatch');
  interruptedCommit(f, 'buyer', o, 'approve-extra');
  const approved = await f.act('buyer', o, 'approve-extra', { requestId: 'approve' });
  await f.act('buyer', o, 'approve-extra', { requestId: 'approve' });
  assert.equal(approved.status, 'FULFILLING');
  assert.equal(approved.progress, 'READY');
  assert.equal(approved.buyerConfirmedAt, undefined);
  assert.equal(approved.load.extraFrozenFen, 500000);
  assert.equal((await balance(f)).availableFen, 0);
  assert.equal(movement(f, o, 'EXTRA_FREEZE').length, 1);
  const sent = await f.act('seller', approved, 'dispatch');
  assert.equal(sent.progress, 'DISPATCHED');
  await refused(f, 'seller', sent, 'dispatch');
});

test('04-L 变更装货依据须再次同意，只补差额，改回 20 吨保留已冻结额', async (t) => {
  const f = await fixture(t);
  await f.deposit();
  const first = await load(f, await begin(f, await f.order()), 21000);
  const original = await f.act('buyer', first, 'approve-extra');
  const revised = await load(f, original, 21200);
  assert.equal(revised.progress, 'EXTRA');
  assert.equal(revised.load.approvedAt, undefined);
  assert.equal(revised.loads[0].approvedAt, original.load.approvedAt);
  await refused(f, 'seller', original, 'dispatch');
  await refused(f, 'seller', revised, 'dispatch');
  const approved = await f.act('buyer', revised, 'approve-extra');
  assert.equal(approved.load.extraFrozenFen, 100000);
  const noExtra = await load(f, approved, 21000);
  assert.equal(noExtra.progress, 'EXTRA');
  const reapproved = await f.act('buyer', noExtra, 'approve-extra');
  assert.equal(reapproved.load.extraFrozenFen, 0);
  const regular = await load(f, reapproved, 20000);
  assert.equal(regular.progress, 'READY');
  assert.equal(regular.heldFen, 10600000);
  assert.deepEqual(
    movement(f, regular, 'EXTRA_FREEZE').map((e) => e.reserved_delta_fen),
    [500000, 100000],
  );
  const sent = await f.act('seller', regular, 'dispatch');
  assert.equal(sent.dispatchLoadVersion, 4);
});
