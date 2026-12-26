import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixture } from './trade-helpers.js';
import { balance, movement, refused, request } from './fulfillment-helpers.js';

async function accepted(t) {
  const f = await fixture(t);
  await f.deposit();
  return [f, await f.act('seller', await f.order(), 'accept')];
}

for (const applicant of ['buyer', 'seller']) {
  test('04-D、04-M ' + applicant + ' 申请取消，暂停装货，只能由对方答复一次', async (t) => {
    const [f, order] = await accepted(t);
    const respondent = applicant === 'buyer' ? 'seller' : 'buyer';
    if (applicant === 'seller')
      await refused(f, 'seller', order, 'request-cancellation', { reason: '  ' });
    const reason = applicant === 'seller' ? '库存不足' : '收货地停用';
    const waiting = await f.act(applicant, order, 'request-cancellation', { reason });
    assert.equal(waiting.status, 'CANCELLING');
    assert.equal(waiting.nextRole, respondent);
    assert.equal(
      (await f.api(respondent, '/orders/' + waiting.id)).data.cancellation.reason,
      reason,
    );
    const reply = { agree: true, cancellationId: waiting.cancellation.id, requestId: 'approved' };
    for (const role of [applicant, 'ops'])
      await refused(f, role, waiting, 'answer-cancellation', reply);
    await refused(f, 'seller', waiting, 'start');
    await refused(f, respondent, waiting, 'answer-cancellation', { ...reply, agree: '是' });
    assert.equal((await balance(f)).reservedFen, 10000000);
    const done = await f.act(respondent, waiting, 'answer-cancellation', reply);
    await f.act(respondent, waiting, 'answer-cancellation', reply);
    assert.equal(done.status, 'CANCELLED');
    assert.equal(done.cancellations[0].agree, true);
    assert.equal((await balance(f)).availableFen, 12000000);
    assert.equal(movement(f, order, 'RELEASE').length, 1);
    assert.equal(movement(f, order, 'DEBIT').length, 0);
  });
}

test('04-E、04-O 拒绝取消后旧答复不能跨轮重放，开始装货后不能再申请', async (t) => {
  const [f, order] = await accepted(t);
  const waiting = await f.act('buyer', order, 'request-cancellation');
  const original = { agree: false, cancellationId: waiting.cancellation.id };
  const declined = await f.act('seller', waiting, 'answer-cancellation', original);
  assert.equal(declined.status, 'ACCEPTED');
  assert.equal(declined.heldFen, 10000000);
  const current = await f.act('buyer', declined, 'request-cancellation');
  await refused(f, 'seller', current, 'answer-cancellation', { ...original, agree: true });
  await refused(f, 'seller', waiting, 'answer-cancellation', original);
  const again = await f.act('seller', current, 'answer-cancellation', {
    agree: false,
    cancellationId: current.cancellation.id,
  });
  const started = await f.act('seller', again, 'start');
  for (const role of ['seller', 'buyer'])
    await refused(f, role, started, 'request-cancellation', { reason: '超时' });
  assert.equal(movement(f, order, 'RELEASE').length, 0);
});

for (const action of ['start', 'request-cancellation']) {
  test('04-O 买家申请与卖家 ' + action + ' 并发，只有一个生效', async (t) => {
    const [f, order] = await accepted(t);
    const responses = await Promise.all([
      request(f, 'seller', order, action, { reason: '供货不足' }),
      request(f, 'buyer', order, 'request-cancellation'),
    ]);
    assert.equal(responses.filter((r) => r.status === 409).length, 1);
    const { data } = await f.api('buyer', '/orders/' + order.id);
    assert.equal(data.version, order.version + 1);
    assert.equal(data.status, responses.find((r) => r.status < 300).data.status);
    assert.equal(data.heldFen, 10000000);
    assert.equal(movement(f, order, 'RELEASE').length, 0);
  });
}

test('04-N 买家不同意取消仍可协调，运营只能记录意见', async (t) => {
  const [f, order] = await accepted(t);
  const waiting = await f.act('seller', order, 'request-cancellation', { reason: '货源不足' });
  const kept = await f.act('buyer', waiting, 'answer-cancellation', {
    agree: false,
    cancellationId: waiting.cancellation.id,
  });
  const url = '/coordination/' + order.id + '/notes';
  assert.equal((await f.api('ops', url, { message: '未获授权' })).status, 404);
  const help = await f.act('seller', kept, 'request-help', { reason: '请协调后续安排' });
  await refused(f, 'ops', help, 'cancel');
  assert.equal((await f.api('ops', url, { message: '无权代办', status: 'CANCELLED' })).status, 400);
  assert.equal((await f.api('seller', url, { message: '业务身份不可代办' })).status, 403);
  await f.post('ops', url, { message: '双方请核对交付时间' });
  const displayed = (await f.api('buyer', '/orders/' + order.id)).data;
  assert.equal(displayed.notes[0].message, '双方请核对交付时间');
  assert.equal(displayed.status, 'ACCEPTED');
  assert.equal(displayed.heldFen, 10000000);
  assert.equal(movement(f, order, 'RELEASE').length, 0);
});
