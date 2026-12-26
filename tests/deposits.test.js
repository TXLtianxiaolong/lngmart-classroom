import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './trade-helper.js';
import { account } from '../server/funds.js';
const input = { buyerId: 'buyer-01', paymentNo: 'PAY001', amountFen: 8000000 };
test('运营付款单全局唯一，冲突及无权写入不改变两户资金', async (t) => {
  const { api, pay, start, db, count } = await fixture(t);
  db.exec(
    "INSERT INTO buyers VALUES('b','乙','APPROVED');INSERT INTO accounts VALUES('a','b','ACTIVE',0,0)",
  );
  const first = await pay();
  assert.deepEqual(await pay(), first);
  for (const change of [{ buyerId: 'b' }, { amountFen: 8100000 }])
    await api('ops', 'deposits', { ...input, ...change }, 409);
  for (const change of [
    { paymentNo: ' ' },
    { buyerId: '' },
    { amountFen: 0 },
    { amountFen: -1 },
    { amountFen: 1.1 },
    { amountFen: 1e20 },
    { paymentNo: 'x', amountFen: Number.MAX_SAFE_INTEGER },
  ])
    await api('ops', 'deposits', { ...input, ...change }, 400);
  for (const role of ['buyer', 'seller']) await api(role, 'deposits', input, 403);
  await (
    await start(true)
  )('ops', 'deposits', input, 403);
  assert.equal(count('ledger'), 1);
  assert.equal(count('deposits'), 1);
  assert.equal(account(db, 'b').totalFen, 0);
  assert.deepEqual(first.account, { totalFen: 8000000, reservedFen: 0, availableFen: 8000000 });
});
test('到账流水失败整笔回滚', async (t) => {
  const { api, db, count } = await fixture(t);
  db.exec("CREATE TRIGGER fail BEFORE INSERT ON ledger BEGIN SELECT RAISE(ABORT,'test'); END");
  await api('ops', 'deposits', input, 500);
  assert.equal(count('deposits'), 0);
  assert.equal(count('ledger'), 0);
  assert.equal(account(db, input.buyerId).totalFen, 0);
});
test('新库重启与有报价的 v4 库两次启动', async (t) => {
  const { db, quote, start, stop } = await fixture(t);
  const { quoteId } = await quote();
  await stop();
  await start();
  await stop();
  db.exec(
    'DROP TABLE pauses;DROP TABLE settlements;DROP TABLE evidence;DROP TABLE orders;DROP TABLE ledger;DROP TABLE deposits;PRAGMA user_version=4;UPDATE accounts SET total_fen=888',
  );
  for (let i = 0; i < 2; i++) {
    const api = await start();
    assert.equal((await api('seller', 'quotes')).quotes[0].id, quoteId);
    assert.equal((await api('buyer', 'bootstrap')).account.totalFen, 888);
    assert.equal((await api('ops', 'bootstrap')).accounts[0].buyerId, 'buyer-01');
    await stop();
  }
});
