import assert from 'node:assert/strict';
import { test } from 'node:test';
import { quoteLive, restoreChoice, syncChoices, watchExpiry } from '../web/buyer/quote-expiry.js';

const quote = (ms) => ({ expiresAt: new Date(ms).toISOString() });

test('H5 重载时原报价已消失，不能默选其他货源', () => {
  const q = { id: 'only-survivor' };
  assert.equal(restoreChoice([q], 'gone'), null);
  assert.equal(restoreChoice([q], q.id), q);
  assert.equal(restoreChoice([q]), q);
  assert.equal(restoreChoice([]), null);
});

test('H5 在到期瞬间取消原选择，不替买家选择另一张报价', () => {
  const a = quote(1000);
  const b = quote(2000);
  const choices = [
    { quote: a, radio: { checked: true, disabled: false } },
    { quote: b, radio: { checked: false, disabled: false } },
  ];
  assert.equal(quoteLive(a, 999), true);
  assert.equal(quoteLive(a, 1000), false);
  assert.equal(quoteLive(null, 999), false);
  assert.equal(quoteLive({ expiresAt: 'invalid' }, 999), false);
  assert.deepEqual(syncChoices(choices, a, 1000), { selected: null, available: 1 });
  assert.deepEqual(choices[0].radio, { checked: false, disabled: true });
  assert.deepEqual(choices[1].radio, { checked: false, disabled: false });
  choices[1].radio.checked = true;
  assert.equal(syncChoices(choices, b, 1001, true).selected, b);
  assert.equal(choices[1].radio.disabled, true);
  assert.equal(syncChoices(choices, b, 1001).selected, b);
  assert.equal(choices[1].radio.disabled, false);
  assert.deepEqual(syncChoices(choices, b, 2000), { selected: null, available: 0 });
});

test('H5 跨越到期点时更新一次；切站后可清理旧计时器', () => {
  let at = 100;
  let pending;
  const calls = [];
  const clock = {
    now: () => at,
    schedule: (fn, delay) => (pending = { fn, delay }),
    cancel: (handle) => {
      if (pending === handle) pending = null;
    },
  };
  const dispose = watchExpiry(
    [quote(100), quote(101), quote(101), quote(500)],
    (time) => {
      calls.push(time);
    },
    clock,
  );
  assert.deepEqual(calls, [100]);
  assert.equal(pending.delay, 1);
  at = 101;
  pending.fn();
  assert.deepEqual(calls, [100, 101]);
  assert.equal(pending.delay, 399);
  dispose();
  assert.equal(pending, null);
});
