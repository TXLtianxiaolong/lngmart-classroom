import test from 'node:test';
import assert from 'node:assert/strict';
import { api } from '../web/trade/client.js';

test('交易页离开后丢弃迟到结果，显式重查才展示新站', async (t) => {
  const controller = new AbortController();
  t.mock.method(globalThis, 'fetch', async (path) => {
    if (path === '/api/quotes?deliveryAddressId=previous') controller.abort();
    return Response.json({ station: 'new' });
  });
  await assert.rejects(api({ signal: controller.signal }, '/quotes?deliveryAddressId=previous'), {
    name: 'AbortError',
  });
  assert.deepEqual(await api({}, '/quotes?deliveryAddressId=new'), { station: 'new' });
});
test('断网写入先核对，不自动重发，读取失败可重试', async (t) => {
  const mocked = t.mock.method(globalThis, 'fetch', async () => {
    throw new TypeError('offline');
  });
  await assert.rejects(api({}, '/orders', { orderedKg: 20000 }), { code: 'UNKNOWN_RESULT' });
  assert.equal(mocked.mock.callCount(), 1);
  const [path, init] = mocked.mock.calls[0].arguments;
  assert.equal(path, '/api/orders');
  assert.ok(JSON.parse(init.body).requestId);
  assert.equal(init.mode, 'same-origin');
  await assert.rejects(api({}, '/orders'), /重试/);
  mocked.mock.mockImplementation(async () => Response.json({ orders: [] }));
  assert.deepEqual(await api({}, '/orders'), { orders: [] });
});
