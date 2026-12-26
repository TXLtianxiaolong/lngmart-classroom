import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixture } from './trade-helpers.js';
import { interrupt, read, totals } from './finance-helpers.js';

const original = { buyerId: 'buyer-01', paymentNo: 'PAY-01', amountFen: 12000000 };

test('02-A 并发同单只入账一次，付款单号与企业、金额绑定', async (t) => {
  const f = await fixture(t);
  const [first, second] = await Promise.all([
    f.deposit(120000, 'PAY-01'),
    f.deposit(120000, ' PAY-01 '),
  ]);
  assert.equal(first.id, second.id);
  const list = await read(f, 'ops', '/deposits?paymentNo=PAY-01');
  assert.equal(list.deposits.length, 1);
  assert.equal(list.deposits[0].history.length, 1);
  for (const override of [{ buyerId: 'buyer-b' }, { amountFen: 100 }]) {
    const response = await f.api('ops', '/deposits', { ...original, ...override });
    assert.equal(response.status, 409);
  }
  assert.deepEqual(totals(f), [12000000, 0, 12000000]);
  const buyer = await read(f, 'buyer', '/bootstrap');
  const ops = await read(f, 'ops', '/bootstrap');
  assert.equal(buyer.account.availableFen, 12000000);
  assert.equal(ops.accounts[0].totalFen, 12000000);
});

test('拒绝空单号、非正金额、浮点分、无账户和越权登记', async (t) => {
  const f = await fixture(t);
  for (const override of [
    { paymentNo: '  ' },
    { amountFen: 0 },
    { amountFen: -1 },
    { amountFen: 0.01 },
    { amountFen: Number.MAX_SAFE_INTEGER + 1 },
  ]) {
    assert.equal((await f.api('ops', '/deposits', { ...original, ...override })).status, 400);
  }
  f.db.exec("INSERT INTO buyers(id,name,status) VALUES ('no-account','无账户企业','APPROVED')");
  assert.equal(
    (await f.api('ops', '/deposits', { ...original, buyerId: 'no-account' })).status,
    404,
  );
  for (const role of ['seller', 'buyer']) {
    assert.equal((await f.api(role, '/deposits', original)).status, 403);
    assert.equal((await f.api(role, '/deposits')).status, 403);
  }
  assert.deepEqual(totals(f), [0, 0, 0]);
  assert.deepEqual((await read(f, 'ops', '/deposits')).deposits, []);
});

test('02-B、02-C 登记、冲正与重登各自原子，分步失败只补未成功的一步', async (t) => {
  const f = await fixture(t);
  const payment = { ...original, amountFen: 21000000, requestId: 'initial' };
  await interrupt(t, f, 'DEPOSIT', () => f.api('ops', '/deposits', payment));
  assert.deepEqual(totals(f), [0, 0, 0]);
  const deposited = await f.post('ops', '/deposits', payment);
  const root = '/deposits/' + deposited.id;
  const reverse = { reason: '误记到账金额', requestId: 'reverse' };
  const repost = { amountFen: 12000000, requestId: 'repost' };
  assert.equal((await f.api('ops', root + '/reverse', { reason: ' ' })).status, 400);
  await interrupt(t, f, 'REVERSE', () => f.api('ops', root + '/reverse', reverse));
  assert.deepEqual(totals(f), [21000000, 0, 21000000]);
  for (let i = 0; i < 2; i++) await f.post('ops', root + '/reverse', reverse);
  assert.deepEqual(totals(f), [0, 0, 0]);
  await interrupt(t, f, 'REPOST', () => f.api('ops', root + '/repost', repost));
  const [pending] = (await read(f, 'ops', '/deposits')).deposits;
  assert.equal(pending.status, 'REVERSED');
  assert.equal(pending.netFen, 0);
  assert.equal(pending.history.length, 2);
  for (let i = 0; i < 2; i++) await f.post('ops', root + '/repost', repost);
  const [done] = (await read(f, 'ops', '/deposits')).deposits;
  assert.equal(done.status, 'REPOSTED');
  assert.equal(done.netFen, 12000000);
  assert.deepEqual(
    done.history.map((x) => x.amountFen),
    [21000000, -21000000, 12000000],
  );
  assert.equal(done.history[1].reason, reverse.reason);
  assert.ok(done.history.every((x) => x.createdBy === 'user-ops' && x.createdAt));
  assert.equal((await f.api('ops', '/deposits', original)).status, 409);
  assert.equal((await f.api('ops', root + '/repost', { amountFen: 100 })).status, 409);
  assert.deepEqual(totals(f), [12000000, 0, 12000000]);
});

test('02-C 不能用混合到账掩盖原冻结或跳过核实', async (t) => {
  const f = await fixture(t);
  const posted = await f.deposit(210000);
  await f.order();
  await f.deposit(100000);
  const result = await f.api('ops', '/deposits/' + posted.id + '/reverse', { reason: '金额有误' });
  assert.equal(result.status, 409);
  assert.equal(result.data.error.code, 'REVIEW_REQUIRED');
  assert.deepEqual(totals(f), [31000000, 10000000, 21000000]);
});
