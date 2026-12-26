import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './trade-helpers.js';
test('04-C 站点只随本单披露，联系方式按时段撤回，旧请求不能再次读到电话', async (t) => {
  const f = await fixture(t);
  await f.deposit();
  const pending = await f.order();
  const path = '/orders/' + pending.id;
  const check = async (allowed) => {
    const detail = await f.api('seller', path);
    const list = await f.api('seller', '/orders');
    for (const order of [detail.data, list.data.orders[0]]) {
      assert.deepEqual(order.station, pending.station);
      assert.ok(order.station.location);
      assert.equal('contactName' in order, allowed);
      assert.equal(JSON.stringify(order).includes('13800000000'), allowed);
      for (const field of ['buyerId', 'deliveryAddressId', 'account', 'restricted'])
        assert.equal(field in order, false);
    }
  };
  await check(false);
  const accepted = await f.act('seller', pending, 'accept', { requestId: 'a' });
  await check(true);
  const request = await f.act('buyer', accepted, 'request-cancellation');
  await check(true);
  await f.act('seller', request, 'answer-cancellation', {
    agree: true,
    cancellationId: request.cancellation.id,
  });
  await check(false);
  const replay = await f.act('seller', pending, 'accept', { requestId: 'a' });
  assert.equal(replay.status, 'CANCELLED');
  assert.equal(replay.contactPhone, undefined);
  const seller = (await f.api('seller', '/bootstrap')).data;
  assert.ok(!JSON.stringify(seller.routeDirectory).includes(pending.station.name));
});
test('拒单及超时不开放联系信息', async (t) => {
  const f = await fixture(t);
  await f.deposit();
  const r = await f.act('seller', await f.order(), 'reject', { reason: '缺货' });
  assert.ok(!r.contactPhone);
  const o = await f.order();
  f.advance(1800000);
  f.server.scanDeadlines();
  const expired = (await f.api('seller', '/orders/' + o.id)).data;
  assert.equal(expired.status, 'EXPIRED');
  assert.ok(!expired.contactName);
});
