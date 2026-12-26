/* global document */
import { createClassroomServer } from '../server/index.js';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import assert from 'node:assert/strict';
const { chromium } = createRequire(import.meta.url)(
  process.env.PLAYWRIGHT_MODULE_PATH || 'playwright',
);
const folder = 'output/purchase/' + new Date().toISOString().replaceAll(/[:.]/g, '-') + '/';
await mkdir(folder, { recursive: true });
const browser = await chromium.launch({
  executablePath: process.env.BROWSER_EXECUTABLE,
  headless: true,
});
const evidence = [];
try {
  for (const width of [1440, 390]) {
    const app = createClassroomServer({ dbPath: ':memory:', geocode: { photonUrl: 'off' } });
    app.listen(0, '127.0.0.1');
    await once(app, 'listening');
    const url = 'http://127.0.0.1:' + app.address().port;
    const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 1000 } });
    page.setDefaultTimeout(6500);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const api = async (role, path, body) => {
      const r = await fetch(url + '/api/' + path, {
        headers: { Authorization: 'Bearer classroom-' + role, 'Content-Type': 'application/json' },
        method: body ? 'POST' : 'GET',
        body: JSON.stringify(body),
      });
      assert.ok(r.ok);
      return r.json();
    };
    const see = (text) => page.getByText(text).first().waitFor();
    const btn = (name) => page.getByRole('button', { name, exact: true });
    const shot = async (name) => {
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
        ),
      );
      const file = width + '-' + name + '.png';
      await page.screenshot({ path: folder + file, fullPage: true });
      evidence.push(file);
    };
    try {
      await page.goto(url + '/buyer/?page=orders');
      await see('暂无订单');
      await shot('empty');
      const start = page.getByRole('link', { name: '新增订单' });
      await start.click();
      await see('可配送货源尚未发布报价');
      await shot('unpublished');
      for (let n = 1; n <= 7; n++)
        await api('seller', 'quotes', {
          sourceSiteId: 'source-0' + n,
          factoryPriceYuanPerTon: '3800',
          validUntil: '2099-12-30T12:00+08:00',
        });
      await api('ops', 'deposits', {
        buyerId: 'buyer-01',
        amountYuan: '500000',
        paymentReference: 'PRACTICE',
      });
      await page.route('**/api/quotes?*', (r) => r.abort('failed'), { times: 1 });
      await btn('重新查价').click();
      await see('无法连接课堂服务');
      await shot('network');
      await btn('重新查价').click();
      await see('本站查到 1 条报价');
      const menu = page.locator('select[name=deliveryAddressId]');
      const counts = await menu.locator('option').allTextContents();
      assert.deepEqual(counts.slice(1), [
        '太仓课堂收货站（1 条报价）',
        '锡山课堂收货站（3 条报价）',
        '嘉善课堂收货站（3 条报价）',
      ]);
      const choose = btn('选择此报价');
      await choose.first().click();
      await see('125.000 吨');
      const qty = page.locator('[name=quantityTons]');
      await qty.fill('125');
      await see('冻结后可用余额 0.00 元');
      await qty.fill('125.001');
      await see('还差 4.00 元');
      await shot('shortfall');
      assert.equal((await api('buyer', 'orders')).orders.length, 0);
      for (const [id, prices] of [
        ['address-02', ['3,920', '3,950', '4,105']],
        ['address-03', ['3,910', '3,968', '4,050']],
      ]) {
        await menu.selectOption(id);
        await see(prices[0] + '.00 元/吨');
        assert.equal(await qty.isVisible(), false);
        const amounts = await page
          .locator('.trade-quote-list .trade-facts>div:nth-child(3) dd')
          .allTextContents();
        assert.deepEqual(
          amounts,
          prices.map((x) => x + '.00 元/吨'),
        );
        await shot(id);
      }
      await choose.nth(1).click();
      await qty.fill('20');
      await see('预计货款 79,360.00 元');
      await see('冻结后可用余额 420,640.00 元');
      await page.locator('[name=requestedArrivalAt]').fill('2027-01-03T17:00');
      await shot('ready');
      await btn('确认采购并冻结货款').click();
      await see('待接单');
      const { orders } = await api('buyer', 'orders');
      assert.equal(orders.length, 1);
      assert.equal(orders[0].deliveryAddressId, 'address-03');
      assert.equal(orders[0].expectedFen, 7936000);
      await page.getByRole('link', { name: '返回订单列表' }).click();
      await start.waitFor();
      await see('待接单');
      await shot('orders');
      assert.deepEqual(errors, []);
      console.log(width, 'PASS', counts, orders[0].orderNumber);
    } finally {
      await page.close();
      app.close();
    }
  }
} finally {
  await browser.close();
  await writeFile(folder + 'results.json', JSON.stringify(evidence, null, 2));
  console.log(folder);
}
