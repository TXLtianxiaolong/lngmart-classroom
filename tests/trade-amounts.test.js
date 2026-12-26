import assert from 'node:assert/strict';
import test from 'node:test';
import { amount, positive } from '../server/trade/core.js';
import { parseYuan, parseTons, amount as preview, tons, yuan } from '../web/trade/client.js';

test('显示与提交统一十进制，试算和结清只在总额四舍五入', () => {
  assert.equal(parseYuan('0.29'), 29);
  assert.equal(parseTons('19.999'), 19999);
  assert.equal(tons(19999), '19.999 吨');
  assert.equal(yuan(null), '—');
  for (const calc of [amount, preview]) {
    assert.equal(calc(500000, 19999), 9999500);
    assert.equal(calc(1, 500), 1);
    assert.equal(calc(1, 499), 0);
    assert.equal(calc(Number.MAX_SAFE_INTEGER, 1000), Number.MAX_SAFE_INTEGER);
    assert.throws(() => calc(Number.MAX_SAFE_INTEGER, 1001));
    assert.throws(() => calc(-1, 2));
    assert.throws(() => calc(100, 2.3));
  }
});
test('拒绝非法小数及空值，单价和采购量必须大于零', () => {
  for (const value of ['', '-1', '20.0000', '1.3.0', '1e3', '9999999999999999', null])
    assert.throws(() => parseTons(value));
  assert.throws(() => parseYuan('1.001'));
  assert.throws(() => positive(0, '单价'));
});
