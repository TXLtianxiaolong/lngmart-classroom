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

test('原生导航从报价开始，交易练习和收货地详情为独立页', () => {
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
  assert.deepEqual(app.pages.slice(3), [
    'pages/order-create/index',
    'pages/order-detail/index',
    'pages/address-detail/index',
  ]);
  assert.equal(
    readFileSync(new URL('../miniapp/assets/location-pin.png', import.meta.url)).readUInt32BE(0),
    0x89504e47,
  );

  for (const path of app.pages.slice(3, 5)) {
    const markup = readFileSync(new URL('../miniapp/' + path + '.wxml', import.meta.url), 'utf8');
    assert.match(markup, /<button\b[^>]*disabled="{{true}}"[^>]*>\s*[^<]*待实现/s);
  }
});

test('买家工作台及地址详情使用授权数据，坐标和异常路径可核对', async (t) => {
  const server = createClassroomServer({ dbPath: ':memory:' });
  server.listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, 'listening');

  const testOrigin = `http://127.0.0.1:${server.address().port}`;
  const destinations = [];
  const maps = [];
  const copied = [];
  let requestCount = 0;
  let offline = false;
  let withInvalidWechatPoint = false;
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
        .then(async (response) => {
          const data = await response.json();
          if (withInvalidWechatPoint) {
            data.deliveryAddresses[0].wechatLocation = { latitude: 91, longitude: 121 };
          }
          options.success({ statusCode: response.status, data });
        })
        .catch(options.fail);
    },
    stopPullDownRefresh() {},
    navigateTo({ url }) {
      destinations.push(url);
    },
    switchTab({ url }) {
      destinations.push(url);
    },
    openLocation(options) {
      maps.push(options);
    },
    setClipboardData(options) {
      copied.push(options);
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
  assert.equal(quotes.data.view.deliveryAddresses[0].name, '太仓课堂收货站');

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
  quotes.onDeliveryAddressChange({ detail: { value: '1' } });
  quotes.openAddressDetail();
  assert.equal(destinations.at(-1), '/pages/address-detail/index?deliveryAddressId=address-02');
  quotes.onDeliveryAddressChange({ detail: { value: '0' } });
  quotes.openOrderForm();
  assert.equal(destinations.at(-1), '/pages/order-create/index?deliveryAddressId=address-01');

  const orderForm = mountPage('pages/order-create/index.js');
  await orderForm.onLoad({ deliveryAddressId: 'address-01' });
  const { view, deliveryAddressIndex } = orderForm.data;
  assert.equal(view.plannedTons, 20);
  assert.equal(view.deliveryAddresses[deliveryAddressIndex].id, 'address-01');
  assert.equal(view.deliveryAddresses[deliveryAddressIndex].status, '已审核');
  orderForm.onDeliveryAddressChange({ detail: { value: '2' } });
  orderForm.openAddressDetail();
  assert.equal(destinations.at(-1), '/pages/address-detail/index?deliveryAddressId=address-03');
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
  profile.openAddressDetail({ currentTarget: { dataset: { id: 'address-01' } } });
  assert.equal(destinations.at(-1), '/pages/address-detail/index?deliveryAddressId=address-01');

  const addressDetail = mountPage('pages/address-detail/index.js');
  await addressDetail.onLoad({ deliveryAddressId: 'address-01' });
  assert.equal(addressDetail.data.address.code, 'DST-JS-001');
  assert.equal(addressDetail.data.address.region, '江苏省 苏州市 太仓市');
  assert.deepEqual(addressDetail.data.coordinates, {
    latitude: '31.507800',
    longitude: '121.145000',
  });
  assert.deepEqual(addressDetail.onShareAppMessage(), {
    title: '收货地详情',
    path: '/pages/address-detail/index?deliveryAddressId=address-01',
  });
  assert.equal(addressDetail.data.markers[0].latitude, 31.506005);
  assert.equal(addressDetail.data.markers[0].longitude, 121.1496);
  addressDetail.openMap();
  assert.equal(maps[0].latitude, 31.506005);
  assert.equal(maps[0].longitude, 121.1496);
  assert.equal(maps[0].name, '太仓课堂收货站');
  maps[0].fail();
  assert.match(addressDetail.data.mapError, /打开失败/);
  addressDetail.onMapPreviewError();
  assert.equal(addressDetail.data.previewFailed, true);
  addressDetail.copyCoordinates();
  assert.equal(copied[0].data, '31.507800, 121.145000');

  withInvalidWechatPoint = true;
  await addressDetail.onPullDownRefresh();
  assert.equal(addressDetail.data.mapLocation, null);
  assert.equal(addressDetail.data.address.name, '太仓课堂收货站');
  addressDetail.openMap();
  assert.equal(maps.length, 1);

  offline = true;
  await addressDetail.onPullDownRefresh();
  assert.equal(addressDetail.data.address, null);
  assert.match(addressDetail.data.error, /无法连接/);

  offline = false;
  withInvalidWechatPoint = false;
  await addressDetail.onLoad({ deliveryAddressId: 'outside-current-buyer' });
  assert.equal(addressDetail.data.missing, true);
  assert.equal(addressDetail.data.address, null);
  assert.equal(addressDetail.onShareAppMessage().path, '/pages/quotes/index');
  addressDetail.returnToQuotes();
  assert.equal(destinations.at(-1), '/pages/quotes/index');
});
