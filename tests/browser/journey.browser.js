import assert from 'node:assert/strict';
import { scenario, holdNext } from './harness.js';
import { imageUrl } from '../fulfillment-helpers.js';
scenario(
  'journey',
  '三方从零发价、到账、采购、交割、结算与同库重启',
  async ({ page, f, snap, restart, save }) => {
    let origin = f.origin;
    const report = {};
    const width = (w) => page.setViewportSize({ width: w, height: w === 390 ? 844 : 960 });
    const go = (path) => page.goto(origin + path);
    const name = (text, scope = page) => scope.getByRole('button', { name: text, exact: true });
    const click = async (text, scope = page) => name(text, scope).click();
    const input = (key) => page.locator('input[name="' + key + '"]');
    const fill = async (key, value) => input(key).fill(value);
    const wait = (text) => page.getByText(text, { exact: false }).first().waitFor();
    const api = async (role, path) => {
      const r = await fetch(origin + '/api/' + path, {
        headers: { Authorization: 'Bearer classroom-' + role },
      });
      assert.equal(r.status, 200);
      return r.json();
    };
    const balances = async (total, reserved) => {
      const buyer = (await api('buyer', 'bootstrap')).account;
      const ops = (await api('ops', 'bootstrap')).accounts[0];
      assert.equal(buyer.totalFen, total * 100);
      assert.equal(buyer.reservedFen, reserved * 100);
      assert.deepEqual(ops, buyer);
      return buyer;
    };
    const settle = async (text, fields = {}) => {
      await click(text, page.locator('.order-actions'));
      const dialog = page.locator('dialog[open]');
      await dialog.waitFor();
      for (const [key, value] of Object.entries(fields)) {
        const field = dialog.locator('[name="' + key + '"]');
        if (key === 'evidence')
          await field.setInputFiles({
            name: '课堂磅单.png',
            mimeType: 'image/png',
            buffer: Buffer.from(imageUrl.split(',')[1], 'base64'),
          });
        else await field.fill(String(value));
      }
      await click(text, dialog);
      await dialog.waitFor({ state: 'hidden' });
      await page.locator('.order-view .order-note.success').waitFor();
    };
    const price = '/?page=seller-quotes',
      buyer = '/buyer/?page=quotes',
      ledger = '/?page=ops-ledger';

    report.open = await balances(0, 0);
    for (const w of [1440, 390]) {
      await width(w);
      for (const [path, role, needle] of [
        [price, 'seller', '请先发布'],
        [buyer, 'buyer', '暂无有效报价'],
        [ledger, 'ops', '暂无资金流水'],
      ]) {
        await go(path);
        await wait(needle);
        await snap(role + '-empty-' + w);
        await page.keyboard.press('Tab');
        assert.ok(await page.evaluate(() => document.activeElement.matches(':focus-visible')));
        let fail = true;
        await page.route('**/api/bootstrap', async (r) => {
          if (fail) await r.abort();
          else await r.continue();
        });
        await click('刷新');
        await page.locator('[data-kind=error]').waitFor();
        await snap(role + '-error-' + w);
        fail = false;
        const retry = page.locator('[data-kind=error] button');
        await retry.focus();
        await page.keyboard.press('Enter');
        await wait(needle);
        await page.unroute('**/api/bootstrap');
        const delayed = await holdNext(page, '**/api/bootstrap');
        await click('刷新');
        await delayed.arrived;
        await page.locator('[data-kind=loading]').waitFor();
        await snap(role + '-loading-' + w);
        delayed.release();
        await wait(needle);
        await snap(role + '-retry-' + w);
        await page.unroute('**/api/bootstrap');
      }
    }
    await width(1440);
    await go(price);
    await fill('price', '4800');
    await fill('expiresAt', '2020-01-01T08:00');
    await click('发布报价');
    assert.ok(await input('expiresAt').evaluate((n) => !n.validity.valid));
    await fill('expiresAt', '2099-01-01T08:00');
    await click('发布报价');
    await wait('已发布');
    await page.reload();
    await wait('4,800.00');
    await snap('seller-quotes');
    await click('全部记录');
    await wait('全部报价');
    await click('仅看有效');
    await wait('有效报价');
    await width(390);
    await snap('seller-quotes-390', true);

    await go(buyer);
    await wait('5,000.00');
    await snap('buyer-quotes-390');
    await click('选价下单');
    await wait('还差 100,000');
    await snap('buyer-short-390', true);
    await page.locator('select[name="deliveryAddressId"]').selectOption('address-02');
    await wait('暂无有效报价');
    assert.equal(await input('weight').count(), 0);
    await page.locator('select[name="deliveryAddressId"]').selectOption('address-01');
    await wait('5,000.00');
    await width(1440);
    await snap('buyer-quotes');

    await width(1440);
    await go('/?page=ops-deposits');
    await page.locator('.tx-form input[name=paymentNo]').fill('MAIN-A');
    await fill('amount', '120000');
    await click('核对到账');
    await click('确认登记');
    await wait('有效净额');
    report.deposit = await balances(120000, 0);
    await snap('deposit');
    await go('/buyer/?page=address-detail&id=address-01');
    await fill('contactName', '甲');
    await fill('contactPhone', '13800000000');
    await click('保存联系人');
    await wait('默认联系人已保存');
    await page.reload();
    await input('contactName').waitFor();
    assert.equal(await input('contactName').inputValue(), '甲');
    await snap('contact');
    await width(390);
    await go(buyer);
    await click('选价下单');
    await input('weight').waitFor();
    assert.equal(await input('contactName').inputValue(), '甲');
    await fill('arrival', '2098-01-01T08:00');
    await fill('contactName', '');
    await click('核对订单');
    assert.equal((await api('buyer', 'orders')).orders.length, 0);
    await fill('contactName', '乙');
    await fill('contactPhone', '13900000001');
    await snap('buyer-checkout', true);
    await click('核对订单');
    await name('确认下单并冻结').waitFor();
    await snap('buyer-submit');
    await click('确认下单并冻结');
    await page.locator('.order-summary').waitFor();
    const [order] = (await api('buyer', 'orders')).orders;
    assert.equal(order.contactName, '乙');
    assert.equal((await api('buyer', 'delivery-addresses/address-01/contact')).contactName, '甲');
    assert.equal(order.status, 'PENDING');
    report.orderId = order.id;
    report.held = await balances(120000, 100000);
    await snap('buyer-created');
    await width(1440);
    await go('/?page=seller-orders&order=' + order.id);
    await page.locator('.order-summary').waitFor();
    assert.equal(await page.getByText('13900000001').count(), 0);
    await snap('seller-review');
    await settle('接单');
    await wait('13900000001');
    await settle('开始装货');
    await settle('提交装货磅单', {
      vehicleNo: '苏E12345',
      tripNo: 'MAIN-A',
      loadedKg: 20,
      evidence: true,
    });
    await settle('发车');
    await settle('提交交货资料', { unloadedKg: 20, evidence: true });
    await width(390);
    await go('/buyer/?page=orders&order=' + order.id);
    await page.locator('.order-summary').waitFor();
    await snap('buyer-receipt');
    await settle('确认收货');
    report.confirmed = await balances(120000, 100000);
    await width(1440);
    await go('/?page=seller-orders&order=' + order.id);
    await settle('最终确认');
    await snap('seller-done');
    report.settled = await balances(20000, 0);

    for (const stage of ['settled', 'restart']) {
      if (stage === 'restart') origin = (await restart()).origin;
      for (const w of [390, 1440]) {
        await width(w);
        await go(ledger + '&orderId=' + report.orderId);
        await wait('结算扣款');
        await snap('ledger-' + w, true);
        await page.getByRole('link', { name: report.orderId }).first().click();
        await wait('核对一致');
        await snap('summary-' + w, true);
        await go('/buyer/');
        await wait('20,000.00');
        await snap('balance-' + w);
        await go('/?page=ops-accounts');
        await wait('20,000.00');
        await snap('ops-account-' + w);
      }

      const rows = (await api('ops', 'ledger?orderId=' + report.orderId)).entries;
      assert.deepEqual(rows.map((x) => x.type).sort(), ['DEBIT', 'FREEZE', 'RELEASE']);
      assert.equal((await api('buyer', 'orders')).orders.length, 1);
      assert.equal((await api('seller', 'quotes')).quotes.length, 1);
      report[stage] = await balances(20000, 0);
    }
    await save(report);
  },
  { persist: true },
);
