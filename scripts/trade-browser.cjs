let chromium;
try {
  ({ chromium } = require('playwright'));
} catch {
  console.error(
    '缺少验收依赖 Playwright：请在运行环境安装 playwright，或通过 NODE_PATH 指向其所在 node_modules。',
  );
  process.exit(1);
}
const path = require('node:path'),
  fs = require('node:fs'),
  os = require('node:os'),
  assert = require('node:assert/strict');
const { createClassroomServer } = require(path.join(__dirname, '../server/index.js'));

async function run(browser, width) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'yc-trade-browser-'));
  const dbPath = path.join(directory, 'classroom.sqlite');
  let server = createClassroomServer({ dbPath });
  await new Promise((ok, bad) => {
    server.once('error', bad);
    server.listen(0, '127.0.0.1', ok);
  });
  const root = 'http://127.0.0.1:' + server.address().port;
  console.log(root);
  const page = await browser.newPage({
    viewport: { width, height: width === 390 ? 844 : 960 },
    timezoneId: 'Asia/Shanghai',
    locale: 'zh-CN',
  });
  page.setDefaultTimeout(5500);
  const errors = [];
  page.on('pageerror', (e) => {
    errors.push(e);
    console.log('ERROR', e);
  });
  let failRead = false,
    failUpload = false,
    loseOrder = false,
    failOrders = false;
  await page.route('**/*', async (route) => {
    const r = route.request(),
      u = new URL(r.url());
    if (u.origin !== root) return route.abort();
    if (failRead && u.pathname === '/api/quotes') {
      failRead = false;
      return route.abort();
    }
    if (failUpload && u.pathname.endsWith('/unloading')) {
      failUpload = false;
      return route.abort();
    }
    if (failOrders && u.pathname === '/api/orders') {
      failOrders = false;
      return route.abort();
    }
    if (loseOrder && u.pathname === '/api/orders' && r.method() === 'POST') {
      loseOrder = false;
      const saved = await route.fetch();
      assert.equal(saved.status(), 200);
      return route.abort();
    }
    return route.continue();
  });
  const goto = async (name) => {
    console.log(width, name);
    await page.goto(
      root + (['quotes', 'orders', 'profile'].includes(name) ? '/buyer/' : '/') + '?page=' + name,
    );
  };
  const btn = (name) => page.getByRole('button', { name, exact: true });
  const click = (name) => btn(name).click();
  const clickFilter = (name) => page.getByRole('button', { name: new RegExp('^' + name) }).click();
  const chooseFirstQuote = () =>
    page.getByRole('button', { name: '选择报价', exact: true }).first().click();
  const field = (name) => page.locator('[name="' + name + '"]');
  const wait = (text) => page.getByText(text).first().waitFor();
  const state = (s) => page.locator('.tr-tag').filter({ hasText: s }).first().waitFor();
  const screenshot = async (name) => {
    const filename = path.join(require('node:os').tmpdir(), 'yc-' + width + '-' + name + '.png');
    await page.evaluate(async () => {
      window.scrollTo(0, document.body.scrollHeight);
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    await page.screenshot({ path: filename, fullPage: true });
    const w = await page.evaluate(() => document.documentElement.scrollWidth);
    console.log('shot', filename, 'layout', w);
    if (w > width + 1) errors.push('overflow ' + name + ' ' + w);
  };
  async function deposit(no, amount, order) {
    await goto('ops-deposits');
    if (order) {
      await clickFilter('订单专用补款');
      assert.equal(new URL(page.url()).searchParams.get('purpose'), 'dedicated');
      await field('orderNo').selectOption(order);
    }
    await field('paymentNo').fill(no);
    await field('amount').fill(amount);
    await click(order ? '登记专用补款' : '登记到账');
    await wait(no + ' 到账登记成功');
    await page.waitForSelector('[name=amount]:enabled');
    await screenshot('ops-' + no);
  }
  const upload = async (qty, key, file, label) => {
    await field(key).fill(qty);
    const buffer = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aNFkAAAAASUVORK5CYII=',
      'base64',
    );
    await field(file).setInputFiles({ name: key + qty + '.png', mimeType: 'image/png', buffer });
    await click(label);
  };
  try {
    await goto('orders');
    await wait('暂无配送订单');
    await screenshot('empty');
    failOrders = true;
    await goto('seller-orders');
    await click('重新读取');
    await wait('暂无配送订单');
    await goto('seller-quotes');
    await field('sourceSiteId').selectOption('source-01');
    await field('factoryPrice').fill('3800.00');
    await field('expiresAt').fill('2098-01-01T12:00');
    await click('发布报价');
    await wait('报价已发布');
    await screenshot('seller-quotes');
    const secondQuote = await fetch(root + '/api/quotes', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer classroom-seller',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        requestId: 'browser-second-quote-' + width,
        sourceSiteId: 'source-01',
        factoryFenPerTon: 390000,
        expiresAt: '2098-01-01T04:00:00.000Z',
      }),
    });
    assert.equal(secondQuote.status, 200);
    failRead = true;
    await goto('quotes');
    await btn('重新查价').waitFor();
    await screenshot('buyer-error');
    await click('重新查价');
    await chooseFirstQuote();
    assert.ok(new URL(page.url()).searchParams.get('quoteId'));
    const firstQuoteChoice = new URL(page.url()).searchParams.get('quoteId');
    await wait('可用余额不足');
    await screenshot('buyer-short');
    await field('deliveryAddressId').selectOption('address-02');
    await wait('本站暂无有效报价');
    assert.equal(new URL(page.url()).searchParams.get('deliveryAddressId'), 'address-02');
    assert.equal(new URL(page.url()).searchParams.get('quoteId'), null);
    assert.equal(await field('plannedTons').count(), 0);
    await field('deliveryAddressId').selectOption('address-01');
    await page.getByRole('button', { name: '选择报价', exact: true }).nth(1).waitFor();
    await chooseFirstQuote();
    await wait('可用余额不足');
    const paid = await fetch(root + '/api/deposits', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer classroom-ops',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        requestId: 'browser-P001-' + width,
        buyerId: 'buyer-01',
        paymentNo: 'P001',
        amountFen: 8000000,
      }),
    });
    assert.equal(paid.status, 200);
    await click('刷新余额');
    await wait('余额与采购资质已更新');
    assert(await btn('提交订单并冻结货款').isEnabled());
    // 刷新后的余额必须跨报价复用；旧实现换价后又回退到 0。
    await click('选择报价');
    await wait('还差 2,000.00');
    assert.notEqual(new URL(page.url()).searchParams.get('quoteId'), firstQuoteChoice);
    const secondPricing = await page
      .locator('form.purchase-stack .purchase-facts')
      .allTextContents();
    assert(secondPricing.some((text) => text.includes('80,000.00')));
    assert(secondPricing.some((text) => text.includes('82,000.00')));
    await click('选择报价');
    assert.equal(new URL(page.url()).searchParams.get('quoteId'), firstQuoteChoice);
    await field('plannedTons').fill('20.0001');
    assert(await btn('提交订单并冻结货款').isDisabled());
    await field('plannedTons').fill('20');
    await field('requiredArrivalAt').fill('2098-01-02T11:00');
    await wait('80,000.00');
    await btn('刷新余额').focus();
    await page.keyboard.press('Shift+Tab');
    assert(await btn('提交订单并冻结货款').evaluate((el) => el.matches(':focus-visible')));
    assert.equal(
      await btn('提交订单并冻结货款').evaluate((el) => getComputedStyle(el).outlineColor),
      'rgb(32, 86, 220)',
    );
    await screenshot('buyer-quote');
    assert.equal(await page.locator('.buyer .workspace .buyer-menu').count(), 1);
    assert.equal(
      (await page.locator('.buyer-menu a[aria-current="page"]').innerText()).trim(),
      '采购报价',
    );
    assert.equal(await page.locator('#buyer-identity').isVisible(), true);
    loseOrder = true;
    await click('提交订单并冻结货款');
    await wait('连接中断');
    await click('提交订单并冻结货款');
    await wait('下单成功');
    const no = (await page.locator('body').innerText()).match(/LNG[A-Z0-9]{8,}/)[0];
    console.log('ORDER', no);
    await screenshot('buyer-created');
    await goto('seller-orders');
    await wait(no);
    await page.locator('.tr-stat.is-active').filter({ hasText: '待我处理' }).waitFor();
    await wait('请核对采购量、到站时间和目的站');
    await screenshot('seller-dashboard');
    await click('接单');
    await click('开始配送');
    await btn('汇总提交').waitFor();
    assert(await btn('汇总提交').isDisabled());
    await screenshot('seller-dispatch');
    await goto('orders');
    await btn('复制订单号').first().waitFor();
    assert.match(await page.locator('.tr-step.is-current').innerText(), /履约中/);
    failUpload = true;
    await upload('19.9', 'unloadedTons', 'unloadingFile', '提交卸货资料');
    await page.waitForSelector('[name=unloadedTons]:enabled');
    assert.equal(await field('unloadedTons').inputValue(), '19.9');
    assert.equal(await field('unloadingFile').evaluate((el) => el.files.length), 1);
    await screenshot('buyer-upload-retry');
    await click('提交卸货资料');
    await wait('卸货资料已提交');
    await screenshot('buyer-unloading');
    await goto('seller-orders');
    await wait('19.900');
    await upload('20', 'loadedTons', 'loading', '上传装货磅单');
    await clickFilter('全部');
    await page.locator('.tr-stat.is-active').filter({ hasText: '全部' }).waitFor();
    assert.equal(new URL(page.url()).searchParams.get('filter'), 'all');
    await click('汇总提交');
    await state('待买家确认');
    await goto('orders');
    await btn('确认收货 · 第 1 版').waitFor();
    await field('reason').fill('请核对装货磅单');
    await click('退回补正');
    await state('待补正');
    await screenshot('buyer-return');
    await goto('seller-orders');
    await wait('请核对装货磅单');
    assert(await btn('补正重提').isDisabled());
    await wait('退回后尚未补正');
    await screenshot('seller-correction');
    await clickFilter('全部');
    await upload('20.5', 'loadedTons', 'loading', '更新装货磅单');
    await click('补正重提');
    await state('待买家确认');
    await goto('orders');
    await btn('确认收货 · 第 2 版').waitFor();
    await wait('82,000.00');
    await page.locator('details summary').first().click();
    await wait('请核对装货磅单');
    await screenshot('buyer-revisions');
    await page
      .getByRole('button', { name: /^查看原件/ })
      .first()
      .click();
    await page.waitForSelector('dialog img');
    await page.waitForFunction(() => document.querySelector('dialog img')?.naturalWidth > 0);
    await screenshot('buyer-original');
    await click('关闭');
    await click('确认收货 · 第 2 版');
    await state('待卖家确认');
    await screenshot('buyer-confirm');
    await goto('seller-orders');
    await click('最终确认');
    await page.getByRole('dialog', { name: '确认最终结算？' }).waitFor();
    await screenshot('seller-confirm-dialog');
    await click('确认扣款并完成');
    await clickFilter('待补款');
    await state('待补款');
    await wait('2,000.00');
    await screenshot('seller-short');
    await goto('orders');
    await wait('还需补款 2,000.00');
    assert.match(await page.locator('.tr-step.is-current').innerText(), /待补款/);
    const formula = await page.locator('.tr-formula').innerText();
    assert.match(formula, /80,000\.00/);
    assert.match(formula, /2,000\.00/);
    await screenshot('buyer-funds');
    await deposit('P002', '1000', no);
    await goto('orders');
    await wait('还需补款 1,000.00');
    await deposit('P003', '1000', no);
    await goto('orders');
    await wait('款项已足额');
    await goto('seller-orders');
    await click('再次确认结算');
    await page.getByRole('dialog', { name: '确认再次结算？' }).waitFor();
    await click('确认扣款并完成');
    await clickFilter('已完成');
    await state('已完成');
    await screenshot('seller-complete');
    await goto('orders');
    await page.locator('details.tr-history > summary').click();
    await state('已完成');
    await wait('82,000.00');
    await screenshot('buyer-complete');
    await goto('ops-ledger');
    await page.locator('form select').selectOption('orderNo');
    await page.locator('input[type=search]').fill(no);
    await click('查询');
    await wait('复算结果与装货净重');
    assert.equal(new URL(page.url()).searchParams.get('kind'), 'orderNo');
    assert.equal(new URL(page.url()).searchParams.get('q'), no);
    await btn('打印对账单').waitFor();
    await screenshot('ops-ledger');
    if (width === 390) {
      const cells = await page
        .locator('.tr-ledger .table-scroll td')
        .evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).display));
      assert.ok(cells.length > 0 && cells.every((display) => display === 'flex'));
      const typeWidth = await page
        .locator('.tr-ledger tbody tr')
        .first()
        .locator('td')
        .nth(2)
        .evaluate((node) => node.getBoundingClientRect().width);
      assert.ok(typeWidth > 80, '资金类型列宽度异常：' + typeWidth);
    }
    await page.locator('details summary').first().click();
    await wait('第 2 版 · 买家已确认');
    await wait('请核对装货磅单');
    await page
      .getByRole('button', { name: /^查看原件/ })
      .last()
      .click();
    await page.waitForSelector('dialog img');
    await click('关闭');
    await goto('profile');
    await page.locator('.balances').waitFor();
    await screenshot('buyer-profile');
    assert.deepEqual(await page.locator('.balances dd').allTextContents(), [
      '0.00',
      '0.00',
      '0.00',
    ]);
    await deposit('P004', '80000');
    await field('paymentNo').fill('P004');
    await field('amount').fill('80000');
    await click('登记到账');
    await wait('未重复入账');
    await screenshot('ops-P004-duplicate');
    await goto('quotes');
    await chooseFirstQuote();
    await field('requiredArrivalAt').fill('2098-01-02T11:00');
    await click('提交订单并冻结货款');
    await wait('下单成功');
    await goto('seller-orders');
    await page.locator('summary').filter({ hasText: '拒单' }).first().click();
    await field('reason').fill(' ');
    await click('确认拒单');
    assert(await field('reason').evaluate((el) => !el.validity.valid));
    await field('reason').fill('无可用运力');
    await click('确认拒单');
    await page.getByRole('dialog', { name: '确认拒单并关闭订单？' }).waitFor();
    await screenshot('seller-reject-dialog');
    await click('确认拒单并关闭');
    await clickFilter('已关闭');
    await page.locator('.tr-stat.is-active').filter({ hasText: '已关闭' }).waitFor();
    assert.equal(new URL(page.url()).searchParams.get('filter'), 'closed');
    await state('已关闭');
    await goto('orders');
    await page.locator('details.tr-history > summary').click();
    await wait('无可用运力');
    await wait('已解冻');
    await screenshot('buyer-closed');
    await goto('profile');
    await page.locator('.balances').waitFor();
    assert.deepEqual(await page.locator('.balances dd').allTextContents(), [
      '80,000.00',
      '80,000.00',
      '0.00',
    ]);
    await new Promise((ok, bad) => server.close((error) => (error ? bad(error) : ok())));
    server = createClassroomServer({ dbPath });
    await new Promise((ok, bad) => {
      server.once('error', bad);
      server.listen(0, '127.0.0.1', ok);
    });
    const restarted = 'http://127.0.0.1:' + server.address().port;
    const get = async (role, url) => {
      const response = await fetch(restarted + url, {
        headers: { Authorization: 'Bearer classroom-' + role },
      });
      assert.equal(response.status, 200, url);
      return response.json();
    };
    const entries = await get('ops', '/api/ledger?orderNo=' + no);
    assert.deepEqual(
      entries
        .filter((entry) => ['RESERVE', 'RELEASE', 'DEBIT'].includes(entry.type))
        .map((entry) => [entry.type, entry.amountFen])
        .sort(),
      [
        ['DEBIT', 8200000],
        ['RELEASE', 8200000],
        ['RESERVE', 8000000],
      ],
    );
    assert.equal(
      entries
        .filter((entry) => entry.type === 'SUPPLEMENT')
        .reduce((sum, e) => sum + e.amountFen, 0),
      200000,
    );
    const persisted = (await get('buyer', '/api/orders')).find((item) => item.orderNo === no);
    assert.deepEqual(
      [
        persisted.status,
        persisted.revision,
        persisted.evidence.length,
        persisted.settlementFen,
        persisted.reservedFen,
      ],
      ['COMPLETED', 2, 3, 8200000, 0],
    );
    assert.equal(persisted.history[0].reason, '请核对装货磅单');
    const closed = (await get('seller', '/api/orders')).find((item) => item.status === 'CLOSED');
    assert.equal(closed.reason, '无可用运力');
    assert.equal(closed.reservedFen, 0);
    const restartedAccount = (await get('buyer', '/api/bootstrap')).account;
    assert.deepEqual(
      [restartedAccount.totalFen, restartedAccount.reservedFen, restartedAccount.availableFen],
      [8000000, 0, 8000000],
    );
    console.log('RESTART CHECK', width, no, 'COMPLETED', closed.orderNo, 'CLOSED');
    assert.deepEqual(errors, []);
    console.log('PASS', width, no);
  } catch (e) {
    console.log('FAIL', e, await page.locator('body').innerText());
    await screenshot('failed');
    throw e;
  } finally {
    await page.close();
    if (server.listening) await new Promise((ok) => server.close(ok));
    fs.rmSync(directory, { recursive: true, force: true });
  }
}
(async () => {
  const b = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || 'msedge' });
  console.log('Edge', b.version());
  try {
    for (const width of [1366, 390]) await run(b, width);
  } finally {
    await b.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
