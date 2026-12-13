import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import test from 'node:test';

import { createClassroomServer } from '../server/index.js';

const require = createRequire(import.meta.url);

test('买家页面读取课堂资料，刷新失败后清理旧数据并可重试', async (t) => {
  const server = createClassroomServer({ dbPath: ':memory:' });
  server.listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, 'listening');

  const testOrigin = `http://127.0.0.1:${server.address().port}`;
  let page;
  let latestRequest;
  let requestCount = 0;
  let offline = false;
  t.after(() => {
    delete globalThis.Page;
    delete globalThis.wx;
  });
  globalThis.Page = (definition) => {
    page = {
      ...definition,
      data: { ...definition.data },
      setData(patch) {
        Object.assign(this.data, patch);
      },
    };
  };
  globalThis.wx = {
    request(options) {
      requestCount += 1;
      const url = new URL(options.url);
      assert.equal(url.origin, 'http://127.0.0.1:3000');
      assert.equal(url.pathname, '/api/bootstrap');
      assert.equal(options.header.Authorization, 'Bearer classroom-buyer');
      latestRequest = (async () => {
        try {
          if (offline) {
            options.fail();
            return;
          }
          const response = await fetch(testOrigin + url.pathname, { headers: options.header });
          options.success({ statusCode: response.status, data: await response.json() });
        } finally {
          options.complete();
        }
      })();
    },
    stopPullDownRefresh() {},
  };
  require('../miniapp/pages/index/index.js');

  page.onLoad();
  assert.equal(page.data.loading, true);
  page.loadBootstrap();
  assert.equal(requestCount, 1);
  await latestRequest;
  assert.equal(page.data.loading, false);
  assert.equal(page.data.view.buyerName, '课堂买家 A');
  assert.equal(page.data.view.displayName, '采购同学');
  assert.equal(page.data.view.buyerStatus, '已审核');
  assert.equal(page.data.view.plannedTons, 20);
  assert.equal(page.data.view.contract.status, '生效中');
  assert.equal(page.data.view.contract.expiresOn, '2099-12-31');
  assert.equal(page.data.view.deliveryAddresses[0].name, '课堂收货地 A');
  assert.equal(page.data.view.account.available, '0.00');
  assert.equal(page.data.view.account.reserved, '0.00');

  offline = true;
  page.onPullDownRefresh();
  await latestRequest;
  assert.equal(page.data.loading, false);
  assert.equal(page.data.view, null);
  assert.match(page.data.error, /无法连接/);

  offline = false;
  page.loadBootstrap();
  await latestRequest;
  assert.equal(requestCount, 3);
  assert.equal(page.data.error, '');
  assert.equal(page.data.view.buyerName, '课堂买家 A');
});
