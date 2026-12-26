import assert from 'node:assert/strict';
import { scenario, holdNext } from './harness.js';
import { interrupted, propose } from '../fulfillment-helpers.js';
import { read, summary, totals } from '../finance-helpers.js';
import { restricted } from '../../server/trade/funds.js';
const cases = {
  ordinary: '到账响应丢失',
  reverse: '全额冲正重登',
  keep: '保留冻结纠错',
  combined: '联合结清',
  gap: '联合结清补款',
};
for (const width of [1440, 390])
  for (const [use, title] of Object.entries(cases))
    scenario(
      'deposits-' + use + '-' + width,
      '到账 · ' + title + ' ' + width,
      async ({ page, f, snap }) => {
        const paymentNo = 'UI-' + use + '-' + width;
        const btn = (scope, name) => scope.getByRole('button', { name, exact: true });
        const has = async (name) => page.getByText(name, { exact: false }).first().waitFor();
        const url = f.origin + '/?page=ops-deposits';
        const byNo = () => page.goto(url + '&paymentNo=' + paymentNo);
        const show = async (no = false) => {
          if (no) await byNo();
          else await page.goto(url);
          await page.locator('.tx-split').waitFor();
        };
        const formFor = (label) => page.locator('form.tx-form').filter({ has: btn(page, label) });
        async function fill(label, fields = {}) {
          const form = formFor(label);
          for (const [key, value] of Object.entries(fields)) {
            const target = form.locator('[name="' + key + '"]');
            if (key === 'orderId') await target.selectOption(value);
            else await target.fill(String(value));
          }
          await btn(form, label).click();
          const modal = page.locator('dialog.tx-modal[open]');
          await modal.waitFor();
          return modal;
        }
        async function confirm(label, values, after, shot) {
          const modal = await fill(label, values);
          if (shot) await snap(shot, false);
          const result = page.waitForResponse(
            (res) => res.request().method() === 'POST' && !res.url().includes('geocode'),
          );
          await btn(modal, label === '核对到账' ? '确认登记' : '确认' + label).click();
          const res = await result;
          assert.equal(res.status(), 200, label);
          await has(after);
        }
        async function deposit(amount) {
          await confirm('核对到账', { amount, paymentNo }, '处理错款', 'deposit-review');
          const body = await page.locator('body').innerText();
          assert.ok(body.includes(paymentNo));
          await snap('deposited');
        }
        async function restrict() {
          await has('处理错款');
          await page.getByText('处理错款', { exact: true }).click();
          await confirm('限制并核实', { reason: '到账存在金额差异，需核实付款凭据' }, '待核实');
          assert.equal(restricted(f.db, 'buyer-01'), true);
        }
        async function close() {
          await confirm('复核解除', { reason: '收款凭据及结算流水已核对一致' }, '已解除限制');
          assert.equal(restricted(f.db, 'buyer-01'), false);
          await snap('closed');
        }
        async function confirmOrder(order, role, label) {
          await page.goto(
            f.origin +
              (role === 'buyer' ? '/buyer/?page=orders' : '/?page=seller-orders') +
              '&order=' +
              order.id,
          );
          await page.locator('.order-actions').waitFor();
          if (role === 'seller')
            assert.doesNotMatch(
              await page.locator('.order-view').innerText(),
              /错款|可用余额|实收|80,000|120,000/,
            );
          await btn(page.locator('.order-actions'), label).click();
          const dialog = page.locator('dialog[open]');
          await dialog.waitFor();
          await snap('confirm-' + role, false);
          await btn(dialog, label).click();
          await page.locator('.order-view .order-note.success').waitFor();
        }

        await show();
        await has('尚未登记到账');
        if (use === 'ordinary') {
          await snap('empty');
          const held = await holdNext(page, '**/api/deposits?**');
          await page.getByRole('button', { name: '刷新' }).click();
          await held.arrived;
          await page.locator('#status-panel').waitFor();
          await snap('loading');
          held.release();
          await page.locator('.tx-split').waitFor();
          await page.route('**/api/deposits?**', (r) => r.abort(), { times: 1 });
          await page.getByRole('button', { name: '刷新' }).click();
          await page.locator('#retry').waitFor();
          await snap('offline');
          await page.locator('#retry').focus();
          await page.keyboard.press('Enter');
          await has('尚未登记到账');
          await snap('recovered');
          await page.route(
            '**/api/deposits',
            async (r) => {
              await r.fetch();
              await r.abort();
            },
            { times: 1 },
          );
          const modal = await fill('核对到账', { amount: 120000, paymentNo });
          await snap('pending', false);
          await btn(modal, '确认登记').click();
          await btn(page, '刷新核对').waitFor();
          await snap('unknown');
          assert.deepEqual(totals(f), [12000000, 0, 12000000]);
          await btn(page, '刷新核对').click();
          await has(paymentNo);
          await page.getByRole('searchbox').fill(paymentNo);
          await page.keyboard.press('Enter');
          await has('处理错款');
          await snap('readback');
          const original = (await read(f, 'ops', '/deposits?paymentNo=' + paymentNo)).deposits;
          assert.equal(original.length, 1);
          assert.equal(original[0].history.length, 1);
          await page.goto(f.origin + '/?page=ops-accounts');
          await has('120,000.00');
          await snap('account');
          await page.goto(f.origin + '/buyer/');
          await has('120,000.00');
          await snap('buyer');
        } else if (use === 'reverse') {
          await deposit(210000);
          await page.getByText('处理错款', { exact: true }).click();
          await confirm('全额冲正', { reason: '原单录入失误' }, '已冲正 · 待重登', 'reverse');
          assert.deepEqual(totals(f), [0, 0, 0]);
          await page.reload();
          await has('关联重登');
          await snap('reversed');
          await confirm('关联重登', { amount: 120000 }, '已重登', 'repost');
          const [dep] = (await read(f, 'ops', '/deposits')).deposits;
          assert.deepEqual(
            dep.history.map((item) => item.amountFen),
            [21000000, -21000000, 12000000],
          );
          assert.deepEqual(totals(f), [12000000, 0, 12000000]);
          await snap('reposted');
        } else if (use === 'keep') {
          await deposit(210000);
          const order = await f.order(30000);

          await show(true);
          await restrict();
          await confirm(
            '核实到账',
            { amount: 120000, reason: '核实实际到账 12 万元' },
            '不能保留全部冻结',
          );
          await snap('wait');
          await confirm(
            '核对到账',
            { amount: 30000, paymentNo: paymentNo + '-SUPPLEMENT' },
            '处理错款',
          );
          await show(true);
          await has('核实依据已变化');
          await confirm('重新核实', { amount: 120000, reason: '补款到账' }, '可保留全部冻结');
          await snap('before-correction');
          await confirm('冲正并重登', {}, '已纠错 · 待复核', 'correct');
          assert.deepEqual(totals(f), [15000000, 15000000, 0]);
          assert.equal(restricted(f.db, 'buyer-01'), true);
          await snap('corrected');
          await close();
          assert.equal((await read(f, 'seller', '/orders/' + order.id)).status, 'PENDING');
        } else if (use === 'combined' || use === 'gap') {
          await deposit(120000);
          const order = await propose(f, await interrupted(f));

          if (use === 'gap') await f.order(4000);
          await show(true);
          await restrict();
          const values = { amount: 80000, reason: '核实实际到账 8 万元', orderId: order.id };
          await confirm(
            '核实到账',
            values,
            use === 'gap' ? '还需补入' : '已提交双方核对',
            'verify',
          );
          if (use === 'gap') {
            await has('2,000.00');
            await snap('short');
            await f.deposit(2000, paymentNo + '-SUPPLEMENT');
            await show(true);
            await confirm('重新核实', values, '已提交双方核对');
          }
          await snap('verified');
          await confirmOrder(order, 'buyer', '核实费用并确认金额');
          await confirmOrder(order, 'seller', '最终确认本单结算');
          await show(true);
          await has('已纠错 · 待复核');
          await snap('settled');
          assert.equal(restricted(f.db, 'buyer-01'), true);
          assert.deepEqual(
            totals(f),
            use === 'gap' ? [2000000, 2000000, 0] : [1800000, 0, 1800000],
          );
          const audit = await summary(f, order);
          assert.equal(audit.result, 'MATCH');
          assert.equal(audit.expectedFen, 6200000);
          assert.equal(audit.debitCount, 1);
          assert.equal(audit.heldFen, 0);

          const byPayment = (await read(f, 'ops', '/ledger?paymentNo=' + paymentNo)).entries;
          const byOrder = (await read(f, 'ops', '/ledger?orderId=' + order.id)).entries;
          assert.equal(byPayment.length, 5);
          assert.equal(byOrder.length, 6);
          await close();
        }
      },
      { width },
    );
