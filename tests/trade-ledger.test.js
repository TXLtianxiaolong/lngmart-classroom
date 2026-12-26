import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixture } from './trade-helpers.js';
import { read, summary, totals } from './finance-helpers.js';
import { deliver } from './fulfillment-helpers.js';

test('06-A 初始到账与冻结、解冻、扣款按付款单和订单号回查，运营和买家余额一致', async (t) => {
  const f = await fixture(t);
  const deposit = await f.deposit(120000, 'PAY-DEMO-001');
  const order = await f.order();
  const payment = await read(f, 'ops', '/ledger?paymentNo=' + deposit.paymentNo);
  assert.equal(payment.entries.length, 1);
  assert.equal(payment.entries[0].type, 'DEPOSIT');
  assert.equal(payment.entries[0].totalDeltaFen, 12000000);
  assert.equal(payment.entries[0].reservedDeltaFen, 0);
  const path = '/ledger?orderId=' + order.id;
  const [freeze] = (await read(f, 'ops', path)).entries;
  assert.equal(freeze.type, 'FREEZE');
  assert.equal(freeze.reservedDeltaFen, 10000000);
  assert.equal(freeze.totalDeltaFen, 0);
  assert.equal(freeze.buyerName, '课堂买家 A');
  const delivered = await deliver(f, order);
  const confirmed = await f.act('buyer', delivered, 'buyer-confirm');
  await f.act('seller', confirmed, 'confirm');
  const result = await read(f, 'ops', path + '&buyerId=buyer-01');
  assert.deepEqual(
    result.entries.map((item) => [item.type, item.amountFen]),
    [
      ['DEBIT', -10000000],
      ['RELEASE', -10000000],
      ['FREEZE', 10000000],
    ],
  );
  const buyer = await read(f, 'buyer', '/bootstrap');
  const ops = await read(f, 'ops', '/bootstrap');
  assert.equal(buyer.account.availableFen, 2000000);
  assert.equal(ops.accounts[0].availableFen, 2000000);
  assert.equal((await summary(f, order)).result, 'MATCH');
  assert.deepEqual((await read(f, 'ops', path + '&buyerId=missing')).entries, []);
  assert.deepEqual((await read(f, 'ops', '/ledger?paymentNo=not-found')).entries, []);
});

test('流水和摘要只能由授权运营读取，不允许据此修改订单或查看交货凭证', async (t) => {
  const f = await fixture(t);
  await f.deposit();
  const order = await deliver(f, await f.order());
  const before = totals(f);
  const summaryPath = '/settlements/' + order.id + '/summary';
  f.db.exec(`
    INSERT INTO ops_organizations(id,name) VALUES('ops-other','其他运营');
    INSERT INTO identities(id,role,subject_id,display_name,token)
      VALUES('other','ops','ops-other','其他运营身份','other-operator');`);
  for (const path of ['/ledger?orderId=' + order.id, summaryPath, '/deposits', '/fund-reviews']) {
    for (const role of ['seller', 'buyer', 'other-operator']) {
      const response = await f.api(role, path);
      assert.equal(response.status, 403);
      assert.equal(response.data.entries, undefined);
    }
    assert.equal((await f.api(null, path)).status, 401);
  }
  for (const path of [summaryPath, '/ledger']) {
    assert.equal((await f.api('ops', path, { amountFen: 1 })).status, 405);
  }
  const data = await summary(f, order);
  for (const value of [
    '13800000000',
    'contactPhone',
    'contactName',
    'evidenceId',
    order.load.evidenceId,
    order.delivery.evidenceId,
  ]) {
    assert.equal(JSON.stringify(data).includes(value), false, value);
  }
  assert.deepEqual(totals(f), before);
});
