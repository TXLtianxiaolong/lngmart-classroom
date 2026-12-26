/* global document, innerWidth, getComputedStyle */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { createClassroomServer } from '../server/index.js';

// Set PLAYWRIGHT_MODULE_PATH and BROWSER_EXECUTABLE for a locally installed browser.
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright');
const directory = resolve(
  'output/trade-browser',
  new Date().toISOString().replaceAll(/[:.]/g, '-'),
);
await mkdir(directory, { recursive: true });
const dbPath = resolve(directory, 'classroom.sqlite');
let server;
let origin;
let browser;
const results = [];
const pageErrors = [];
function evidencePdf() {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << >> >>',
    '<< /Length 0 >>\nstream\nendstream',
  ];
  let content = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((value, index) => {
    offsets.push(Buffer.byteLength(content));
    content += `${index + 1} 0 obj\n${value}\nendobj\n`;
  });
  const xref = Buffer.byteLength(content);
  content += 'xref\n0 5\n0000000000 65535 f \n';
  for (const offset of offsets.slice(1))
    content += String(offset).padStart(10, '0') + ' 00000 n \n';
  content += `trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(content);
}
async function start() {
  server = createClassroomServer({ dbPath, geocode: { photonUrl: 'off' } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = `http://127.0.0.1:${server.address().port}`;
}
async function stop() {
  await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
}
function record(name, details = {}) {
  results.push({ name, ...details });
  console.log(name, JSON.stringify(details));
}
async function api(path, role = 'buyer', method = 'GET', body) {
  const response = await fetch(origin + path, {
    method,
    headers: { Authorization: `Bearer classroom-${role}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, data: await response.json() };
}
async function screenshot(page, name) {
  const path = resolve(directory, name + '.png');
  await page.screenshot({ path, fullPage: true });
  record(name, { screenshot: path });
}
async function visible(page, text) {
  await page.getByText(text, { exact: false }).first().waitFor({ state: 'visible' });
}
async function navigate(page, path, text) {
  await page.goto(origin + path);
  if (text) await visible(page, text);
}
async function deposit(page, reference, amount) {
  await navigate(page, '/?page=ops-deposits', '登记实际到账');
  await page.locator('select[name=buyerId]').selectOption('buyer-01');
  await page.getByLabel('付款单号', { exact: true }).fill(reference);
  await page.getByLabel('实际到账金额（元）', { exact: true }).fill(amount);
  await page.getByRole('button', { name: '确认已核实并登记', exact: true }).click();
  await visible(page, '登记结果已读取');
}
async function order(page, quantity) {
  await navigate(page, '/buyer/?page=quotes', '本站查到');
  await page.getByRole('button', { name: '选择此报价', exact: true }).first().click();
  await page.getByLabel('采购数量（吨）', { exact: true }).fill(quantity);
  // A past arrival remains valid because this scope introduces no future-only restriction.
  await page.getByLabel('要求到站时间（北京时间）', { exact: true }).fill('2026-01-01T16:00');
  await page.getByRole('button', { name: '确认采购并冻结货款', exact: true }).click();
  await page.waitForURL(/page=orders&id=/);
  await visible(page, '待接单');
  const id = new URL(page.url()).searchParams.get('id');
  const response = await api('/api/orders/' + id);
  assert.equal(response.status, 200);
  return response.data.order;
}

try {
  await start();
  browser = await chromium.launch({
    headless: true,
    ...(process.env.BROWSER_EXECUTABLE ? { executablePath: process.env.BROWSER_EXECUTABLE } : {}),
  });
  const flowWidth = Number(process.env.BROWSER_WIDTH || 1440);
  const context = await browser.newContext({
    viewport: { width: flowWidth, height: flowWidth === 390 ? 844 : 1000 },
  });
  record('flow-viewport', { width: flowWidth });
  const page = await context.newPage();
  page.on('pageerror', (error) => pageErrors.push(error.message));
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    for (const [name, path, text] of [
      ['seller-orders', '/?page=seller-orders', '暂无待处理订单'],
      ['buyer-quotes', '/buyer/?page=quotes', '本站暂无可用报价'],
      ['ops-ledger', '/?page=ops-ledger', '没有符合条件的资金流水'],
    ]) {
      await navigate(page, path, text);
      await screenshot(page, `empty-${width}-${name}`);
    }
    for (const [name, path, text] of [
      ['seller', '/?page=seller-quotes', '正在读取课堂资料'],
      ['buyer', '/buyer/?page=quotes', '正在读取买家资料'],
    ]) {
      let release;
      const hold = new Promise((resolve) => (release = resolve));
      await page.route('**/api/bootstrap', async (route) => {
        await hold;
        await route.continue();
      });
      await page.goto(origin + path);
      await visible(page, text);
      await screenshot(page, `loading-${width}-${name}`);
      release();
      await visible(page, name === 'seller' ? '发布本站出厂价' : '本站暂无可用报价');
      await page.unroute('**/api/bootstrap');
    }
  }
  await page.setViewportSize({ width: flowWidth, height: flowWidth === 390 ? 844 : 1000 });
  await navigate(page, '/buyer/?page=orders', '暂无订单');
  await screenshot(page, '01-buyer-empty');
  await page.route('**/api/orders', (route) => route.abort());
  await page.reload();
  await visible(page, '无法连接课堂服务');
  await screenshot(page, '02-buyer-error');
  await page.unroute('**/api/orders');
  await page.getByRole('button', { name: '重新加载', exact: true }).click();
  await visible(page, '暂无订单');
  record('buyer-error-recovery');

  await navigate(page, '/?page=seller-quotes', '暂无报价');
  await screenshot(page, '03-seller-quotes-empty');
  await page.locator('select[name=sourceSiteId]').selectOption('source-01');
  await page.getByLabel('出厂价（元/吨）', { exact: true }).fill('3800');
  await page.getByLabel('报价有效截止时间（北京时间）', { exact: true }).fill('2099-12-30T12:00');
  await page.getByRole('button', { name: '发布报价', exact: true }).click();
  await visible(page, '报价已发布');
  await page.reload();
  await visible(page, '3,800.00');
  await screenshot(page, '04-seller-quote-persisted');

  await navigate(page, '/buyer/?page=quotes', '本站查到');
  await page.locator('select[name=deliveryAddressId]').selectOption('address-02');
  await visible(page, '本站暂无可用报价');
  assert.equal(await page.getByRole('button', { name: '选择此报价' }).count(), 0);
  const address = new URL(page.url()).searchParams.get('deliveryAddressId');
  assert.equal(address, 'address-02');
  record('buyer-change-destination', { address });
  await page.locator('select[name=deliveryAddressId]').selectOption('address-01');
  await visible(page, '本站查到');
  await page.getByRole('button', { name: '选择此报价', exact: true }).first().click();
  await page.getByLabel('采购数量（吨）', { exact: true }).fill('20');
  await page.getByLabel('要求到站时间（北京时间）', { exact: true }).fill('2026-01-01T16:00');
  await page.getByRole('button', { name: '确认采购并冻结货款', exact: true }).click();
  await visible(page, '不足');
  assert.equal(await page.getByLabel('采购数量（吨）', { exact: true }).inputValue(), '20');
  await screenshot(page, '05-order-insufficient-preserves-input');

  await deposit(page, 'BROWSER-INITIAL', '100300');
  await page.getByRole('button', { name: '确认已核实并登记', exact: true }).click();
  await visible(page, '登记结果已读取');
  const credited = await api('/api/ledger?paymentReference=BROWSER-INITIAL', 'ops');
  assert.equal(credited.data.entries.length, 1);
  assert.equal(credited.data.accounts.find((row) => row.buyerId === 'buyer-01').totalFen, 10030000);
  await screenshot(page, '06-deposit-idempotent');
  const first = await order(page, '20');
  const second = await order(page, '5');
  assert.equal(first.expectedFen, 8000000);
  assert.equal(second.expectedFen, 2000000);
  record('two-orders-reserved', { first: first.orderNumber, second: second.orderNumber });

  await navigate(page, '/?page=seller-orders&id=' + first.id, '接受订单');
  await page.getByRole('button', { name: '接受订单', exact: true }).click();
  await visible(page, '开始配送');
  await page.getByRole('button', { name: '开始配送', exact: true }).click();
  await visible(page, '保存履约草稿');
  await page.getByLabel('实际装货净重（吨）', { exact: true }).fill('20.100');
  await page.getByRole('button', { name: '保存履约草稿', exact: true }).click();
  await visible(page, '草稿已保存');
  await page.reload();
  await visible(page, '保存履约草稿');
  assert.equal(await page.getByLabel('实际装货净重（吨）', { exact: true }).inputValue(), '20.100');
  await page.getByLabel('实际卸货净重（吨）', { exact: true }).fill('20');
  await page.getByRole('button', { name: '按合同填入结算量', exact: true }).click();
  await page.getByLabel('我已核对资料，理解成功提交后本期不支持修改', { exact: true }).check();
  await page.getByRole('button', { name: '提交并锁定交货资料', exact: true }).click();
  await visible(page, '请上传至少一份装货凭证');
  await screenshot(page, '07-fulfillment-missing-file');
  const pdf = evidencePdf();
  await writeFile(resolve(directory, 'evidence.pdf'), pdf);
  for (const type of ['jpeg', 'png']) {
    const bytes = await page.screenshot({ type });
    const input = page.getByLabel('选择装货文件', { exact: true });
    await input.setInputFiles({ name: 'sample.' + type, mimeType: 'image/' + type, buffer: bytes });
    await input
      .locator('xpath=ancestor::section[1]')
      .getByRole('button', { name: '上传所选文件' })
      .click();
    await visible(page, '查看 sample.' + type);
    const orderData = (await api('/api/orders/' + first.id, 'seller')).data.order;
    const id = orderData.attachments.find((file) => file.originalName === 'sample.' + type).id;
    const file = await fetch(origin + '/api/orders/' + first.id + '/attachments/' + id, {
      headers: { Authorization: 'Bearer classroom-seller' },
    });
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), bytes);
    await page.getByRole('button', { name: '删除未提交凭证' }).click();
    await page.getByRole('button', { name: '查看 sample.' + type }).waitFor({ state: 'detached' });
    record('image-roundtrip-' + type, { byteLength: bytes.length });
  }
  for (const [label, name] of [
    ['选择装货文件', 'loading.pdf'],
    ['选择卸货文件', 'unloading.pdf'],
  ]) {
    const input = page.getByLabel(label, { exact: true });
    await input.setInputFiles({ name, mimeType: 'application/pdf', buffer: pdf });
    await input
      .locator('xpath=ancestor::section[1]')
      .getByRole('button', { name: '上传所选文件', exact: true })
      .click();
    await visible(page, '查看 ' + name);
  }
  await page.getByRole('button', { name: '提交并锁定交货资料', exact: true }).click();
  await visible(page, '待买家确认');
  assert.equal(await page.getByRole('button', { name: '保存履约草稿', exact: true }).count(), 0);
  await screenshot(page, '08-seller-locked');
  const locked = await api('/api/orders/' + first.id);
  assert.equal(locked.data.order.settlementFen, 8040000);
  const attachmentId = locked.data.order.attachments[0].id;
  const changed = await api('/api/orders/' + first.id + '/fulfillment', 'seller', 'PUT', {
    loadedTons: '1',
  });
  assert.equal(changed.status, 409);

  await navigate(page, '/buyer/?page=orders&id=' + first.id, '核对交货资料');
  await page.getByRole('button', { name: '查看 loading.pdf', exact: true }).click();
  await visible(page, '文件已读取，点击打开或下载');
  await screenshot(page, '09-buyer-evidence');
  await page.getByLabel('我已核对本单装卸记录、凭证和结算量', { exact: true }).check();
  await page.getByRole('button', { name: '确认本单收货记录', exact: true }).click();
  await visible(page, '待卖家确认');
  await navigate(page, '/?page=seller-orders&id=' + first.id, '最终确认并结算');
  await page.getByLabel('我已核对交付结果和实际应收货款', { exact: true }).check();
  await page.getByRole('button', { name: '最终确认并扣款', exact: true }).click();
  await visible(page, '尚缺 100.00 元');
  await screenshot(page, '10-seller-shortfall');
  const unchanged = await api('/api/orders/' + first.id);
  assert.equal(unchanged.data.order.status, 'AWAITING_SELLER_CONFIRMATION');
  assert.deepEqual(unchanged.data.order.attachments, locked.data.order.attachments);
  await deposit(page, 'BROWSER-TOPUP', '100');
  assert.equal(
    (await api('/api/orders/' + first.id)).data.order.status,
    'AWAITING_SELLER_CONFIRMATION',
  );
  await navigate(page, '/?page=seller-orders&id=' + first.id, '最终确认并结算');
  await page.getByRole('button', { name: '到账后重新读取并核对', exact: true }).click();
  await page.getByLabel('我已核对交付结果和实际应收货款', { exact: true }).check();
  await page.getByRole('button', { name: '最终确认并扣款', exact: true }).click();
  await visible(page, '本单已完成');
  await screenshot(page, '11-completed');
  assert.equal(
    (await api('/api/orders/' + first.id + '/seller-confirm', 'seller', 'POST', {})).status,
    200,
  );
  const ledger = await api(
    '/api/ledger?orderNumber=' + encodeURIComponent(first.orderNumber),
    'ops',
  );
  assert.deepEqual(ledger.data.entries.map((row) => row.type).sort(), ['DEBIT', 'RESERVE']);
  const account = ledger.data.accounts.find((row) => row.buyerId === 'buyer-01');
  assert.equal(account.totalFen, 2000000);
  assert.equal(account.reservedFen, 2000000);
  assert.equal(account.availableFen, 0);
  const buyerAccount = (await api('/api/bootstrap')).data.account;
  for (const key of ['totalFen', 'reservedFen', 'availableFen'])
    assert.equal(buyerAccount[key], account[key]);
  assert.equal(ledger.data.entries.find((row) => row.type === 'DEBIT').amountFen, 8040000);
  await navigate(page, '/?page=ops-ledger&paymentReference=BROWSER-INITIAL', '已读取 1 条流水');
  await visible(page, '100,300.00');
  await screenshot(page, 'ledger-payment-reference');
  record('settlement-and-balances', {
    account,
    first: first.orderNumber,
    second: second.orderNumber,
  });

  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    for (const [name, path, text] of [
      ['seller-quotes', '/?page=seller-quotes', '发布本站出厂价'],
      ['seller-orders', '/?page=seller-orders&id=' + first.id, '本单已完成'],
      ['ops-deposits', '/?page=ops-deposits', '登记实际到账'],
      [
        'ops-ledger',
        '/?page=ops-ledger&orderNumber=' + encodeURIComponent(first.orderNumber),
        '80,400.00',
      ],
      ['buyer-quotes', '/buyer/?page=quotes', '本站查到'],
      ['buyer-orders', '/buyer/?page=orders&id=' + first.id, '本单已完成'],
      ['buyer-profile', '/buyer/', '采购资质'],
    ]) {
      await navigate(page, path, text);
      const dimensions = await page.evaluate(() => ({
        document: document.documentElement.scrollWidth,
        viewport: innerWidth,
      }));
      assert.ok(
        dimensions.document <= dimensions.viewport + 1,
        JSON.stringify({ name, width, dimensions }),
      );
      await page.keyboard.press('Tab');
      const focus = await page.evaluate(() => ({
        tag: document.activeElement.tagName,
        outline: getComputedStyle(document.activeElement).outlineStyle,
      }));
      assert.notEqual(focus.tag, 'BODY');
      assert.notEqual(focus.outline, 'none');
      await screenshot(page, `viewport-${width}-${name}`);
    }
    for (const [name, path] of [
      ['seller', '/?page=seller-orders'],
      ['ops', '/?page=ops-ledger'],
      ['buyer', '/buyer/?page=orders'],
    ]) {
      await page.route('**/api/bootstrap', (route) => route.abort());
      await navigate(page, path, '');
      await page
        .getByRole('button', { name: '重新加载', exact: true })
        .waitFor({ state: 'visible' });
      await screenshot(page, `error-${width}-${name}`);
      await page.unroute('**/api/bootstrap');
      await page.getByRole('button', { name: '重新加载', exact: true }).click();
      await visible(page, name === 'ops' ? '已读取' : first.orderNumber);
      record(`recovery-${width}-${name}`);
    }
    await navigate(page, '/?page=seller-quotes', '发布本站出厂价');
    await page.getByRole('link', { name: '运营后台', exact: true }).click();
    await visible(page, '企业账户');
    assert.equal(await page.getByRole('button', { name: '发布报价', exact: true }).count(), 0);
    await page.getByRole('link', { name: '买家端', exact: true }).click();
    await visible(page, '采购资质');
    record(`role-switch-${width}`);
  }
  await stop();
  await start();
  assert.equal((await api('/api/orders/' + first.id)).data.order.status, 'COMPLETED');
  const file = await fetch(origin + `/api/orders/${first.id}/attachments/${attachmentId}`, {
    headers: { Authorization: 'Bearer classroom-buyer' },
  });
  assert.equal(file.status, 200);
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), pdf);
  await navigate(page, '/buyer/?page=orders&id=' + first.id, '本单已完成');
  await screenshot(page, '12-restarted-readback');
  assert.deepEqual(pageErrors, []);
  record('restart-persisted-state-and-exact-file-bytes');
  record('page-errors', { errors: pageErrors });
} catch (error) {
  record('FAILED', { message: error.message, stack: error.stack });
  if (browser) {
    const pages = browser.contexts().flatMap((context) => context.pages());
    if (pages.length) await screenshot(pages[0], 'failure');
  }
  process.exitCode = 1;
} finally {
  await writeFile(
    resolve(directory, 'results.json'),
    JSON.stringify({ directory, results, pageErrors }, null, 2),
  );
  await browser?.close();
  if (server?.listening) await stop();
  console.log('Evidence directory', directory);
}
