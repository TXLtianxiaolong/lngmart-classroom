import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shipping, stamp } from './trade-helper.js';

test('双确认、越权跳步、失败回滚、并发一次扣款', async (t) => {
  const { act, submit, read, db, count, api } = await shipping(t);
  const initial = await submit();
  await act('seller', 'confirm', stamp(initial), 409);
  await act('seller', 'buyer-confirm', stamp(initial), 403);
  const locked = await act('buyer', 'buyer-confirm', stamp(initial));
  assert.equal(locked.status, 'PENDING_SELLER');
  assert.equal(locked.reservedFen, 8000000);
  await act('buyer', 'confirm', stamp(locked), 403);
  await submit({}, 409);
  db.exec("CREATE TRIGGER fail BEFORE INSERT ON ledger BEGIN SELECT RAISE(ABORT,'test');END");
  await act('seller', 'confirm', stamp(locked), 500);
  assert.deepEqual(await read(), locked);
  assert.equal((await api('buyer', 'bootstrap')).account.totalFen, 8000000);
  db.exec('DROP TRIGGER fail');
  const results = await Promise.all(
    [1, 2].map(() => act('seller', 'confirm', stamp(locked), [200, 409])),
  );
  assert.equal(results.filter((r) => r.status === 'COMPLETED').length, 1);
  assert.equal(count('ledger'), 3);
  assert.equal((await api('buyer', 'bootstrap')).account.totalFen, 0);
});
test('少扣释放差额，保留另一单冻结', async (t) => {
  const { act, submit, buy, quote, api } = await shipping(t, 16000000);
  await buy({ ...(await quote()), requestId: 'second' });
  const locked = await act('buyer', 'buyer-confirm', stamp(await submit({ loadedKg: 19900 })));
  const done = await act('seller', 'confirm', stamp(locked));
  assert.equal(done.settlementFen, 7960000);
  assert.equal(done.reservedFen, 0);
  const { account } = await api('buyer', 'bootstrap');
  assert.equal(account.availableFen, 40000);
  assert.equal(account.reservedFen, 8000000);
});
test('分批补款重算、再占用、暂停优先、到账不自动扣款', async (t) => {
  const { act, submit, read, pay, buy, quote, count } = await shipping(t, 8050000);
  const locked = await act('buyer', 'buyer-confirm', stamp(await submit({ loadedKg: 20500 })));
  const error = await act('seller', 'confirm', stamp(locked), 409);
  assert.equal(error.shortfallFen, 150000);
  for (const [amount, gap] of [
    [0, 150000],
    [50000, 100000],
    [100000, 0],
  ]) {
    if (amount) await pay(amount, 'p' + amount);
    for (const role of ['seller', 'buyer']) {
      const o = await read(role);
      assert.equal(o.shortfallFen, gap);
      assert.equal(o.canConfirm, gap === 0);
      assert.equal(o.status, 'PENDING_SELLER');
      assert.equal(o.reservedFen, 8000000);
      if (role === 'seller')
        for (const key of ['account', 'availableFen', 'totalFen', 'requestId'])
          assert.ok(!(key in o));
    }
  }
  const paused = await act('seller', 'pause', stamp(locked));
  assert.equal(paused.canConfirm, false);
  await act('buyer', 'resume', stamp(paused));
  const ready = await act('seller', 'resume', stamp(paused));
  await buy({ ...(await quote()), requestId: 'other', quantityKg: 250 });
  assert.equal((await read()).shortfallFen, 100000);
  await act('seller', 'confirm', stamp(ready), 409);
  await pay(100000, 'final');
  assert.equal((await act('seller', 'confirm', stamp(ready))).settlementFen, 8200000);
  assert.equal(count('ledger'), 7);
});
test('两阶段暂停，各轮独立恢复，旧请求不能推进', async (t) => {
  const { act, submit, read, count } = await shipping(t);
  let current = await submit(),
    prior;
  for (const action of ['buyer-confirm', 'confirm']) {
    const role = action === 'confirm' ? 'seller' : 'buyer';
    const paused = await act('buyer', 'pause', stamp(current));
    if (prior) await act('seller', 'resume', stamp(prior), 409);
    await act(role, action, stamp(current), 409);
    await act('buyer', 'return-evidence', { ...stamp(paused), reason: '核对' }, 409);
    await Promise.all([
      act('buyer', 'resume', stamp(paused)),
      act(role, action, stamp(paused), 409),
    ]);
    assert.equal((await act('buyer', 'resume', stamp(paused))).paused, true);
    const ready = await act('seller', 'resume', stamp(paused));
    assert.equal(ready.status, current.status);
    assert.equal(ready.paused, false);
    assert.equal(count('ledger'), 2);
    await act(role, action, stamp(current), 409);
    prior = paused;
    current = await act(role, action, stamp(await read()));
  }
  assert.equal(current.status, 'COMPLETED');
  await act('buyer', 'pause', stamp(current), 409);
});
