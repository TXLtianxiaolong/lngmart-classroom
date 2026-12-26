import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixture } from './trade-helpers.js';
import {
  begin,
  dispatch,
  evidence,
  fulfill,
  load,
  refused,
  imageUrl,
} from './fulfillment-helpers.js';

test('04-I、05-M 装货后禁止取消，拒收多装进入异常，双方核实后仍需单独授权', async (t) => {
  const f = await fixture(t);
  await f.deposit();
  const loading = await begin(f, await f.order());
  for (const [role, action] of [
    ['buyer', 'cancel'],
    ['seller', 'reject'],
    ['seller', 'request-cancellation'],
  ]) {
    await refused(f, role, loading, action, { reason: '站内故障' });
  }
  const problem = await f.act('seller', loading, 'report-issue', {
    reason: '站内故障',
    deliveredKg: 0,
  });
  assert.equal(problem.progress, 'LOADING');
  const one = await f.act('buyer', problem, 'agree-resume');
  await refused(f, 'buyer', one, 'agree-resume');
  const resumed = await f.act('seller', one, 'agree-resume');
  const extra = await load(f, resumed, 21000);
  const refusedExtra = await f.act('buyer', extra, 'report-issue', { reason: '不能接受多装' });
  assert.equal(refusedExtra.status, 'ISSUE');
  for (const action of ['dispatch', 'confirm', 'approve-extra']) {
    await refused(f, action === 'approve-extra' ? 'buyer' : 'seller', refusedExtra, action);
  }
  const waiting = await f.act(
    'buyer',
    await f.act('seller', refusedExtra, 'agree-resume'),
    'agree-resume',
  );
  assert.equal(waiting.progress, 'EXTRA');
  assert.equal(waiting.heldFen, 10000000);
  await refused(f, 'seller', waiting, 'dispatch');
  const correction = await load(f, waiting, 20000);
  assert.equal(correction.progress, 'READY');
  assert.equal(correction.issues.length, 2);
});

test('04-G 在途协调只开放授权材料，恢复不重复发车', async (t) => {
  const f = await fixture(t);
  await f.deposit();
  const sent = await dispatch(f, await f.order());
  const id = await evidence(f, sent, 'issue');
  const issue = await f.act('seller', sent, 'report-issue', { reason: '车辆故障', evidenceId: id });
  const url = '/orders/' + sent.id + '/evidence/';
  assert.equal((await f.api('ops', url + id)).status, 404);
  const help = await f.act('buyer', issue, 'request-help', { reason: '希望核实到站时间' });
  assert.equal((await f.api('ops', url + id)).data.dataUrl, imageUrl);
  assert.equal((await f.api('ops', url + sent.load.evidenceId)).status, 404);
  const ops = (await f.api('ops', '/coordination')).data.items;
  assert.deepEqual(ops[0].evidenceIds, [id]);
  await f.post('ops', '/coordination/' + sent.id + '/notes', { message: '双方核实后继续运输' });
  await refused(f, 'ops', help, 'agree-resume');
  await refused(f, 'seller', help, 'fulfill');
  const one = await f.act('buyer', help, 'agree-resume');
  assert.equal(one.status, 'ISSUE');
  const resumed = await f.act('seller', one, 'agree-resume');
  assert.equal(resumed.status, 'FULFILLING');
  assert.equal(resumed.progress, 'DISPATCHED');
  assert.equal(resumed.dispatchedAt, sent.dispatchedAt);
  await refused(f, 'seller', resumed, 'dispatch');
  const delivered = await fulfill(f, resumed);
  assert.equal(delivered.heldFen, 10000000);
  assert.ok(delivered.issues[0].resolvedAt);
});

test('发车后装货依据变化需双方核实新版，不允许事后补写多装授权', async (t) => {
  const f = await fixture(t);
  await f.deposit();
  const sent = await dispatch(f, await f.order());
  f.advance(1000);
  const changed = await load(f, sent, 21000);
  assert.equal(changed.status, 'ISSUE');
  assert.equal(changed.dispatchedAt, sent.dispatchedAt);
  await refused(f, 'buyer', changed, 'approve-extra');
  await refused(f, 'seller', changed, 'dispatch');
  const agreed = await f.act('seller', changed, 'agree-resume');
  const resumed = await f.act('buyer', agreed, 'agree-resume');
  assert.equal(resumed.heldFen, 10500000);
  assert.equal(resumed.load.approvedAt, undefined);
  assert.ok(resumed.load.reconfirmedAt > sent.dispatchedAt);
  assert.equal(resumed.progress, 'DISPATCHED');
  assert.equal(resumed.dispatchLoadVersion, 1);
  const delivered = await fulfill(f, resumed, 21000);
  const confirmed = await f.act('buyer', delivered, 'buyer-confirm');
  const done = await f.act('seller', confirmed, 'confirm');
  assert.equal(done.settlement.amountFen, 10500000);
});

test('重量争议期间可先更正磅单，撤销旧版恢复意见，不强制补冻错误金额', async (t) => {
  const f = await fixture(t);
  await f.deposit(100000);
  const original = await dispatch(f, await f.order());
  const wrong = await load(f, original, 21000);
  const prior = await f.act('seller', wrong, 'agree-resume');
  await refused(f, 'buyer', prior, 'agree-resume');
  const correction = await load(f, prior, 20000);
  assert.equal(correction.status, 'ISSUE');
  assert.deepEqual(correction.resumeApprovals, []);
  const one = await f.act('buyer', correction, 'agree-resume');
  assert.equal(one.status, 'ISSUE');
  const resumed = await f.act('seller', one, 'agree-resume');
  assert.equal(resumed.progress, 'DISPATCHED');
  assert.equal(resumed.load.version, 3);
  assert.equal(resumed.dispatchedAt, original.dispatchedAt);
  assert.equal(resumed.heldFen, 10000000);
});
