import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';

import { createClassroomServer } from '../server/index.js';

const require = createRequire(import.meta.url);

function mountPage(path) {
  let page;
  globalThis.Page = (definition) => {
    page = {
      ...definition,
      data: { ...definition.data },
      setData(patch) {
        Object.assign(this.data, patch);
      },
    };
  };
  require('../miniapp/' + path);
  return page;
}

test('原生导航从报价开始，订单和资料同级，下单和交割为详情页', () => {
  const app = JSON.parse(readFileSync(new URL('../miniapp/app.json', import.meta.url), 'utf8'));
  assert.equal(app.pages[0], 'pages/quotes/index');
  assert.deepEqual(
    app.tabBar.list.map((tab) => tab.text),
    ['报价', '订单', '资料'],
  );
  assert.deepEqual(
    app.tabBar.list.map((tab) => tab.pagePath),
    app.pages.slice(0, 3),
  );
  assert.deepEqual(app.pages.slice(3), ['pages/order-create/index', 'pages/order-detail/index']);

  for (const path of app.pages.slice(3)) {
    const markup = readFileSync(new URL('../miniapp/' + path + '.wxml', import.meta.url), 'utf8');
    assert.match(markup, /<button\b[^>]*disabled="{{true}}"[^>]*>\s*[^<]*待实现/s);
  }
});

test('买家报价、下单、订单和资料可达，读取失败可恢复', async (t) => {
  const server = createClassroomServer({ dbPath: ':memory:' });
  server.listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, 'listening');

  const testOrigin = `http://127.0.0.1:${server.address().port}`;
  const destinations = [];
  let requestCount = 0;
  let offline = false;
  t.after(() => {
    delete globalThis.Page;
    delete globalThis.wx;
  });
  globalThis.wx = {
    request(options) {
      requestCount += 1;
      const url = new URL(options.url);
      assert.equal(url.origin, 'http://127.0.0.1:3000');
      assert.equal(url.pathname, '/api/bootstrap');
      assert.equal(options.method ?? 'GET', 'GET');
      assert.equal(options.header.Authorization, 'Bearer classroom-buyer');
      if (offline) {
        queueMicrotask(options.fail);
        return;
      }
      fetch(testOrigin + url.pathname, { headers: options.header })
        .then(async (response) =>
          options.success({ statusCode: response.status, data: await response.json() }),
        )
        .catch(options.fail);
    },
    stopPullDownRefresh() {},
    navigateTo({ url }) {
      destinations.push(url);
    },
  };

  const quotes = mountPage('pages/quotes/index.js');
  const firstRequest = quotes.onLoad();
  assert.equal(quotes.data.loading, true);
  await quotes.loadQuotes();
  assert.equal(requestCount, 1);
  await firstRequest;
  assert.equal(quotes.data.loading, false);
  assert.deepEqual(quotes.data.quotes, []);
  assert.equal(quotes.data.view.account.available, '0.00');
  assert.equal(quotes.data.view.deliveryAddresses[0].name, '课堂收货地 A');

  offline = true;
  await quotes.onPullDownRefresh();
  assert.equal(quotes.data.loading, false);
  assert.equal(quotes.data.view, null);
  assert.match(quotes.data.error, /无法连接/);
  quotes.openOrderForm();
  assert.deepEqual(destinations, []);

  offline = false;
  await quotes.loadQuotes();
  assert.equal(quotes.data.error, '');
  assert.equal(quotes.data.view.buyerName, '课堂买家 A');
  quotes.openOrderForm();
  assert.deepEqual(destinations, ['/pages/order-create/index?deliveryAddressId=address-01']);

  const orderForm = mountPage('pages/order-create/index.js');
  await orderForm.onLoad({ deliveryAddressId: 'address-01' });
  const { view, deliveryAddressIndex } = orderForm.data;
  assert.equal(view.plannedTons, 20);
  assert.equal(view.deliveryAddresses[deliveryAddressIndex].id, 'address-01');
  assert.equal(view.deliveryAddresses[deliveryAddressIndex].status, '已审核');
  orderForm.onDeliveryAddressChange({ detail: { value: '0' } });
  orderForm.submitOrder();
  assert.equal(requestCount, 4);

  const orders = mountPage('pages/orders/index.js');
  orders.onShow();
  assert.deepEqual(orders.data.orders, []);
  orders.openDeliveryForm();
  assert.equal(destinations.at(-1), '/pages/order-detail/index');

  const detail = mountPage('pages/order-detail/index.js');
  detail.onLoad({});
  detail.confirmDelivery();
  assert.equal(requestCount, 4);

  const profile = mountPage('pages/index/index.js');
  await profile.onLoad();
  assert.equal(profile.data.view.displayName, '采购同学');
  assert.equal(profile.data.view.buyerStatus, '已审核');
  assert.equal(profile.data.view.contract.status, '生效中');
  assert.equal(profile.data.view.contract.expiresOn, '2099-12-31');
  assert.equal(profile.data.view.account.reserved, '0.00');
});
