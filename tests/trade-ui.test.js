import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { setImmediate as tick } from 'node:timers/promises';
import { fixture } from './trade-helpers.js';
import { deliver, terminate } from './fulfillment-helpers.js';
import { totals } from './finance-helpers.js';
import { submit } from '../web/trade/components.js';
import { purchase, publish } from '../web/trade/quotes.js';
import { deposits } from '../web/trade/deposits.js';
import { ledger } from '../web/trade/ledger.js';
import { renderOrders } from '../web/trade/orders.js';
import {
  stateLabel,
  massDifference,
  differenceText,
  amountLabel,
  originalDebitFen,
  payable,
  activeAdjustment,
} from '../web/trade/order-ui.js';
import { dateTime } from '../web/trade/client.js';

// 每个用例绑定独立窗口和 HTTP 服务，页面仍走原有的同源 API。
async function setup(t) {
  const f = await fixture(t);
  const dom = new JSDOM('', { url: f.origin, pretendToBeVisual: true });
  const w = dom.window;
  const controller = new AbortController();
  const original = globalThis.fetch;
  for (const k of [
    'Option',
    'document',
    'location',
    'history',
    'FormData',
    'requestAnimationFrame',
  ]) {
    const before = Object.getOwnPropertyDescriptor(globalThis, k);
    Object.defineProperty(globalThis, k, { configurable: true, value: w[k] });
    t.after(() => {
      if (before) Object.defineProperty(globalThis, k, before);
      else delete globalThis[k];
    });
  }
  t.after(() => {
    controller.abort();
    w.close();
  });
  t.mock.method(globalThis, 'fetch', (path, options) => {
    const url = new URL(path, f.origin);
    assert.equal(url.origin, f.origin);
    return original(url, options);
  });
  async function show(role, render, query = '', overrides = {}) {
    w.history.replaceState(null, '', '/' + query);
    const { data } = await f.api(role, '/bootstrap');
    const nodes = await render(
      { ...data, ...overrides },
      { headers: { Authorization: 'Bearer classroom-' + role }, signal: controller.signal },
    );
    w.document.body.replaceChildren(...nodes);
    return w.document.body;
  }
  return { f, w, show, signal: controller.signal };
}

test('订单展示区分取消发起人、少装与多装，未生效的调整不改变实付', () => {
  assert.equal(
    stateLabel({ status: 'CANCELLING', cancellation: { role: 'seller' } }),
    '待买家确认取消',
  );
  assert.equal(
    stateLabel({ status: 'CANCELLING', cancellation: { role: 'buyer' } }),
    '待卖家确认取消',
  );
  assert.equal(stateLabel({ status: 'FULFILLING', progress: 'EXTRA' }), '履约中 · 待买家确认多装');
  assert.equal(stateLabel({ status: 'UNKNOWN' }), '待核实');
  assert.equal(dateTime('invalid'), '—');
  for (const [loadedKg, text] of [
    [19999, '少装 0.001 吨'],
    [20000, '与采购量一致'],
    [21000, '多装 1 吨'],
  ])
    assert.equal(massDifference({ orderedKg: 20000, load: { loadedKg } }), text);
  const order = {
    status: 'TERMINATED',
    settlement: { amountFen: 6200000 },
    adjustments: [
      { status: 'DONE', deltaFen: -100000 },
      { status: 'PENDING', deltaFen: 30000 },
    ],
  };
  assert.equal(payable(order), 6100000);
  assert.equal(originalDebitFen(order), 6200000);
  assert.equal(activeAdjustment(order).deltaFen, 30000);
  assert.equal(amountLabel(order), '累计实付');
  assert.equal(payable({ status: 'CANCELLED', estimatedFen: 1 }), null);
  assert.equal(payable({ status: 'ISSUE', termination: { payableFen: 100 } }), 100);
  assert.deepEqual([null, 0, 100, -100].map(differenceText), [
    '—',
    '无需退补',
    '补扣 1.00 元',
    '退回 1.00 元',
  ]);
});

test('表单重复提交只发一次，结果未知时锁定重发并提供刷新入口', async (t) => {
  const { w, signal } = await setup(t);
  const form = w.document.createElement('form');
  const pending = Promise.withResolvers();
  const send = t.mock.fn(() => pending.promise);
  const button = submit(form, '确认登记', { signal }, send);
  const fire = () => form.dispatchEvent(new w.Event('submit', { cancelable: true }));
  fire();
  fire();
  assert.equal(button.disabled, true);
  pending.reject(Object.assign(new Error('请核查'), { code: 'UNKNOWN_RESULT' }));
  await tick();
  fire();
  assert.equal(send.mock.callCount(), 1);
  assert.match(form.textContent, /请核查刷新核对/);
  assert.ok(button.disabled);
});

test('卖家发布后买家只读可看运费和到站价，缺站时显示指引', async (t) => {
  const { f, show } = await setup(t);
  await f.quote();
  assert.match((await show('seller', publish)).textContent, /4,800.00/);
  const body = await show('buyer', purchase, '', { tradeWritable: false });
  assert.match(body.textContent, /5,000.00.*4,800.00.*200.00/);
  assert.ok(body.querySelector('.tx-offer button').disabled);
  assert.match(
    (await show('buyer', purchase, '', { deliveryAddresses: [] })).textContent,
    /暂无可用收货地/,
  );
});

test('卖家筛选无结果可清空，接单后才显示买家电话', async (t) => {
  const { f, show, w } = await setup(t);
  await f.deposit();
  const order = await f.order();
  const body = await show('seller', renderOrders, '?q=not-an-order');
  assert.match(body.textContent, /没有符合条件的订单/);
  body.querySelector('.order-empty button').click();
  assert.ok(!w.location.search.includes('q='));
  assert.ok(body.textContent.includes(order.id));
  const path = '?order=' + order.id;
  await show('seller', renderOrders, path);
  assert.ok(body.querySelector('.order-summary'));
  assert.doesNotMatch(body.textContent, /13800000000/);
  await f.act('seller', order, 'accept');
  await show('seller', renderOrders, path);
  assert.match(body.textContent, /13800000000/);
  assert.match(body.querySelector('.order-actions').textContent, /开始装货/);
});

for (const [kg, paid] of [
  [19800, '99,000.00'],
  [21000, '105,000.00'],
  [null, '62,000.00'],
]) {
  test('买家订单与运营对账金额一致 ' + paid, async (t) => {
    const { f, show } = await setup(t);
    await f.deposit(120000, 'UI-PAY');
    const done = kg
      ? await f.act(
          'seller',
          await f.act('buyer', await deliver(f, await f.order(), kg), 'buyer-confirm'),
          'confirm',
        )
      : await terminate(f);
    const before = totals(f);
    const body = await show('buyer', renderOrders, '?order=' + done.id);
    assert.ok(body.querySelector('.order-summary')?.textContent.includes(paid), body.textContent);
    await show('ops', deposits, '?paymentNo=UI-PAY');
    assert.match(body.textContent, /UI-PAY/);
    await show('ops', ledger, '?orderId=' + done.id);
    assert.match(body.textContent, /结算扣款/);
    await show('ops', ledger, '?summary=' + done.id);
    assert.match(body.textContent, /核对一致/);
    assert.ok(body.textContent.includes(paid));
    assert.doesNotMatch(body.textContent, /13800000000/);
    assert.deepEqual(totals(f), before);
  });
}
