import assert from 'node:assert/strict';
import test from 'node:test';
import { clearPurchase, readPurchase, savePurchase } from '../web/buyer/order-recovery.js';

const purchase = {
  action: 'order',
  requestId: 'r1',
  addressId: 'address-01',
  quoteId: 'q1',
  weightKg: 20000,
  deliveredFenPerTon: 400000,
  settlementBasis: 'UNLOADED_WEIGHT',
  arrivalAt: '2090-01-01T12:00:00Z',
};
function tab() {
  const store = new Map();
  return {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, value),
    removeItem: (key) => store.delete(key),
  };
}

test('未决请求按企业和会话隔离，保留原始价格、计量口径和请求编号', () => {
  const storage = tab();
  savePurchase('buyer-01', purchase, storage);
  assert.deepEqual(readPurchase('buyer-01', storage), purchase);
  assert.equal(readPurchase('buyer-02', storage), null);
  assert.equal(readPurchase('buyer-01', tab()), null);
});

test('旧请求的迟到响应不能删除另购请求，浏览器附加字段不进入重试', () => {
  const storage = tab();
  savePurchase('buyer-01', { ...purchase, requestId: 'r2', buyerId: 'buyer-02' }, storage);
  clearPurchase('buyer-01', 'r1', storage);
  assert.deepEqual(readPurchase('buyer-01', storage), { ...purchase, requestId: 'r2' });
  clearPurchase('buyer-01', 'r2', storage);
  assert.equal(readPurchase('buyer-01', storage), null);
});

test('会话损坏时拒绝将未知操作当采购请求重放', () => {
  const storage = tab();
  for (const data of [
    { action: 'confirm' },
    { weightKg: 0 },
    { requestId: null },
    { settlementBasis: 'unknown' },
  ]) {
    savePurchase('buyer-01', { ...purchase, ...data }, storage);
    assert.throws(() => readPurchase('buyer-01', storage), /采购记录/);
  }
});
