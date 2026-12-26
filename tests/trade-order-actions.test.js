import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixture } from './trade-helpers.js';
import { balance, movement, refused, request } from './fulfillment-helpers.js';

test('03-E 买家待接单时取消，旧页接单被拦截，重放取消只解冻一次', async (t) => {
  const f = await fixture(t);
  await f.deposit();
  const pending = await f.order();
  await refused(f, 'seller', pending, 'cancel');
  await refused(f, 'buyer', pending, 'accept');
  const body = { requestId: 'cancel', reason: '收货计划变更' };
  const cancelled = await f.act('buyer', pending, 'cancel', body);
  assert.equal(cancelled.status, 'CANCELLED');
  assert.equal(cancelled.reason, body.reason);
  assert.equal((await f.act('buyer', pending, 'cancel', body)).status, 'CANCELLED');
  await refused(f, 'seller', pending, 'accept');
  await refused(f, 'seller', cancelled, 'accept');
  assert.equal((await balance(f)).availableFen, 12000000);
  assert.equal(movement(f, pending, 'RELEASE').length, 1);
  assert.equal(movement(f, pending, 'DEBIT').length, 0);
});

test('03-E 接单与取消并发，只执行先满足条件的动作', async (t) => {
  const f = await fixture(t);
  await f.deposit();
  const pending = await f.order();
  const replies = await Promise.all([
    request(f, 'seller', pending, 'accept'),
    request(f, 'buyer', pending, 'cancel'),
  ]);
  assert.equal(replies.filter((r) => r.status === 409).length, 1);
  const winner = replies.find((r) => r.status < 300);
  assert.ok(['ACCEPTED', 'CANCELLED'].includes(winner.data.status));
  const cancelled = winner.data.status === 'CANCELLED';
  const current = (await f.api('buyer', '/orders/' + pending.id)).data;
  assert.equal(current.status, winner.data.status);
  assert.equal((await balance(f)).reservedFen, cancelled ? 0 : 10000000);
  assert.equal(movement(f, pending, 'RELEASE').length, cancelled ? 1 : 0);
});

test('04-F 拒单必须填写原因，只释放本单，接单后不能拒绝', async (t) => {
  const f = await fixture(t);
  await f.deposit();
  const pending = await f.order();
  const other = await f.order(2000);
  await refused(f, 'seller', pending, 'reject', { reason: ' ' });
  await refused(f, 'buyer', pending, 'reject', { reason: '代答' });
  assert.equal((await balance(f)).reservedFen, 11000000);
  const failure = { reason: '货源不足', requestId: 'reject' };
  const rejected = await f.act('seller', pending, 'reject', failure);
  await f.act('seller', pending, 'reject', failure);
  assert.equal(rejected.status, 'REJECTED');
  assert.equal(rejected.contactPhone, undefined);
  assert.equal((await f.api('buyer', '/orders/' + pending.id)).data.reason, failure.reason);
  assert.equal(movement(f, pending, 'RELEASE').length, 1);
  assert.equal((await balance(f)).reservedFen, 1000000);
  const accepted = await f.act('seller', other, 'accept');
  await refused(f, 'seller', accepted, 'reject', { reason: '已接单后反悔' });
  await refused(f, 'buyer', accepted, 'cancel');
  assert.equal(accepted.heldFen, 1000000);
  assert.equal(movement(f, other, 'RELEASE').length, 0);
});
