import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import {
  affordableKg,
  decimalUnits,
  expectedFen,
  tonsText,
  timeFromBeijing,
  timeText,
  beijingInput,
  orderStates,
} from '../web/features/trade-values.js';
import { tradeRequest } from '../web/features/trade-client.js';
import { orderRequest, validPending } from '../web/features/trade-buyer.js';

test('前端吨位单价采用十进制整数，预计货款整单四舍五入到分', () => {
  assert.equal(decimalUnits('3800.01', 2), 380001);
  assert.equal(decimalUnits('20.001', 3), 20001);
  assert.equal(decimalUnits('0.001', 3, { positive: true }), 1);
  assert.equal(decimalUnits('0', 2), 0);
  assert.equal(expectedFen(101, '1.500'), 152);
  assert.equal(expectedFen(101, '1.499'), 151);
  assert.equal(expectedFen(400000, '20'), 8000000);
  assert.equal(expectedFen(0, '0.001'), 0);
  for (const value of ['1.0001', '1e3', '-1', '', ' 1', 'NaN'])
    assert.throws(() => decimalUnits(value, 3));
  assert.throws(() => decimalUnits('1.001', 2));
  assert.throws(() => decimalUnits('0', 3, { positive: true }));
  assert.throws(() => decimalUnits('99999999999999999', 3));
  assert.throws(() => expectedFen(Number.MAX_SAFE_INTEGER, '1000'));
  assert.equal(tonsText(20001), '20.001');
  assert.equal(tonsText(null), '未填写');
});

test('前端按北京时间转换，拒绝无效日历日期且不增加未来时间限制', () => {
  assert.equal(timeFromBeijing('2026-12-18T00:01'), '2026-12-17T16:01:00.000Z');
  assert.equal(timeFromBeijing('2020-01-01T12:00'), '2020-01-01T04:00:00.000Z');
  assert.equal(beijingInput('2026-12-17T16:01:00Z'), '2026-12-18T00:01');
  assert.equal(timeText('2026-12-17T16:01:00Z'), '2026-12-18 00:01 北京时间');
  for (const value of ['2026-02-29T00:00', '2026-12-18T24:00', '2026-13-01T12:00', 'invalid'])
    assert.throws(() => timeFromBeijing(value));
  assert.equal(Object.keys(orderStates).length, 6);
});

test('下单同一采购内容保留请求标识，用户改变采购内容生成新标识', () => {
  const content = {
    quoteId: 'q1',
    deliveryAddressId: 'a1',
    quantityTons: '20',
    requestedArrivalAt: '2026-12-26T08:00:00Z',
  };
  const first = orderRequest(content, null, () => 'request-1');
  assert.equal(first.requestId, 'request-1');
  assert.equal(
    orderRequest(content, first, () => 'unused'),
    first,
  );
  const next = orderRequest({ ...content, quantityTons: '21' }, first, () => 'request-2');
  assert.equal(next.requestId, 'request-2');
  assert.deepEqual(first.content, content);
  assert.equal(validPending(first), true);
  for (const invalid of [
    null,
    {},
    { ...first, requestId: '' },
    { ...first, fingerprint: 'different' },
    orderRequest({ ...content, quantityTons: '20.0001' }, null, () => 'r1'),
    orderRequest({ ...content, requestedArrivalAt: 'invalid' }, null, () => 'r1'),
    orderRequest({ ...content, buyerId: 'other' }, null, () => 'r1'),
  ])
    assert.equal(validPending(invalid), false);
});

test('交易请求同源携带当前身份与取消信号，错误保留资金不足差额', async (t) => {
  const controller = new AbortController();
  const seen = [];
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    seen.push({ path, options });
    return new Response(JSON.stringify({ order: { id: 'o1' } }), { status: 201 });
  });
  const result = await tradeRequest(
    '/api/orders',
    { headers: { Authorization: 'Bearer classroom-buyer' }, signal: controller.signal },
    { method: 'POST', body: { quantityTons: '20.001', requestId: 'r1' } },
  );
  assert.equal(result.order.id, 'o1');
  assert.equal(seen[0].path, '/api/orders');
  assert.equal(seen[0].options.mode, 'same-origin');
  assert.equal(seen[0].options.redirect, 'error');
  assert.equal(seen[0].options.headers.Authorization, 'Bearer classroom-buyer');
  assert.equal(seen[0].options.headers['Content-Type'], 'application/json');
  assert.equal(JSON.parse(seen[0].options.body).quantityTons, '20.001');
  assert.ok(seen[0].options.signal instanceof AbortSignal);
  t.mock.method(
    globalThis,
    'fetch',
    async () =>
      new Response(
        JSON.stringify({
          error: { code: 'INSUFFICIENT_FUNDS', message: '结算余额不足', shortfallFen: 10000 },
        }),
        { status: 409 },
      ),
  );
  await assert.rejects(
    tradeRequest('/api/orders/o1/seller-confirm'),
    (error) =>
      error.code === 'INSUFFICIENT_FUNDS' && error.shortfallFen === 10000 && error.status === 409,
  );
});

test('附件通过带凭证请求获取文件，不在地址中携带token', async (t) => {
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    assert.equal(path, '/api/orders/o1/attachments/f1');
    assert.equal(options.headers.Authorization, 'Bearer classroom-buyer');
    return new Response(new Uint8Array([37, 80, 68, 70, 45]), {
      headers: { 'Content-Type': 'application/pdf' },
    });
  });
  const blob = await tradeRequest(
    '/api/orders/o1/attachments/f1',
    { headers: { Authorization: 'Bearer classroom-buyer' } },
    { binary: true },
  );
  assert.equal(blob.type, 'application/pdf');
  assert.equal(blob.size, 5);
});

test('买家和后台接入真实交易，保留资料入口、显式锁定提示和移动样式', async () => {
  const app = await readFile(new URL('../web/app.js', import.meta.url), 'utf8');
  const buyer = await readFile(new URL('../web/buyer/app.js', import.meta.url), 'utf8');
  const orders = await readFile(
    new URL('../web/features/trade-orders.js', import.meta.url),
    'utf8',
  );
  const css = await readFile(new URL('../web/trade.css', import.meta.url), 'utf8');
  assert.match(app, /render: showSellerQuotes/);
  assert.match(app, /render: showOrders/);
  assert.match(app, /render: showDeposits/);
  assert.match(app, /render: showLedger/);
  assert.match(buyer, /await showBuyerQuotes/);
  assert.match(buyer, /await showOrders/);
  assert.ok(buyer.includes('else renderProfile(view)'));
  assert.match(orders, /成功提交后本期不支持修改/);
  assert.match(orders, /AWAITING_BUYER_CONFIRMATION/);
  assert.match(orders, /AWAITING_SELLER_CONFIRMATION/);
  assert.ok(css.includes('@media (max-width: 940px)'));
  assert.match(css, /min-width: 0/);
});

test('可购上限精确到千克，覆盖零单价和整单半分边界', () => {
  assert.equal(affordableKg(50000000, 400000), 125000);
  assert.equal(affordableKg(0, 0), null);
  assert.equal(affordableKg(0, 1), 499);
  assert.equal(affordableKg(0, 500), 0);
  assert.equal(affordableKg(Number.MAX_SAFE_INTEGER, 1), Number.MAX_SAFE_INTEGER);
  for (const price of [1, 101, 500, 391000, 395000, 400000])
    for (const balance of [0, 1, 151, 2000000, 50000000]) {
      const kg = affordableKg(balance, price);
      if (kg) assert.ok(expectedFen(price, tonsText(kg)) <= balance);
      assert.ok(expectedFen(price, tonsText(kg + 1)) > balance);
    }
  assert.throws(() => affordableKg(-1, 100));
});
