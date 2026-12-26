import assert from 'node:assert/strict';
import { scenario } from './harness.js';
import { restrict, verify, processReview } from '../finance-helpers.js';
scenario('restriction', '限制新增占用与解除后恢复下单', async ({ page, f, snap }) => {
  const go = (path) => page.goto(f.origin + path);
  const see = (text) => page.getByText(text).first().waitFor();
  const btn = (text) => page.getByRole('button', { name: text, exact: true });
  const deposit = await f.deposit(210000);
  await f.quote();
  const review = await restrict(f, deposit);
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 960 });
    await go('/buyer/');
    await see('暂停新增占用');
    await snap('buyer-' + width);
    await go('/?page=ops-accounts');
    await see('暂停新增占用');
    await snap('ops-' + width);
    await go('/buyer/?page=quotes');
    await btn('选价下单').click();
    await see('运营正在核实到账');
    await snap('quotes-' + width);
    assert.equal(await btn('核对订单').count(), 0);
  }
  const verified = await verify(f, review, 12000000);
  const corrected = await processReview(f, verified, 'correct');
  await f.post('ops', '/fund-reviews/' + review.id + '/close', {
    expectedVersion: corrected.version,
    reason: '已核对真实到账',
  });
  await go('/buyer/');
  await see('正常');
  await see('120,000.00');
  await go('/buyer/?page=quotes');
  await btn('选价下单').click();
  await btn('核对订单').waitFor();
});

scenario(
  'quote-retry',
  '联系人读取失败可重试，超精度试算不能产生冻结',
  async ({ f, page, snap }) => {
    await f.deposit();
    await f.quote();
    const btn = (name) => page.getByRole('button', { name, exact: true });
    await page.goto(f.origin + '/buyer/?page=quotes');
    await page.route('**/api/delivery-addresses/*/contact', (r) => r.abort(), { times: 1 });
    await btn('选价下单').click();
    await btn('重新加载').click();
    await btn('选价下单').click();
    const weight = page.locator('input[name=weight]');
    await weight.fill('19.9999');
    await page.locator('.tx-bill .error').waitFor();
    assert.equal((await f.api('buyer', '/orders')).data.orders.length, 0);
    assert.equal((await f.api('buyer', '/bootstrap')).data.account.reservedFen, 0);
    await weight.fill('19.999');
    await page.locator('.tx-bill').getByText('99,995.00', { exact: false }).waitFor();
    await snap('corrected');
  },
  { width: 390 },
);
