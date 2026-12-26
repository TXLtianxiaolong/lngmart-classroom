/* global document */
import { createClassroomServer } from '../server/index.js';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import assert from 'node:assert/strict';
const { chromium } = createRequire(import.meta.url)(
  process.env.PLAYWRIGHT_MODULE_PATH || 'playwright',
);
const width = Number(process.env.BROWSER_WIDTH || 1440);
const folder =
  'output/trade-recovery/' + new Date().toISOString().replaceAll(/[:.]/g, '-') + '-' + width + '/';
await mkdir(folder, { recursive: true });
const browser = await chromium.launch({
  executablePath: process.env.BROWSER_EXECUTABLE,
  headless: true,
});
const server = createClassroomServer({ dbPath: ':memory:', geocode: { photonUrl: 'off' } });
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const url = 'http://127.0.0.1:' + server.address().port;
const result = { browser: browser.version(), width, errors: [], checks: [] };
async function api(role, path, body) {
  const res = await fetch(url + '/api/' + path, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer classroom-' + role, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  assert.ok(res.ok, JSON.stringify(data));
  return data;
}
async function open(path) {
  const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 1000 } });
  page.setDefaultTimeout(17000);
  page.on('pageerror', (e) => result.errors.push(e.message));
  await page.goto(url + path);
  return page;
}
const btn = (p, name) => p.getByRole('button', { name, exact: true });
const see = (p, text) => p.getByText(text).first().waitFor();
async function capture(p, name) {
  assert.ok(
    await p.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
    ),
    name,
  );
  await p.screenshot({ path: folder + name + '.png', fullPage: true });
  result.checks.push(name);
  console.log(name);
}
const ledger = () => api('ops', 'ledger');
const state = async () => {
  const { entries, accounts } = await ledger();
  return [(await api('buyer', 'orders')).orders.length, entries.length, accounts[0].reservedFen];
};
try {
  await api('seller', 'quotes', {
    sourceSiteId: 'source-01',
    factoryPriceYuanPerTon: '3800',
    validUntil: '2099-12-30T12:00+08:00',
  });
  const list = await open('/?page=seller-orders');
  await see(list, '暂无待处理订单');
  const p = await open('/buyer/?page=quotes');
  async function fill(tons) {
    await btn(p, '选择此报价').first().click();
    await p.locator('[name=quantityTons]').fill(tons);
    await p.locator('[name=requestedArrivalAt]').fill('2026-12-29T13:00');
  }
  await fill('999');
  await btn(p, '确认采购并冻结货款').click();
  await see(p, '尚缺 3,996,000.00 元');
  assert.equal(await p.getByText('上一笔下单结果待核对').isVisible(), false);
  await p.locator('[name=quantityTons]').fill('0.005');
  await see(p, '预计货款 20.00 元');
  assert.doesNotMatch(await p.locator('body').innerText(), /尚缺|结果待核对/);
  await capture(p, 'reject-reset');
  const ops = await open('/?page=ops-deposits');
  await ops.locator('[name=buyerId]').selectOption('buyer-01');
  await ops.locator('[name=paymentReference]').fill('FIRST');
  await ops.locator('[name=amountYuan]').fill('20000');
  const credit = btn(ops, '确认已核实并登记');
  await credit.click();
  await see(ops, '首次登记成功');
  await credit.click();
  await see(ops, '未重复入账');
  await capture(ops, 'repeated-deposit');
  await see(p, '20,000.00 元（');
  await capture(p, 'balance-updated');
  const requests = [];
  p.on('request', (q) => {
    if (q.method() === 'POST' && q.url() === url + '/api/orders')
      requests.push(q.postDataJSON().requestId);
  });
  for (const mode of ['response-lost', 'request-lost']) {
    await p.goto(url + '/buyer/?page=quotes');
    await fill(mode === 'response-lost' ? '2' : '3');
    await p.route(
      '**/api/orders',
      async (route) => {
        if (mode === 'response-lost') {
          const r = await route.fetch();
          assert.equal(r.status(), 201);
        }
        await route.abort('failed');
      },
      { times: 1 },
    );
    await btn(p, '确认采购并冻结货款').click();
    await see(p, '无法连接课堂服务');
    await p.reload();
    const recover = btn(p, '使用原请求核对订单');
    await recover.waitFor();
    const before = await state();
    const n = requests.length;
    if (mode === 'request-lost') {
      await p.route('**/api/orders?requestId=*', (route) => route.abort('failed'), { times: 1 });
      await recover.click();
      await see(p, '无法连接课堂服务');
      assert.equal(await btn(p, '确认重新下单并冻结货款').isVisible(), false);
    }
    await recover.click();
    if (mode === 'request-lost') {
      await see(p, '暂未查到原订单');
      await see(p, '12,000.00 元');
      await see(p, '3 吨');
      await see(p, '2026-12-29 13:00');
      await capture(p, 'read-only-missing');
      assert.deepEqual(await state(), before);
      assert.equal(requests.length, n);
      await btn(p, '确认重新下单并冻结货款').click();
    }
    await p.waitForURL(/page=orders&id=/);
    await see(p, '待接单');
    await capture(p, mode);
    if (mode === 'response-lost') {
      assert.deepEqual(await state(), before);
      assert.equal(requests.length, n);
    } else {
      assert.equal(requests.at(-1), requests.at(-2));
      assert.deepEqual(await state(), [2, 3, 2000000]);
    }
  }
  const { orders } = await api('buyer', 'orders');
  const id = orders.find((o) => o.quantityKg === 3000).id;
  const base = 'orders/' + id;
  await api('seller', base + '/accept', {});
  await api('seller', base + '/start-delivery', {});
  const detail = '/?page=seller-orders&id=' + id;
  const a = await open(detail);
  const img = await p.screenshot();
  for (const kind of ['loading', 'unloading'])
    await a
      .locator('[name=' + kind + ']')
      .setInputFiles({ name: kind + '.png', mimeType: 'image/png', buffer: img });
  await btn(a, '上传所选文件').first().click();
  await btn(a, '查看 loading.png').waitFor();
  assert.equal(await a.locator('[name=unloading]').evaluate((el) => el.files.length), 1);
  await capture(a, 'file-preserved');
  await btn(a, '上传所选文件').last().click();
  await btn(a, '查看 unloading.png').waitFor();
  const b = await open(detail);
  await btn(b, '查看 unloading.png').waitFor();
  async function weigh(page, val) {
    await page.locator('[name=loadedTons]').fill(val);
    await page.locator('[name=unloadedTons]').fill('3.000');
    await btn(page, '按合同填入结算量').click();
  }
  await weigh(a, '3.100');
  await a.locator('[name=lockAcknowledged]').check();
  await a.route(
    '**/submit-fulfillment',
    async (route) => {
      assert.equal((await api('seller', base)).order.loadedKg, 3100);
      await b.reload();
      await weigh(b, '3.900');
      await btn(b, '保存履约草稿').click();
      await see(b, '草稿已保存');
      await route.continue();
    },
    { times: 1 },
  );
  const lock = a.waitForResponse((r) => r.url().endsWith('/submit-fulfillment'));
  await btn(a, '提交并锁定交货资料').click();
  assert.equal((await lock).status(), 409);
  await see(a, '交货资料版本已变化');
  assert.equal((await api('buyer', base)).order.loadedKg, null);
  assert.equal((await api('seller', base)).order.loadedKg, 3900);
  await capture(a, 'stale-draft');
  await btn(a, '重新读取最新资料并核对').click();

  await a.waitForFunction(() => document.querySelector('[name=loadedTons]')?.value === '3.900');
  assert.equal(await a.locator('[name=lockAcknowledged]').isChecked(), false);
  await weigh(a, '3.100');
  await a.locator('[name=lockAcknowledged]').check();
  await btn(a, '提交并锁定交货资料').click();
  await see(a, '待买家确认');
  assert.equal((await api('buyer', base)).order.settlementFen, 1240000);
  await api('buyer', base + '/buyer-confirm', {});
  await a.reload();
  await see(a, '本单资金缺口 400.00 元');
  await a.locator('[name=confirmed]').check();
  await btn(a, '最终确认并扣款').click();
  await see(a, '尚缺 400.00 元');
  await capture(a, 'shortfall');
  await api('ops', 'deposits', {
    buyerId: 'buyer-01',
    paymentReference: 'TOPUP',
    amountYuan: '400',
  });
  await see(a, '本单资金缺口 0.00 元');
  assert.equal((await api('buyer', base)).order.status, 'AWAITING_SELLER_CONFIRMATION');
  assert.doesNotMatch(await a.locator('body').innerText(), /尚缺 400/);
  assert.equal(await a.locator('[name=confirmed]').isChecked(), false);
  await capture(a, 'topup-no-debit');
  await a.locator('[name=confirmed]').check();
  await btn(a, '最终确认并扣款').click();
  await see(a, '本单已完成');
  await see(list, '12,400.00 元');
  await capture(list, 'actual-debit');
  assert.deepEqual(await state(), [2, 5, 800000]);
  await list.route('**/api/orders', (route) => route.abort('failed'), { times: 1 });
  await see(list, '刷新失败，保留上次结果');
  await see(list, '12,400.00 元');
  await capture(list, 'list-retry');
  await see(list, '每 10 秒自动刷新');
  assert.deepEqual(result.errors, []);
  result.passed = true;
  console.log('PASS', folder);
} finally {
  await writeFile(folder + 'results.json', JSON.stringify(result, null, 2));
  await browser.close();
  server.close();
}
