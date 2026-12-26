import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { scenario } from './harness.js';
for (const width of [390, 1440]) {
  const setupKey = randomUUID();
  scenario(
    'catalog-' + width,
    '卖家目录与课堂运费配置 ' + width,
    async ({ page, f, snap }) => {
      const button = (name) => page.getByRole('button', { name, exact: true });
      await page.goto(f.origin + '/?page=routes');
      await page.locator('.route-directory .directory-link').first().click();
      await page.locator('.route-overview').waitFor();
      assert.doesNotMatch(await page.locator('.route-overview').innerText(), /联系电话|联系人/);
      await page.getByText('查看货源地详情').first().click();
      await button('编辑货源地').click();
      await page.locator('dialog[open] .place-layout').waitFor();
      await snap('edit');
      await button('取消').click();
      await page.goto(f.origin + '/setup/');
      await button('重新加载').waitFor();
      await page.goto(f.origin + '/setup/?page=routes#' + setupKey);
      await page.locator('.setup-list .directory-link').first().click();
      await button('编辑配送线路').click();
      assert.equal(new URL(page.url()).hash, '');
      await page.locator('[name=freightYuanPerTon]').fill('237.50');
      await button('保存').click();
      await page.locator('dialog').waitFor({ state: 'hidden' });
      await page.getByText('237.50', { exact: false }).first().waitFor();
      await page.reload();
      await page.getByText('237.50', { exact: false }).first().waitFor();
      await snap('rate');
    },
    { width, setupKey },
  );
}
