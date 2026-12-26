/* global console, document, innerWidth, fetch, Buffer, crypto */
import { createClassroomServer } from '../../server/index.js';
import { chromium } from '../../output/browser/node_modules/playwright-core/index.mjs';
import assert from 'node:assert/strict';
import { once } from 'node:events';
const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  for (const width of [1440, 390]) {
    const setupKey = crypto.randomUUID();
    const s = createClassroomServer({ dbPath: ':memory:', setupKey });
    s.listen(0, '127.0.0.1');
    await once(s, 'listening');
    const base = 'http://127.0.0.1:' + s.address().port;
    const p = await browser.newPage({ viewport: { width, height: 900 } });
    p.setDefaultTimeout(10000);
    const errors = [];
    p.on('pageerror', (e) => errors.push(e.message));
    p.on('pageerror', (e) => console.error('PAGE', e.message));
    p.on('dialog', (d) => d.accept());
    const go = async (key) => {
      await p.goto(base + (key.includes('-') ? '/?page=' : '/buyer/?page=') + key);
      await p.waitForLoadState('networkidle');
    };
    const field = (name) => p.locator('[name="' + name + '"]');
    const fill = async (values) => {
      for (const [key, value] of Object.entries(values)) await field(key).fill(value);
    };
    const check = async (label) => {
      const diff = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      console.log(width, label, 'overflow', diff);
      await p.screenshot({
        path: 'output/upgrade-' + width + '-' + label + '.png',
        fullPage: true,
      });
      assert.ok(diff <= 1);
    };
    const click = (name) => p.getByRole('button', { name, exact: true }).first().click();
    const post = async (name) => {
      const r = p.waitForResponse(
        (r) => r.url().endsWith('/api/trade') && r.request().method() === 'POST',
      );
      await click(name);
      const res = await r;
      if (!res.ok()) throw Error(await res.text());
      await p.waitForTimeout(350);
    };
    try {
      await p.goto(base + '/setup/#' + setupKey);
      await field('settlementBasis').selectOption('UNLOADED_WEIGHT');
      await click('保存计量约定');
      await p.getByText(/已保存。买家/).waitFor();
      await check('setup');
      await go('seller-quotes');
      await field('sourceId').selectOption('source-01');
      await fill({ price: '3800', expiresAt: '2090-01-01T12:00' });
      await post('发布报价');
      await check('quotes');
      await go('ops-deposits');
      await field('buyerId').selectOption('buyer-01');
      await fill({ paymentNo: 'P01', amount: '80000' });
      await post('登记到账');
      await check('deposit');
      await go('quotes');
      await field('addressId').selectOption('address-01');
      await fill({ weightTons: '20', arrivalAt: '2090-01-02T16:00' });
      await check('buyer-quote');
      await post('确认下单');
      await check('buyer-order');
      await go('seller-orders');
      await click('查看订单');
      await post('接单');
      await post('开始配送');
      await fill({ trip: '苏A12345-01', unloaded: '19.9', unloadProof: '太仓签收原件01' });
      const ticket = await p.evaluate(() => {
        const canvas = document.createElement('canvas');
        canvas.width = 940;
        canvas.height = 650;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = 'white';
        ctx.fillRect(0, 0, 940, 650);
        ctx.fillStyle = 'black';
        ctx.font = '40px "Microsoft YaHei",sans-serif';
        [
          '课堂示例磅单',
          '磅单号: LNG20261226001',
          '车牌号: 苏A12345',
          '过磅时间: 2026-12-26 10:32',
          '毛重: 35000 kg',
          '皮重: 15000 kg',
          '净重: 20000 kg',
        ].forEach((line, i) => ctx.fillText(line, 50, 75 + i * 84));
        return canvas.toDataURL().split(',')[1];
      });
      await p.getByLabel('装货磅单', { exact: true }).setInputFiles({
        name: 'ticket.png',
        mimeType: 'image/png',
        buffer: Buffer.from(ticket, 'base64'),
      });
      await click('识别装货磅单');
      const apply = p.getByRole('button', { name: '核对并填入装货净重' });
      await apply.waitFor({ timeout: 50000 });
      assert.equal(await field('loaded').inputValue(), '');
      await apply.click();
      assert.equal(await field('loaded').inputValue(), '20');
      assert.equal(await field('loadProof').inputValue(), 'LNG20261226001');
      await check('fulfill');
      await post('提交交货资料');
      await go('orders');
      await click('查看 V1 磅单原件');
      await p.getByAltText('装货磅单').waitFor();
      assert.match(await p.locator('body').innerText(), /79,600/);
      await check('buyer-confirm');
      await post('确认收货 · V1');
      await go('seller-orders');
      await click('查看订单');
      await post('最终确认并扣款');
      await check('finish');
      await go('ops-ledger');
      await check('ledger');
      assert.match(await p.locator('body').innerText(), /扣款/);
      const data = await (
        await fetch(base + '/api/trade', { headers: { Authorization: 'Bearer classroom-ops' } })
      ).json();
      assert.equal(data.orders[0].status, '已完成');
      assert.equal(data.orders[0].settledFen, 7960000);
      assert.equal(data.orders[0].reservedFen, 0);
      assert.deepEqual(data.audit.issues, []);
      assert.deepEqual(errors, []);
      console.log(
        'PASS',
        width,
        data.ledger.map((l) => [l.type, l.amountFen]),
      );
    } catch (e) {
      console.log(await p.locator('body').innerText());
      throw e;
    } finally {
      await p.close();
      s.close();
    }
  }
} finally {
  await browser.close();
}
