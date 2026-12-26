/* global fetch, document, innerWidth, console */
// npm install --prefix output/browser playwright-core --no-audit --no-fund
// node scripts/browser/buyer-recovery.mjs
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from '../../output/browser/node_modules/playwright-core/index.mjs';
import { createClassroomServer } from '../../server/index.js';
import { openClassroomDatabase } from '../../server/database.js';

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const output = 'output/browser/recovery';
mkdirSync(output, { recursive: true });
try {
  for (const width of [1440, 390]) {
    const dir = mkdtempSync(join(tmpdir(), 'lng-recovery-'));
    const dbPath = join(dir, 'test.sqlite');
    const db = openClassroomDatabase(dbPath);
    db.exec("UPDATE contracts SET settlement_basis='UNLOADED_WEIGHT'");
    db.close();
    const s = createClassroomServer({ dbPath });
    s.listen(0, '127.0.0.1');
    await once(s, 'listening');
    const base = 'http://127.0.0.1:' + s.address().port;
    const page = await browser.newPage({ viewport: { width, height: 844 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.setDefaultTimeout(6500);
    const api = async (role, body, path = '/api/trade') => {
      const res = await fetch(base + path, {
        method: body ? 'POST' : 'GET',
        headers: { Authorization: 'Bearer classroom-' + role, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = await res.json();
      assert.ok(res.ok, JSON.stringify(json));
      return json;
    };
    const snapshot = async (name) => {
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
      await page.screenshot({ path: output + '/' + width + '-' + name + '.png', fullPage: true });
    };
    const click = (name) => page.getByRole('button', { name, exact: true }).click();
    try {
      await api('ops', {
        action: 'deposit',
        paymentNo: 'top',
        buyerId: 'buyer-01',
        amountFen: 16000000,
      });
      await api('seller', {
        action: 'quote',
        sourceId: 'source-01',
        priceFenPerTon: 380000,
        expiresAt: new Date(Date.now() + 86400000).toISOString(),
      });
      const sent = [];
      await page.route('**/api/trade', async (r) => {
        if (r.request().method() !== 'POST') return r.continue();
        sent.push(r.request().postDataJSON());
        if (sent.length === 1) {
          const res = await r.fetch();
          assert.equal(res.status(), 200);
          return r.abort();
        }
        if (sent.length === 2) return r.abort();
        return r.continue();
      });
      await page.goto(base + '/buyer/?page=quotes');
      await page.locator('[name=addressId]').selectOption('address-01');
      await page.locator('[name=arrivalAt]').fill('2090-01-02T16:00');
      await click('确认下单');
      await page.getByText('上次采购已生成订单').waitFor();
      await page.reload();
      await page.getByText('上次采购已生成订单').waitFor();
      assert.equal((await api('buyer')).orders.length, 1);
      assert.equal((await api('buyer', undefined, '/api/bootstrap')).account.reservedFen, 8000000);
      await snapshot('matched');
      await click('另购一单');
      await click('确认下单');
      await page.getByText('上次下单结果待核对').waitFor();
      await page.reload();
      await page.getByText('上次下单结果待核对').waitFor();
      assert.equal((await api('buyer')).orders.length, 1);
      await snapshot('retry');
      await click('按原请求重试');
      await page.waitForURL('**/buyer/?page=orders*');
      await page.getByText('待接单', { exact: true }).first().waitFor();
      assert.equal(sent.length, 3);
      assert.notEqual(sent[0].requestId, sent[1].requestId);
      assert.deepEqual(sent[1], sent[2]);
      const orders = (await api('buyer')).orders;
      assert.equal(orders.length, 2);
      assert.equal((await api('buyer', undefined, '/api/bootstrap')).account.reservedFen, 16000000);
      const orderId = orders[0].id;
      for (const action of ['accept', 'dispatch'])
        await api('seller', { action, orderId, version: 0 });
      await api('seller', {
        action: 'submit',
        orderId,
        version: 0,
        trip: '01',
        loadedKg: 20000,
        unloadedKg: 19900,
        loadProof: '启海磅单',
        unloadProof: '太仓磅单',
      });
      await page.reload();
      await page.getByText('结算量（按卸）').waitFor();
      assert.match(await page.locator('body').innerText(), /79,600.00/);
      await snapshot('unloaded');
      await api('ops', {
        action: 'deposit',
        paymentNo: 'third',
        buyerId: 'buyer-01',
        amountFen: 8000000,
      });
      await page.goto(base + '/buyer/?page=quotes');
      await page.locator('[name=addressId]').selectOption('address-01');
      await page.getByText('按卸结算', { exact: true }).first().waitFor();
      await page.locator('[name=arrivalAt]').fill('2090-01-02T16:00');
      const settings = openClassroomDatabase(dbPath);
      try {
        settings.exec("UPDATE contracts SET settlement_basis='LOADED_WEIGHT'");
      } finally {
        settings.close();
      }
      const stale = page.waitForResponse(
        (r) => r.url().endsWith('/api/trade') && r.request().method() === 'POST',
      );
      await click('确认下单');
      const conflict = await stale;
      assert.equal(conflict.status(), 409);
      assert.equal((await conflict.json()).error.code, 'BASIS_CHANGED');
      await page.getByText('按装结算', { exact: true }).first().waitFor();
      await page.getByText(/合同计量约定已变/).waitFor();
      assert.equal((await api('buyer')).orders.length, 2);
      assert.equal((await api('buyer', undefined, '/api/bootstrap')).account.reservedFen, 16000000);
      await snapshot('basis-changed');
      await click('确认新计量约定并下单');
      await page.waitForURL('**/buyer/?page=orders*');
      const after = (await api('buyer')).orders;
      assert.equal(after.length, 3);
      assert.equal(after[0].settlementBasis, 'LOADED_WEIGHT');
      assert.equal(after[1].settlementBasis, 'UNLOADED_WEIGHT');
      assert.equal(after[0].deliveredFenPerTon, after[1].deliveredFenPerTon);
      assert.deepEqual(errors, []);
      console.log(
        'PASS',
        width,
        'lost response recovered, explicit second purchase, same-key retry, unloaded 79600, stale basis 409 then re-confirmed, no overflow',
      );
    } finally {
      await page.close();
      await new Promise((resolve) => s.close(resolve));
      rmSync(dir, { recursive: true, force: true });
    }
  }
} finally {
  await browser.close();
}
