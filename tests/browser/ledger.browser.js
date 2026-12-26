import assert from 'node:assert/strict';
import { scenario, holdNext } from './harness.js';
import { interrupted, propose, deliver, evidence, terminate } from '../fulfillment-helpers.js';
import { exampleE } from '../finance-helpers.js';
const cases = {
  full: '满装与筛选恢复',
  short: '少装及多扣识别',
  extra: '多装',
  C: '异常补差',
  D: '费用退回',
  E: '联合纠错',
};
for (const width of [1440, 390])
  for (const [use, title] of Object.entries(cases))
    scenario(
      'ledger-' + use + '-' + width,
      '流水 · ' + title + ' ' + width,
      async ({ page, f, snap }) => {
        const has = async (name) => page.getByText(name, { exact: false }).first().waitFor();
        const url = f.origin + '/?page=ops-ledger';
        const filter = async (key, value) => {
          const form = page.locator('form.tx-search');
          await form.locator('select').selectOption(key);
          await form.locator('input:visible').fill(value);
          await form.getByRole('button', { name: '查询' }).click();
          await page.waitForURL(
            (u) => u.searchParams.get(key) === value && !u.searchParams.get('summary'),
          );
          await has('流水明细');
        };
        const detail = async (order, label, matched = true) => {
          await page.getByRole('link', { name: order.id, exact: true }).first().click();
          await has('订单核对');
          await has(matched ? '核对一致' : '存在差异');
          const text = await page.locator('body').innerText();
          assert.doesNotMatch(text, /电话|13800000000|联系人|下载|查看凭证/);
          await snap(label);
          return text;
        };
        const back = async () => {
          await page.getByRole('link', { name: '返回流水' }).click();
          await has('流水明细');
        };

        await page.goto(url);
        await has('暂无资金流水');
        let order;
        if (use === 'E') {
          const setup = await exampleE(f);
          const signed = await f.act('buyer', setup.order, 'approve-reviewed-amount');
          order = await f.act('seller', signed, 'confirm-reviewed-settlement');
          await filter('paymentNo', setup.deposit.paymentNo);
          await has('付款单有效净额');
          assert.match(await page.locator('.tx-price').innerText(), /80,000.00/);
          assert.equal(await page.locator('.tx-entry:not(.head)').count(), 5);
          await snap('payment');
          const text = await detail(order, 'audit');
          assert.match(text, /62,000.00/);
          assert.match(text, /到账纠错/);
          await page.getByRole('link', { name: '查询本单全部流水' }).click();
          await has('流水明细');
          assert.equal(await page.locator('.tx-entry:not(.head)').count(), 6);
          await snap('order');
        } else if (use === 'D') {
          await f.deposit(120000, 'PAY-D');
          const terminated = await terminate(f);
          const draft = await f.act('buyer', terminated, 'adjustments', {
            evidenceId: await evidence(f, terminated, 'adjustment', 'buyer'),
            correctFen: 6100000,
            reason: '费用调整',
          });
          const adjustmentId = draft.adjustments[0].id;
          const buyer = await f.act('buyer', draft, 'approve-adjustment', { adjustmentId });
          order = await f.act('seller', buyer, 'approve-adjustment', { adjustmentId });
          await filter('adjustmentId', adjustmentId);
          await has('调整退回');
          await snap('refund');
          const text = await detail(order, 'audit');
          assert.match(text, /62,000.00/);
          assert.match(text, /61,000.00/);
          assert.match(text, /1,000.00/);
          await back();
          assert.equal(
            await page.locator('form.tx-search input:visible').inputValue(),
            adjustmentId,
          );
        } else if (use === 'C') {
          await f.deposit(120000, 'PAY-C');
          const plan = await propose(f, await interrupted(f), {
            billedKg: 20000,
            buyerFeeFen: 500000,
          });
          const signed = await f.act('buyer', plan, 'approve-termination');
          order = await f.act('seller', signed, 'confirm-termination');
          await filter('orderId', order.id);
          const text = await detail(order, 'audit');
          assert.match(text, /105,000.00/);
          assert.match(text, /5,000.00/);
        } else {
          const kg = { full: 20000, short: 19800, extra: 21000 }[use];
          if (use === 'full') {
            await snap('empty');
            const held = await holdNext(page, '**/api/ledger?**');
            await page.getByRole('button', { name: '刷新' }).click();
            await held.arrived;
            await page.locator('#status-panel').waitFor();
            await snap('loading');
            held.release();
            await has('暂无资金流水');
            await page.route('**/api/ledger?**', (r) => r.abort(), { times: 1 });
            await page.getByRole('button', { name: '刷新' }).click();
            await page.locator('#retry').waitFor();
            await snap('offline');
            await page.locator('#retry').focus();
            await page.keyboard.press('Enter');
            await has('暂无资金流水');
            await snap('recovered');
          }
          await f.deposit(120000, 'PAY-A');
          const signed = await f.act(
            'buyer',
            await deliver(f, await f.order(), kg),
            'buyer-confirm',
          );
          order = await f.act('seller', signed, 'confirm');
          if (use === 'full') {
            await filter('paymentNo', 'PAY-A');
            await has('付款单有效净额');
            await snap('payment');
            await filter('orderId', 'missing-order');
            await has('没有符合条件的流水');
            await snap('nomatch');
            await page.getByRole('link', { name: '清除筛选' }).click();
            await has('登记到账');
          }
          await filter('orderId', order.id);
          await has('结算扣款');
          await snap('order');
          const text = await detail(order, 'audit');
          assert.ok(
            text.includes({ full: '100,000.00', short: '99,000.00', extra: '105,000.00' }[use]),
          );
          await back();
          assert.equal(await page.locator('form.tx-search input:visible').inputValue(), order.id);
          if (use === 'short') {
            f.db
              .prepare(
                "UPDATE ledger_entries SET total_delta_fen=-10000000 WHERE order_id=? AND type='DEBIT'",
              )
              .run(order.id);
            const bad = await detail(order, 'mismatch', false);
            assert.match(bad, /多扣 1,000.00/);
          }
        }
      },
      { width },
    );
