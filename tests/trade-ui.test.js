import { test } from 'node:test';
import assert from 'node:assert/strict';
import { total, units, tons, yuan } from '../web/features/trade.js';

test('采购和交货共用千克、整数分及整单四舍五入', () => {
  assert.equal(units(' 20.000 '), 20000);
  assert.equal(tons(units('19.9')), '19.900 吨');
  assert.equal(units('80000', 2), 8000000);
  assert.equal(yuan(total(units('1.010'), units('4000.50', 2))), '4,040.51 元');
  assert.throws(() => total(1, 499));
  assert.equal(total(1, 500), 1);
  assert.equal(tons(Number.MAX_SAFE_INTEGER), '9007199254740.991 吨');
});
test('前端拒绝负数、科学计数、非数字、小数超精度和不安全的金额', () => {
  for (const value of ['', '0', '-1', '2.0010', '1e3', '2.', '1.2.3', '9007199254741'])
    assert.throws(() => units(value));
  assert.throws(() => units('80.001', 2));
  assert.throws(() => total(Number.MAX_SAFE_INTEGER, 400000));
});
