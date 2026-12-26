import assert from 'node:assert/strict';
import { scenario, holdNext } from './harness.js';
import {
  imageUrl,
  balance,
  interrupted,
  propose,
  dispatch,
  movement,
  deliver,
} from '../fulfillment-helpers.js';
const cases = {
  full: '凭证退回重提与列表筛选',
  short: '19.8 吨按装扣款',
  precise: '19.999 吨精度',
  extra: '多装差额补足后主动授权',
  termination: '终止后退差额',
  funds: '联合纠错不向卖家泄露余额',
  fundsgap: '联合纠错保留其他冻结',
  cancel: '双方取消与解冻',
  fault: '在途故障协调后恢复',
  timeout: '超时关闭',
  response: '接单丢失响应后回查',
  settleLost: '最终扣款后断网，回查与刷新不再扣款',
  cancelPending: '待接单主动取消后释放冻结',
  staleCancel: '已接单后旧页面取消须回查',
  'review-change': '发车后变更磅单',
  fee: '异常费用补差',
  adjustment: '调整退回及余额不足',
  reject: '拒单',
  loading: '断网恢复与切换角色',
};
for (const [use, title] of Object.entries(cases))
  scenario('order-' + use, '订单 · ' + title, async ({ page, f, snap, collect }) => {
    const viewport = async (width) =>
      page.setViewportSize({ width, height: width === 390 ? 844 : 960 });
    const inspect = async () => {
      await collect();
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
        0,
        'horizontal overflow',
      );
      assert.equal(await page.locator('.order-view,.order-list').count(), 1, 'orders not loaded');
      assert.ok(
        !(await page.locator('dialog').count()) || (await page.locator('dialog:visible').count()),
      );
    };
    const goto = async (role, order, width = role === 'buyer' ? 390 : 1440) => {
      await viewport(width);
      const url =
        f.origin +
        (role === 'buyer' ? '/buyer/?page=orders' : '/?page=seller-orders') +
        (order ? '&order=' + order.id : '');
      await page.goto(url);
      try {
        await page.locator(order ? '.order-summary' : '.order-list').waitFor();
      } catch (e) {
        console.log(await page.locator('body').innerText());
        throw e;
      }
      await inspect();
    };
    const btn = (scope, name) => scope.getByRole('button', { name, exact: true });
    const click = async (title, fields = {}, save) => {
      const target = btn(page.locator('.order-actions'), title);
      await target.click();
      const dialog = page.locator('dialog[open]');
      await dialog.waitFor();
      for (const [key, value] of Object.entries(fields)) {
        const field = dialog.locator('[name="' + key + '"]');
        if (key === 'evidence')
          await field.setInputFiles({
            name: '课堂凭证.png',
            mimeType: 'image/png',
            buffer: Buffer.from(imageUrl.split(',')[1], 'base64'),
          });
        else await field.fill(String(value));
      }
      if (save) await snap(save, false);
      await btn(dialog, title).click();
      await dialog.waitFor({ state: 'hidden' });
      await page.locator('.order-view .order-note.success').waitFor();
      await inspect();
    };
    const deposit = await f.deposit(
      { extra: 103000, fee: 113000, adjustment: 100900 }[use] || 120000,
      'UI-' + use,
    );
    let order;
    if (['full', 'short', 'precise', 'extra'].includes(use)) {
      if (use === 'full') {
        await goto('seller');
        await snap('seller-empty');
        await goto('buyer');
        await snap('buyer-empty');
      }
      order = await f.order();
      const { id } = order;
      if (use === 'full') {
        await goto('seller');
        await btn(page, '待我处理 1').click();
        await page.getByRole('searchbox').fill(id.slice(0, 6));
        await snap('seller-list');
        await page.locator('.order-row[href]').click();
        await page.locator('.order-summary').waitFor();
        assert.equal(await page.getByText('13800000000').count(), 0);
        await snap('seller-before-accept');
        await page.getByText('返回订单列表').click();
        assert.equal(await page.getByRole('searchbox').inputValue(), id.slice(0, 6));
        await goto('buyer');
        await snap('buyer-list');
        await goto('seller', order, 390);
        await snap('seller-order-390');
      }
      await goto('seller', order);
      await click('接单');
      assert.equal(await page.getByText('13800000000').count(), 1);
      await click('开始装货');
      const loadedKg = { full: 20000, short: 19800, precise: 19999, extra: 21000 }[use];
      await click(
        '提交装货磅单',
        { vehicleNo: '苏E12345', tripNo: '课堂01', loadedKg: loadedKg / 1000, evidence: true },
        use === 'full' ? 'seller-load' : null,
      );
      if (use === 'extra') {
        assert.equal(await btn(page, '发车').count(), 0);
        await goto('buyer', order);
        await snap('extra-buyer-390');
        const title = '同意多装并冻结差额';
        await btn(page, title).click();
        await btn(page.locator('dialog'), title).click();
        await page.locator('dialog .form-result[data-kind="error"]').waitFor();
        await snap('extra-insufficient', false);
        assert.equal((await balance(f)).reservedFen, 10000000);
        await f.deposit(2000, 'extra2');
        assert.equal((await balance(f)).reservedFen, 10000000);
        await goto('buyer', order);
        await click(title, {}, 'extra-authorize');
        assert.equal((await balance(f)).reservedFen, 10500000);
        await goto('seller', order);
      }
      await click('发车');
      await click('提交交货资料', { unloadedKg: loadedKg / 1000, evidence: true });
      await goto('buyer', order);
      if (use === 'full') {
        await snap('buyer-receipt-390');
        await page.route('**/api/orders/*/evidence/*', (route) => route.abort(), { times: 1 });
        await btn(page, '查看装货磅单').click();
        await btn(page.locator('dialog'), '重试').click();
        await page.locator('.order-preview img').waitFor();
        await btn(page.locator('dialog'), '关闭').click();
        await click('退回更正', { reason: '请更正卸货凭证' });
        await goto('seller', order, 390);
        await click('更正并重新提交', { unloadedKg: 20, evidence: true });
        await goto('buyer', order, 1440);
        await snap('buyer-receipt-desktop');
      }
      await click('确认收货', {}, use === 'short' ? 'short-confirm' : null);
      await goto('seller', order);
      await click('最终确认', {}, use === 'full' ? 'seller-confirm' : null);
      const expected = (use === 'extra' ? 10500000 : 12000000) - loadedKg * 500;
      assert.equal((await balance(f)).availableFen, expected);
      assert.equal(movement(f, order, 'DEBIT').length, 1);
      await goto('buyer', order);
      assert.ok((await page.locator('.order-summary').innerText()).includes('已完成'));
      if (use === 'full') await snap('buyer-completed');
      if (use === 'precise') await snap('buyer-precise');
    } else if (use === 'termination') {
      order = await dispatch(f, await f.order());
      await goto('seller', order);
      await click('报告异常', { reason: '到站后仅卸 12 吨', deliveredKg: 12, evidence: true });
      await click('申请运营协调', { reason: '请协助核对滞留费' });
      const fields = {
        deliveredKg: 12,
        billedKg: 12,
        basis: '按双方认可的实际卸货量核算',
        buyerFeeFen: 2000,
        sellerFeeFen: 0,
        feeReason: '滞留费',
        evidence: true,
      };
      await click('提交异常结算方案', { ...fields, feeReason: '运费' });
      await goto('buyer', order);
      assert.equal(await btn(page, '同意终止方案').count(), 0);
      await click('退回方案', { reason: '到站价已含运费' });
      await goto('seller', order);
      await click('重提异常结算方案', fields, 'termination-form');
      await goto('buyer', order);
      await click('同意终止方案', {}, 'termination-buyer');
      await goto('seller', order);
      await click('确认终止并结清');
      assert.equal((await balance(f)).availableFen, 5800000);
      await goto('buyer', order);
      await click(
        '申请结算调整',
        { correctFen: 61000, reason: '退款调整', evidence: true },
        'adjustment-entry',
      );
      await click('确认调整单');
      await goto('seller', order);
      await click('确认调整单', {}, 'adjustment-confirm');
      assert.equal((await balance(f)).availableFen, 5900000);
      await goto('buyer', order);
      await snap('adjustment-done');
    } else if (use === 'funds' || use === 'fundsgap') {
      order = await propose(f, await interrupted(f));
      if (use === 'fundsgap') await f.order(4000);
      let review = await f.post('ops', '/fund-reviews', {
        depositId: deposit.id,
        reason: '核实到账',
      });
      const verify = () =>
        f.post('ops', '/fund-reviews/' + review.id + '/verify', {
          reason: '核实凭证',
          actualFen: 8000000,
          expectedVersion: review.version,
          orderId: order.id,
        });
      review = await verify();
      await goto('buyer', order);
      if (use === 'fundsgap') {
        await snap('combined-shortfall');
        assert.ok((await page.locator('.order-summary').innerText()).includes('2,000.00'));
        await f.deposit(2000, 'fee');
        review = await verify();
        await goto('buyer', order);
      }
      await click('核实费用并确认金额', {}, use === 'funds' ? 'combined-buyer' : null);
      await goto('seller', order);
      const sellerText = await page.locator('.order-view').innerText();
      assert.doesNotMatch(sellerText, /错款|可用余额|实收|80,000|120,000/);
      await click('最终确认本单结算', {}, use === 'funds' ? 'combined-seller' : null);
      assert.equal((await balance(f)).availableFen, use === 'funds' ? 1800000 : 0);
      await goto('buyer', order);
      await snap('combined-done-' + use);
    } else if (use === 'cancel') {
      order = await f.order();
      await goto('seller', order, 390);
      await click('接单');
      await click('申请取消', { reason: '暂时缺货' });
      await goto('buyer', order);
      await click('不同意取消');
      await click('申请取消', { reason: '收货站检修' });
      await goto('seller', order);
      await click('同意取消');
      assert.equal((await balance(f)).availableFen, 12000000);
      assert.equal(movement(f, order, 'RELEASE').length, 1);
      assert.equal(movement(f, order, 'DEBIT').length, 0);
      await goto('buyer', order);
      await snap('cancelled');
    } else if (use === 'fault') {
      order = await dispatch(f, await f.order());
      await goto('seller', order);
      await click('报告异常', { reason: '车辆故障', evidence: true });
      await goto('buyer', order);
      await click('申请运营协调', { reason: '延误到站，请协助核实' });
      await f.post('ops', '/coordination/' + order.id + '/notes', {
        message: '车辆恢复，双方核对继续运送。',
      });
      await goto('buyer', order);
      await click('同意继续履约');
      await goto('seller', order);
      await click('同意继续履约');
      assert.equal(await btn(page, '发车').count(), 0);
      await snap('fault-recovery');
    } else if (use === 'timeout') {
      order = await f.order();
      await goto('seller', order);
      f.advance(1800001);
      f.server.scanDeadlines();
      await goto('seller', order);
      assert.equal((await balance(f)).availableFen, 12000000);
      assert.equal(await btn(page, '接单').count(), 0);
      await snap('timeout');
    } else if (use === 'settleLost') {
      order = await f.act('buyer', await deliver(f, await f.order()), 'buyer-confirm');
      await goto('seller', order);
      let posts = 0;
      await page.route('**/api/orders/*/confirm', async (route) => {
        posts++;
        await route.fetch();
        await route.abort();
      });
      await btn(page, '最终确认').click();
      await btn(page.locator('dialog'), '最终确认').click();
      await btn(page, '回查订单').waitFor();
      await snap('unknown');
      await btn(page, '回查订单').click();
      const done = page.locator('.order-summary').getByText('已完成', { exact: true }).first();
      await done.waitFor();
      await page.reload();
      await done.waitFor();
      assert.equal(posts, 1);
      assert.equal(await btn(page, '最终确认').count(), 0);
      assert.equal(movement(f, order, 'DEBIT').length, 1);
      assert.equal(movement(f, order, 'RELEASE').length, 1);
      assert.equal((await balance(f)).availableFen, 2000000);
      await snap('confirmed');
    } else if (use === 'cancelPending' || use === 'staleCancel') {
      order = await f.order();
      await goto('buyer', order);
      if (use === 'staleCancel') {
        await btn(page, '取消订单').click();
        await f.act('seller', order, 'accept');
        await btn(page.locator('dialog'), '取消订单').click();
        await btn(page, '回查订单').click();
        await btn(page, '申请取消').waitFor();
        assert.equal((await balance(f)).reservedFen, 10000000);
        assert.equal(movement(f, order, 'RELEASE').length, 0);
      } else {
        await click('取消订单', { reason: '计划有变' });
        assert.equal((await balance(f)).reservedFen, 0);
        assert.equal(movement(f, order, 'RELEASE').length, 1);
      }
      assert.equal(movement(f, order, 'DEBIT').length, 0);
      await snap('result');
    } else if (use === 'response') {
      order = await f.order();
      await goto('seller', order, 390);
      await page.route(
        '**/api/orders/*/accept',
        async (r) => {
          await r.fetch();
          await r.abort();
        },
        { times: 1 },
      );
      const accept = btn(page, '接单');
      await accept.focus();
      await page.keyboard.press('Enter');
      await btn(page.locator('dialog'), '接单').click();
      await btn(page, '回查订单').waitFor();
      await snap('response-lost', false);
      await btn(page, '回查订单').click();
      await btn(page, '开始装货').waitFor();
      assert.equal(
        (await f.api('seller', '/orders/' + order.id)).data.events.filter(
          (x) => x.action === 'accept',
        ).length,
        1,
      );
      await snap('response-confirmed');
    } else if (use === 'reject') {
      order = await f.order();
      await goto('seller', order);
      await click('拒单', { reason: '配送时间无法满足' });
      await goto('buyer', order);
      assert.equal((await balance(f)).availableFen, 12000000);
      await snap('rejected');
    } else if (use === 'loading') {
      order = await f.order();
      for (const role of ['seller', 'buyer'])
        for (const width of [390, 1440]) {
          await goto(role, order, width);
          await page.route('**/api/orders/*', (r) => r.abort(), { times: 1 });
          await page.getByRole('button', { name: '刷新' }).click();
          await btn(page, '重新读取订单').waitFor();
          await snap('offline-' + role + '-' + width, false);
          await btn(page, '重新读取订单').focus();
          await page.keyboard.press('Enter');
          await page.locator('.order-summary').waitFor();
          await snap('recovered-' + role + '-' + width, false);
          const delay = await holdNext(page, '**/api/orders/*');
          await page.getByRole('button', { name: '刷新' }).click();
          await delay.arrived;
          assert.equal(await page.locator('.order-summary').count(), 0);
          await snap('loading-' + role + '-' + width);
          await page.getByText('运营后台', { exact: true }).click();
          await page.waitForLoadState('domcontentloaded');
          delay.release();
          await page.waitForURL((u) => u.searchParams.get('page')?.startsWith('ops-'));
          assert.equal(await page.locator('.order-summary').count(), 0);
          assert.ok(!(await page.locator('body').innerText()).includes(order.id));
          await page.goBack();
          await page.locator('.order-summary').waitFor();
          assert.ok((await page.locator('body').innerText()).includes(order.id));
        }
    } else if (use === 'review-change') {
      order = await dispatch(f, await f.order());
      await goto('seller', order, 390);
      await click('更正装货磅单', { loadedKg: 21, evidence: true });
      await goto('buyer', order);
      await click('同意继续并冻结差额', {}, 'revised-load');
      assert.equal((await balance(f)).reservedFen, 10500000);
      await goto('seller', order);
      await click('同意继续履约');
      assert.equal(await btn(page, '发车').count(), 0);
      await click('提交交货资料', { unloadedKg: 21, evidence: true });
      await goto('buyer', order);
      await click('确认收货');
      await goto('seller', order);
      await click('最终确认');
      assert.equal((await balance(f)).availableFen, 1500000);
    } else if (use === 'fee') {
      await f.order(2000);
      order = await propose(f, await interrupted(f), { billedKg: 20000, buyerFeeFen: 500000 });
      await goto('buyer', order);
      await btn(page, '同意方案并冻结差额').click();
      await btn(page.locator('dialog'), '同意方案并冻结差额').click();
      await page.locator('dialog .form-result[data-kind="error"]').waitFor();
      await snap('fee-shortfall', false);
      assert.equal((await balance(f)).reservedFen, 11000000);
      await f.deposit(2000, 'fee2');
      await goto('buyer', order);
      await click('同意方案并冻结差额');
      await goto('seller', order);
      await click('确认终止并结清');
      assert.equal((await balance(f)).availableFen, 0);
    } else if (use === 'adjustment') {
      order = await deliver(f, await f.order());
      order = await f.act('buyer', order, 'buyer-confirm');
      order = await f.act('seller', order, 'confirm');
      await goto('seller', order);
      await click('申请结算调整', { correctFen: 102000, reason: '费用调整', evidence: true });
      await goto('buyer', order);
      await click('退回调整单', { reason: '核对费用' });
      await goto('seller', order);
      await click('重提调整单', { correctFen: 101000, reason: '费用调整', evidence: true });
      await click('确认调整单');
      await goto('buyer', order);
      await click('确认调整单');
      assert.equal((await balance(f)).availableFen, 90000);
      await snap('adjustment-shortfall');
      await f.deposit(100, 'fee2');
      await goto('buyer', order);
      await click('确认调整单');
      await goto('seller', order);
      await click('确认调整单');
      assert.equal((await balance(f)).availableFen, 0);
    }
  });
