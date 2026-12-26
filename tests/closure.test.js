import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, shipping, stamp } from './trade-helper.js';

test('v7 完成订单升级后重启保持订单、结算与流水', async (t) => {
  const { db, start, stop, api, path, order, act, submit } = await shipping(t);
  const buyer = await act('buyer', 'buyer-confirm', stamp(await submit()));
  const done = await act('seller', 'confirm', stamp(buyer));
  const query = 'ledger?orderNo=' + order.orderNo;
  const ledger = await api('ops', query);
  await stop();
  db.exec(
    'ALTER TABLE orders DROP COLUMN closed_at;ALTER TABLE orders DROP COLUMN closed_by;ALTER TABLE orders DROP COLUMN close_reason;PRAGMA user_version=7',
  );
  for (let i = 0; i < 2; i++) {
    const read = await start();
    assert.deepEqual((await read('seller', path)).order, done);
    assert.deepEqual(await read('ops', query), ledger);
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 8);
    await stop();
  }
});
const body = { reason: '计划调整' };
test('两单分别取消和拒单，保留操作人、原因、时间，各释放一次，原请求重试不重建', async (t) => {
  const { api, pay, buy, quote, count } = await fixture(t);
  await pay(16000000);
  const first = await quote(),
    second = { ...first, requestId: 'new' };
  const a = await buy(first),
    b = await buy(second);
  for (const [o, data, actor, action, status, reserved] of [
    [a, first, 'buyer', 'cancel', 'CANCELLED', 8000000],
    [b, second, 'seller', 'reject', 'REJECTED', 0],
  ]) {
    const path = 'orders/' + o.id,
      url = path + '/' + action;
    const { order } = await api(actor, url, body);
    assert.equal(order.status, status);
    assert.equal(order.closedBy, 'user-' + actor);
    assert.equal(order.closeReason, body.reason);
    assert.ok(order.closedAt >= order.createdAt);
    assert.equal(order.reservedFen, 0);
    for (const role of ['buyer', 'seller'])
      assert.equal((await api(role, path)).order.status, status);
    assert.equal((await buy(data)).status, status);
    assert.equal((await api(actor, url, body, 409)).error.currentStatus, status);
    await api('seller', path + '/accept', {}, 409);
    const { account } = await api('buyer', 'bootstrap');
    assert.equal(account.totalFen, 16000000);
    assert.equal(account.reservedFen, reserved);
    assert.equal(account.availableFen, 16000000 - reserved);
    const { entries } = await api('ops', 'ledger?orderNo=' + o.id);
    assert.deepEqual(
      entries.map((e) => [e.type, e.amountFen]),
      [
        ['RELEASE', 8000000],
        ['FREEZE', 8000000],
      ],
    );
  }
  assert.equal(count('orders'), 2);
});
test('归属与角色、空原因、只读、解冻流水失败全回滚，接单胜出不解冻', async (t) => {
  const { api, pay, buy, start, db, count } = await fixture(t);
  await pay();
  const order = await buy(),
    path = 'orders/' + order.id;
  db.exec(
    "INSERT INTO sellers VALUES('s','乙');INSERT INTO identities VALUES('other','seller','s','other','classroom-other')",
  );
  await api('other', path + '/reject', body, 404);
  await api('seller', path + '/cancel', body, 403);
  await api('buyer', path + '/reject', body, 403);
  await api('ops', path + '/reject', body, 403);
  await api('buyer', path + '/cancel', { reason: '  ' }, 400);
  await (
    await start(true)
  )('buyer', path + '/cancel', body, 403);
  db.exec("CREATE TRIGGER fail BEFORE INSERT ON ledger BEGIN SELECT RAISE(ABORT,'test');END");
  await api('buyer', path + '/cancel', body, 500);
  assert.deepEqual((await api('buyer', path)).order, order);
  assert.equal((await api('buyer', 'bootstrap')).account.reservedFen, 8000000);
  db.exec('DROP TRIGGER fail');
  await api('seller', path + '/accept', {});
  await api('buyer', path + '/cancel', body, 409);
  await api('seller', path + '/reject', body, 409);
  assert.equal(count('ledger'), 2);
  assert.equal((await api('buyer', path)).order.reservedFen, 8000000);
});
test('多连接同时接单、取消、拒单只允许首个更新', async (t) => {
  const { start, pay, buy, api } = await fixture(t);
  await pay();
  const o = await buy(),
    path = 'orders/' + o.id + '/';
  const b = await start(),
    c = await start();
  const results = await Promise.all([
    api('buyer', path + 'cancel', body, [200, 409]),
    b('seller', path + 'reject', body, [200, 409]),
    c('seller', path + 'accept', {}, [200, 409]),
  ]);
  const winners = results.filter((r) => r.order);
  assert.equal(winners.length, 1);
  const accepted = winners[0].order.status === 'ACCEPTED';
  const { entries } = await api('ops', 'ledger?orderNo=' + o.id);
  assert.equal(entries.filter((e) => e.type === 'RELEASE').length, accepted ? 0 : 1);
  assert.equal(entries.filter((e) => e.type === 'DEBIT').length, 0);
  assert.equal((await api('buyer', 'bootstrap')).account.reservedFen, accepted ? 8000000 : 0);
});
