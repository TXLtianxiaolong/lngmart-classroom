import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { createClassroomServer } from '../server/index.js';
const { chromium } = createRequire(import.meta.url)(
  process.env.PLAYWRIGHT_CORE || 'playwright-core',
);
const browser = await chromium.launch({ channel: 'msedge' });
console.log('Edge', browser.version(), process.version);
const dir = mkdtempSync(join(tmpdir(), 'trade-ui-'));
const output = 'output/trade-ui';
mkdirSync(output, { recursive: true });
try {
  for (const width of [1366, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 844 }, locale: 'zh-CN' });
    const errors = [];
    page.on('pageerror', (e) => {
      errors.push(e);
      console.error(e);
    });
    page.setDefaultTimeout(5000);
    const dbPath = join(dir, width + '.sqlite');
    let server = createClassroomServer({ dbPath });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const origin = 'http://127.0.0.1:' + server.address().port;
      const go = (path) => page.goto(origin + path);
      const see = (t) => page.getByText(t, { exact: false }).first().waitFor();
      const click = (name) => page.getByRole('button', { name, exact: true }).first().click();
      const field = (name) => page.locator('[name="' + name + '"]');
      const dismissError = async (text, escape = false) => {
        const dialog = page.getByRole('alertdialog');
        await dialog.waitFor();
        assert.ok((await dialog.innerText()).includes(text));
        if (escape) await page.keyboard.press('Escape');
        else await dialog.getByRole('button', { name: '我知道了' }).click();
        await dialog.waitFor({ state: 'hidden' });
      };
      const shot = async (name) => {
        assert.ok(
          await page.evaluate(
            () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
          ),
          name,
        );
        await page.screenshot({
          path: output + '/' + width + '-' + name + '.png',
          fullPage: true,
          style: '.buyer-tabs {position:static !important}',
        });
        console.log(width, name);
      };
      const future = (hours) =>
        new Date(Date.now() + (8 + hours) * 3600000).toISOString().slice(0, 16);

      for (const [role, path] of [
        ['seller', '/?page=seller-orders'],
        ['buyer', '/buyer/?page=orders'],
        ['ops', '/?page=ops-ledger'],
      ]) {
        let unblock;
        const barrier = new Promise((resolve) => {
          unblock = resolve;
        });
        await page.route(
          '**/api/bootstrap',
          async (route) => {
            await barrier;
            await route.abort();
          },
          { times: 1 },
        );
        await go(path);
        await see('正在读取');
        await shot(role + '-loading');
        unblock();
        await see('重新加载');
        await shot(role + '-error');
        await page.getByRole('button', { name: '重新加载' }).focus();
        await page.keyboard.press('Tab');
        await page.keyboard.press('Shift+Tab');
        await page.getByRole('button', { name: '重新加载' }).press('Enter');
        await see(role === 'ops' ? '未找到流水' : '暂无订单');
        await shot(role + '-recovered');
      }
      await page.getByText('买家端', { exact: true }).click();
      await see('买家资料');
      assert.equal(await page.locator('[name=orderNo]').count(), 0);
      await page.getByText('卖家后台', { exact: true }).click();
      await see('货源地');
      assert.equal(await page.locator('.balances').count(), 0);
      await go('/?page=seller-quotes');
      await field('sourceSiteId').selectOption('source-01');
      await page.locator('.quote-form input').first().fill('3800');
      await page.locator('[type=datetime-local]').fill(future(2));
      await click('发布报价');
      await see('报价已发布');
      await shot('published');
      await go('/buyer/?page=quotes');
      await see('4,000.00 元/吨');
      await shot('station');
      await field('deliveryAddressId').selectOption('address-02');
      await see('本站暂无');
      await page.reload();
      await see('本站暂无');
      assert.equal(await field('deliveryAddressId').inputValue(), 'address-02');
      await shot('station-empty');
      await field('deliveryAddressId').selectOption('address-01');
      await see('4,000.00 元/吨');
      const deposit = async (no, amount, conflict = false) => {
        await go('/?page=ops-deposits');
        await field('buyerId').selectOption('buyer-01');
        await field('paymentNo').fill(no);
        await field('amount').fill(amount);
        await click('核对到账');
        await click('确认登记');
        await see(conflict ? '核对原单' : '已登记 ·');
      };
      await deposit('PAY001', '80000');
      await deposit('PAY001', '80000');
      await see('80,000.00 元');
      await shot('deposit');
      await deposit('PAY001', '81000', true);
      await shot('conflict');
      await dismissError('核对原单');
      const balances = async (values, name) => {
        for (const path of ['/?page=ops-accounts', '/buyer/']) {
          await go(path);
          await page.reload();
          await see('可用余额');
          const fields = page.locator('.balances dd');
          assert.deepEqual(await fields.allTextContents(), values);
          await shot((path === '/' + 'buyer/' ? 'buyer-' : 'ops-') + name);
        }
      };
      await balances(['80,000.00', '80,000.00', '0.00'], 'credited');
      const sql = (query, ...params) => {
        const db = new DatabaseSync(dbPath);
        try {
          return db.prepare(query).all(...params);
        } finally {
          db.close();
        }
      };
      const prepare = async (qty = '20.000') => {
        await go('/buyer/?page=quotes');
        await click('选择报价');
        await field('quantity').fill(qty);
        await field('arrivalAt').fill(future(5));
      };
      await prepare();
      await see('预计货款 80,000.00 元');
      await page.keyboard.press('Tab');
      await field('arrivalAt').press('Tab');
      await page.getByRole('button', { name: '确认下单' }).focus();
      await page.screenshot({ path: output + '/' + width + '-keyboard.png' });
      await shot('checkout');
      sql('UPDATE quotes SET expires_at=1');
      await click('确认下单');
      await see('失效');
      await shot('expired');
      await dismissError('失效', true);
      sql('UPDATE quotes SET expires_at=?', Date.now() + 7200000);
      sql('UPDATE routes SET freight_fen_per_ton=30000');
      await click('确认下单');
      await see('82,000.00 元');
      await shot('price-change');
      await dismissError('价格已变动');
      assert.equal(sql('SELECT * FROM orders').length, 0);
      await click('按新价格确认下单');
      await see('不足');
      await dismissError('不足');
      sql('UPDATE routes SET freight_fen_per_ton=20000');
      await click('返回查价');
      await prepare();
      await click('确认下单');
      await see('待接单');
      const id = new URL(page.url()).searchParams.get('id');
      assert.ok(id);
      const detail = (buyer, id) =>
        go((buyer ? '/buyer/?page=orders' : '/?page=seller-orders') + '&id=' + id);
      await shot('buyer-pending');
      await go('/?page=seller-orders');
      await see(id);
      await page.getByText('查看订单').first().click();
      await see('待接单');
      await shot('seller-pending');
      await click('确认接单');
      await see('已接单');
      await click('开始配送');
      await see('履约中');
      await shot('delivering');
      const upload = async (loaded, invalid = false) => {
        const image = async (name, text) => {
          const buffer = await page.evaluate((text) => {
            const canvas = globalThis.document.createElement('canvas');
            canvas.width = 400;
            canvas.height = 100;
            const ctx = canvas.getContext('2d');
            ctx.fillStyle = '#eaf1ff';
            ctx.fillRect(0, 0, 400, 100);
            ctx.fillStyle = '#13213a';
            ctx.font = '20px sans-serif';
            ctx.fillText(text, 16, 55);
            return canvas.toDataURL().split(',')[1];
          }, text);
          await field(name).setInputFiles({
            name: name + '.png',
            mimeType: 'image/png',
            buffer: Buffer.from(buffer, 'base64'),
          });
        };
        await field('loadedNo').fill('LOAD01');
        await field('loaded').fill(loaded);
        await field('unloaded').fill('19.900');
        if (invalid) {
          await click('提交交货资料');
          await see('请上传装货');
          await dismissError('请上传装货');
          await field('loadedImage').setInputFiles({
            name: 'big.png',
            mimeType: 'image/png',
            buffer: Buffer.alloc(5242881),
          });
          await click('提交交货资料');
          await see('装货磅单仅支持');
          await shot('oversized');
          await dismissError('装货磅单仅支持');
        }
        await image('loadedImage', '课堂装货磅单 LOAD01 · ' + loaded + ' 吨');
        if (invalid) {
          await click('提交交货资料');
          await see('请填写卸货磅单编号');
          await dismissError('请填写卸货磅单编号');
        }
        await field('unloadedNo').fill('UNLOAD02');
        await image('unloadedImage', '课堂卸货磅单 UNLOAD02 · 19.900 吨');
        await field('note').fill('课堂测试');
        await field('sealNo').fill('SEAL001');
        await click('提交交货资料');
        await see('待买家确认');
      };
      await upload('20.000', true);
      await detail(true, id);
      await see('0.100 吨');
      await see('0.50%');
      for (const label of ['装货', '卸货']) {
        await page
          .getByText(label + '磅单图片')
          .first()
          .click();
        await page
          .getByAltText(label + '磅单图片')
          .first()
          .waitFor();
      }
      await see('有争议时请暂停交割');
      await shot('evidence');
      const pause = async (id, buyer, stage) => {
        await click('争议暂停');
        await see('本单继续冻结');
        await shot('paused-' + stage);
        assert.equal(await page.getByText('有争议时请暂停交割').count(), 0);
        assert.equal(
          await page.getByRole('button', { name: /最终确认扣款|确认收货|退回资料/ }).count(),
          0,
        );
        await click('同意恢复');
        await page.locator('.trade-facts dd').getByText('同意恢复').waitFor();
        await detail(!buyer, id);
        await click('同意恢复');
        await see('第 1 版');
        await detail(buyer, id);
        await see(stage);
      };
      await pause(id, true, '待买家确认');
      await click('确认收货');
      await see('待卖家确认');
      await shot('buyer-confirmed');
      assert.equal(await page.getByRole('button', { name: '最终确认扣款' }).count(), 0);
      assert.equal(sql('SELECT reserved_fen FROM orders WHERE id=?', id)[0].reserved_fen, 8000000);
      await detail(false, id);
      await click('最终确认扣款');
      await see('已完成');
      await shot('completed');
      for (const buyer of [false, true]) {
        await detail(buyer, id);
        await see('已完成');
        await see('按装结算');
        await see('0.50%');
        await see('结算金额 80,000.00');
        assert.equal(await page.getByText('请暂停交割').count(), 0);
        assert.equal(await page.getByRole('button', { name: '争议暂停' }).count(), 0);
        assert.equal(await page.getByRole('alertdialog').count(), 0);
      }
      await shot('buyer-completed');
      assert.equal(await page.getByRole('button', { name: '最终确认扣款' }).count(), 0);
      await balances(['0.00', '0.00', '0.00'], 'settled');
      console.log('complete', id, sql('SELECT type,amount_fen FROM ledger'));
      const port = server.address().port;
      await new Promise((resolve) => server.close(resolve));
      server = createClassroomServer({ dbPath });
      await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
      await go('/?page=ops-ledger');
      const search = async (paymentNo, orderNo) => {
        await field('paymentNo').fill(paymentNo);
        await field('orderNo').fill(orderNo);
        await click('查询');
        await page.locator('.list-count').waitFor();
      };
      await search('PAY001', '');
      await see('共 1 条');
      await shot('payment');
      await search('', id);
      await see('共 2 条');
      await see('差额（实扣');
      await shot('ledger-restart');
      await search('MISSING', '');
      await see('未找到流水');
      assert.equal(await field('paymentNo').inputValue(), 'MISSING');
      await shot('ledger-empty');
      sql('UPDATE settlements SET payable_fen=7960000 WHERE order_id=?', id);
      await search('', id);
      await see('+400.00 元');
      await shot('ledger-difference');
      sql('UPDATE settlements SET payable_fen=8000000 WHERE order_id=?', id);
      for (const suffix of ['', '/evidence/loaded?version=1']) {
        const response = await page.request.get(origin + '/api/orders/' + id + suffix, {
          headers: { Authorization: 'Bearer classroom-ops' },
        });
        assert.equal(response.status(), 403);
      }
      await deposit('PAY002', '160000');
      await prepare();
      await page.route(
        '**/api/orders',
        async (route) => {
          await route.fetch();
          await route.abort();
        },
        { times: 1 },
      );
      await click('确认下单');
      await see('采购结果待核对');
      await dismissError('请先回查');
      await page.reload();
      await see('采购结果待核对');
      await shot('lost-response');
      await click('重试原采购');
      await see('待接单');
      const corrected = new URL(page.url()).searchParams.get('id');
      assert.equal(sql('SELECT id FROM orders').length, 2);
      await see('可用余额 80,000.00');
      await shot('retry');
      assert.equal(corrected, sql('SELECT id FROM orders WHERE status=?', 'PENDING')[0].id);
      await prepare();
      await click('确认下单');
      await see('待接单');
      const other = new URL(page.url()).searchParams.get('id');
      assert.notEqual(corrected, other);
      await go('/?page=ops-ledger&orderNo=' + other);
      await see('记录缺失');
      await shot('missing-record');
      const dispatch = async (id) => {
        await detail(false, id);
        await click('确认接单');
        await click('开始配送');
        await see('履约中');
      };
      await dispatch(corrected);
      await upload('200');
      await detail(true, corrected);
      await see('800,000.00 元');
      const stale = await browser.newPage({ viewport: { width, height: 844 } });
      stale.setDefaultTimeout(5000);
      await stale.goto(page.url());
      await stale.getByText('确认收货', { exact: true }).waitFor();
      await field('reason').fill('装货应为20吨');
      await click('退回资料');
      await see('履约中');
      await detail(false, corrected);
      await see('装货应为20吨');
      await upload('20');
      await stale.getByText('确认收货', { exact: true }).click();
      await stale.getByText('刷新核对').waitFor();
      await stale.screenshot({ path: output + '/' + width + '-stale.png', fullPage: true });
      await stale.close();
      await detail(true, corrected);
      await see('第 2 版');
      await see('结算金额 80,000.00');
      await page.getByText('历史版本 1').click();
      await see('200.000 吨');
      assert.equal(await page.getByText('有争议时请暂停交割').count(), 1);
      await shot('corrected');
      await click('确认收货');
      await see('待卖家确认');
      await detail(false, corrected);
      await click('最终确认扣款');
      await see('已完成');
      await balances(['0.00', '80,000.00', '80,000.00'], 'other-reserved');
      await dispatch(other);
      await upload('19.900');
      await detail(true, other);
      await click('确认收货');
      await see('待卖家确认');
      await detail(false, other);
      await click('最终确认扣款');
      await see('已完成');
      await balances(['400.00', '400.00', '0.00'], 'released');
      await deposit('PAY003', '80100');
      await prepare();
      await click('确认下单');
      await see('待接单');
      const extra = new URL(page.url()).searchParams.get('id');
      await dispatch(extra);
      await upload('20.500');
      await detail(true, extra);
      await click('确认收货');
      await see('待卖家确认');
      await pause(extra, true, '待卖家确认');
      for (const amount of ['1,500', '1,000', '0']) {
        for (const buyer of [true, false]) {
          await detail(buyer, extra);
          await page.reload();
          await see('尚需补款 ' + amount + '.00 元');
          await shot((buyer ? 'buyer' : 'seller') + '-gap-' + amount);
        }
        if (amount === '1,500') {
          await click('最终确认扣款');
          await see('不足');
          await dismissError('1,500.00');
          await deposit('PAY004', '500');
        } else if (amount === '1,000') await deposit('PAY005', '1000');
      }
      await page.getByText('最终确认扣款', { exact: true }).evaluate((btn) => {
        btn.click();
        btn.click();
      });
      await see('已完成');
      assert.equal(
        sql("SELECT * FROM ledger WHERE type='DEBIT' AND reference=? AND amount_fen=8200000", extra)
          .length,
        1,
      );
      await balances(['0.00', '0.00', '0.00'], 'supplemented');
      await deposit('PAY006', '4040.51');
      sql('UPDATE routes SET freight_fen_per_ton=20050');
      await prepare('1.010');
      await see('预计货款 4,040.51 元');
      await click('确认下单');
      await see('待接单');
      await see('1.010 吨');
      await shot('precision');
      assert.equal(
        sql('SELECT quantity_kg FROM orders WHERE estimated_fen=404051')[0].quantity_kg,
        1010,
      );
      const cancelled = new URL(page.url()).searchParams.get('id');
      await deposit('PAY007', '4040.51');
      const again = async () => {
        await prepare('1.010');
        await click('确认下单');
        await see('待接单');
        return new URL(page.url()).searchParams.get('id');
      };
      const rejected = await again();
      for (const [buyer, order, label, reason, status] of [
        [true, cancelled, '取消采购', '调整采购计划', '已取消'],
        [false, rejected, '拒绝接单', '运力不足', '已拒单'],
      ]) {
        await detail(buyer, order);
        await page.getByText(label, { exact: true }).click();
        await field('reason').fill(reason);
        await shot(buyer ? 'cancel-form' : 'reject-form');
        const action = buyer ? 'cancel' : 'reject';
        await page.route(
          '**/api/orders/' + order + '/' + action,
          async (route) => {
            await route.fetch();
            await route.abort();
          },
          { times: 1 },
        );
        await click('确认' + label);
        await see('提交结果未知');
        await shot(action + '-offline');
        await dismissError('提交结果未知');
        await page.getByText('刷新核对').click();
        await see(status);
        await see(reason);
        await shot(action + '-recovered');
        await detail(!buyer, order);
        await see(status);
        await see(reason);
        assert.equal(await page.locator('.trade-block button').count(), 0);
        await shot(action + '-other');
        await go('/?page=ops-ledger&orderNo=' + order);
        await see('共 2 条');
        assert.deepEqual(await page.locator('tbody td:nth-child(3)').allTextContents(), [
          '解冻',
          '冻结',
        ]);
        await shot(action + '-ledger');
        await balances(
          buyer ? ['4,040.51', '8,081.02', '4,040.51'] : ['8,081.02', '8,081.02', '0.00'],
          action + '-funds',
        );
        console.log(action, order);
      }
      const race = await again();
      const second = await browser.newPage({ viewport: { width, height: 844 } });
      second.setDefaultTimeout(5000);
      await second.goto(origin + '/?page=seller-orders&id=' + race);
      await page.getByText('取消采购', { exact: true }).click();
      await field('reason').fill('接单前调整');
      await second.getByText('确认接单').click();
      await second.getByText('已接单', { exact: true }).waitFor();
      await second.close();
      await click('确认取消采购');
      await see('刷新核对');
      await see('订单已变为「已接单」');
      await shot('accept-conflict');
      await dismissError('已接单');
      await page.getByText('刷新核对').click();
      await see('已接单');
      assert.equal(await page.locator('.trade-block button').count(), 0);
      await shot('accept-won');
      const sellerRace = await again();
      await detail(false, sellerRace);
      await page.getByText('拒绝接单', { exact: true }).click();
      await field('reason').fill('计划已满');
      const buyerPage = await browser.newPage({ viewport: { width, height: 844 } });
      buyerPage.setDefaultTimeout(5000);
      await buyerPage.goto(origin + '/buyer/?page=orders&id=' + sellerRace);
      await buyerPage.getByText('取消采购', { exact: true }).click();
      await buyerPage.locator('[name=reason]').fill('调整时间');
      await buyerPage.getByText('确认取消采购', { exact: true }).click();
      await buyerPage.getByText('已取消', { exact: true }).waitFor();
      await buyerPage.close();
      await click('确认拒绝接单');
      await see('刷新核对');
      await see('订单已变为「已取消」');
      await shot('reject-conflict');
      await dismissError('已取消');
      await page.getByText('刷新核对').click();
      await see('已取消');
      await shot('cancel-won');
      assert.deepEqual(errors, []);
    } catch (e) {
      console.error(await page.locator('body').innerText());
      throw e;
    } finally {
      await page.close();
      await new Promise((resolve) => server.close(resolve));
    }
  }
} finally {
  await browser.close();
  rmSync(dir, { recursive: true, force: true });
}
