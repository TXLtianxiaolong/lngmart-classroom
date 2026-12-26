import assert from 'node:assert/strict';
import test from 'node:test';
import { amountFen, yuanToFen, tonsToKg, instant } from '../server/trade-values.js';

test('A28-A30 精确小数、按单一次舍入、安全范围', () => {
  assert.equal(amountFen(yuanToFen('1.01'), tonsToKg('1.500')), 152);
  assert.equal(amountFen(101, tonsToKg('1.499')), 151);
  assert.equal(tonsToKg('0.001'), 1);
  assert.equal(yuanToFen('0'), 0);
  for (const value of ['1.001', '1e2', '-1', 'NaN', '', ' 1', '900719925474099.99'])
    assert.throws(() => yuanToFen(value));
  for (const value of ['0', '1.0001', '-2', 'Infinity', '900719925474099.1'])
    assert.throws(() => tonsToKg(value));
  assert.throws(() => amountFen(Number.MAX_SAFE_INTEGER, 1001));
  assert.equal(amountFen(0, 1000), 0);
  assert.equal(amountFen(1, 1), 0);
});
test('时间严格校验时区和日历，未施加未来到站限制', () => {
  assert.equal(instant('2026-12-27T00:00+08:00'), '2026-12-26T16:00:00.000Z');
  assert.equal(instant('2026-12-26T23:59:59.999+08:00'), '2026-12-26T15:59:59.999Z');
  assert.equal(instant('2026-12-18T00:01:00+08:00'), '2026-12-17T16:01:00.000Z');
  assert.equal(instant('2024-02-29T23:59Z'), '2024-02-29T23:59:00.000Z');
  for (const value of [
    '2026-02-29T00:00Z',
    '2026-12-18T24:00Z',
    '2026-12-18',
    '2026-12-18T00:00',
    '2026-12-18T00:00+25:00',
  ])
    assert.throws(() => instant(value));
});
