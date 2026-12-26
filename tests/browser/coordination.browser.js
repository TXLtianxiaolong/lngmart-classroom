import assert from 'node:assert/strict';
import { scenario, holdNext } from './harness.js';
import { evidence, dispatch, deliver } from '../fulfillment-helpers.js';
scenario('coordination', '授权材料、运营协调、买家差额与换站重置', async ({ page, f, snap }) => {
  const wait = async (txt) => page.getByText(txt).first().waitFor();
  const btn = (text) => page.getByRole('button', { name: text, exact: true });
  const go = (path) => page.goto(f.origin + path);
  const width = (w) => page.setViewportSize({ width: w, height: w === 390 ? 844 : 960 });
  await f.deposit(500000);
  const order = await dispatch(f, await f.order());
  const issue = await f.act('seller', order, 'report-issue', {
    reason: '在途故障',
    evidenceId: await evidence(f, order, 'issue'),
  });
  await f.act('buyer', issue, 'request-help', { reason: '需协调核实时间' });
  const delivered = await deliver(f, await f.order(), 19800);
  const completed = await f.act(
    'seller',
    await f.act('buyer', delivered, 'buyer-confirm'),
    'confirm',
  );
  f.db
    .prepare(
      "UPDATE ledger_entries SET total_delta_fen=-10000000 WHERE order_id=? AND type='DEBIT'",
    )
    .run(completed.id);
  f.db.exec('UPDATE accounts SET total_fen=total_fen-100000');
  for (const w of [1440, 390]) {
    await width(w);
    await go('/?page=ops-ledger&tab=help');
    await page.locator('summary.tx-toggle').first().click();
    await page.route('**/api/orders/*/evidence/*', (route) => route.abort(), { times: 1 });
    await btn('查看授权材料').click();
    await btn('重新读取材料').click();
    await page.locator('.tx-preview').waitFor();
    await page.locator('input[name=message]').fill('协调意见' + w);
    await btn('记录意见').click();
    await page.waitForLoadState('domcontentloaded');
    await page.waitForFunction(() => document.querySelector('details.tx-panel')?.open === false);
    await page.locator('summary.tx-toggle').first().click();
    await wait('协调意见' + w);
    await snap('ops-note-' + w);
    assert.equal((await f.api('seller', '/orders/' + order.id)).data.status, 'ISSUE');
    await go('/buyer/?page=orders&order=' + order.id);
    await wait('协调意见' + w);

    await go('/buyer/?page=orders&order=' + completed.id);
    await wait('原始扣款比结算应付多 1,000.00 元');
    await snap('buyer-difference-' + w);

    const price = '/buyer/?page=quotes&station=address-01';
    await go(price);
    await btn('选价下单').first().waitFor();
    const delayed = await holdNext(page, '**/api/quotes?deliveryAddressId=address-02');
    const choose = page.locator('select[name=deliveryAddressId]');
    await choose.selectOption('address-02');
    await delayed.arrived;
    await choose.selectOption('address-01');
    await btn('选价下单').first().waitFor();
    delayed.release();
    assert.equal(await choose.inputValue(), 'address-01');
    await snap('buyer-race-' + w);
    await btn('选价下单').first().click();
    const form = page.locator('.tx-form');
    await form.locator('[name=contactName]').fill('临时乙');
    await form.locator('[name=contactPhone]').fill('13900000002');
    await form.locator('[name=arrival]').fill('2098-01-01T18:00');
    await btn('核对订单').scrollIntoViewIfNeeded();
    const intersects = await page.evaluate(
      () =>
        document.querySelector('.tx-form button.primary').getBoundingClientRect().bottom >
        document.querySelector('.buyer-tabs').getBoundingClientRect().top,
    );
    assert.equal(intersects, false, 'navigation overlap');
    await btn('核对订单').click();
    await btn('确认下单并冻结').waitFor();
    await snap('buyer-order-confirm-' + w);
    await btn('返回修改').click();
    await choose.selectOption('address-02');
    await wait('暂无有效报价');
    assert.equal(await page.locator('[name=contactName]').count(), 0);
    await choose.selectOption('address-01');
    await btn('选价下单').first().click();
    assert.equal(await page.locator('[name=contactName]').inputValue(), '');
    await page.unroute('**/api/quotes?deliveryAddressId=address-02');
  }
});
