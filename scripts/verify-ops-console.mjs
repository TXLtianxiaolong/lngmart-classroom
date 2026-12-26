// 运营后台浏览器验收（add-ops-console-trading）：Playwright(msedge) 桌面 + 390px。
// 造数走同源 API（到账→报价→下单→接单→报备→配送→装卸→提交→异议/确认），
// 页面操作用真实点击；截图存 docs/verification/add-ops-console-trading/。
// 课堂基准：到账 80,000 → 冻结 80,000 → 按装 DEDUCT 80,000 后三值全 0、I1/I2/I3 通过。
// 对账差额标红用例：以外部 SQLite 连接临时改账户 total_fen 构造差额（仅验证造数，随后复原）。
import { Buffer } from 'node:buffer';
import console from 'node:console';
import process from 'node:process';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { withServer, launchBrowser, capture } from './ui-verify.js';

/* global document, fetch -- document 供浏览器内回调；fetch 为 Node 全局（上传凭证读回核对） */

const dir = 'docs/verification/add-ops-console-trading';
const results = [];
const shots = [];

function check(ok, label) {
  results.push({ label, ok: Boolean(ok) });
  if (!ok) throw new Error('验收失败：' + label);
  console.log('PASS ' + label);
}

async function shoot(page, name) {
  await page.waitForTimeout(900); // 等 entrance 级联与 countUp 稳定后再截图
  shots.push(...(await capture(page, dir, name)));
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.waitForTimeout(120);
}

async function waitText(page, text) {
  await page.waitForFunction((t) => document.body.innerText.includes(t), text, { timeout: 20000 });
}

const iso = (hours) => new Date(Date.now() + hours * 3600_000).toISOString();
const now = () => new Date().toISOString();
let seq = 0;
const rid = () => 'ops-verify-' + ++seq + '-' + Date.now();

async function expectApi(result, label, status = 200) {
  check(
    result.status === status || (status === 201 && result.status === 200),
    label + '（HTTP ' + result.status + '）',
  );
  return result.data;
}

async function deposit(api, ref, amountFen) {
  const body = {
    buyerId: 'buyer-01',
    paymentRef: ref,
    amountFen,
    receiptRef: 'receipt-' + ref,
    note: '运营后台验收造数',
  };
  let result = await api('ops', 'POST', '/api/deposits', body);
  if (result.status === 200 && result.data?.requiresConfirmation)
    result = await api('ops', 'POST', '/api/deposits', { ...body, confirmDuplicate: true });
  return expectApi(result, '运营到账 ' + ref, 201);
}

async function placeOrder(api, quoteId, extra = {}) {
  const data = await expectApi(
    await api('buyer', 'POST', '/api/orders', {
      requestId: rid(),
      quoteId,
      deliveryAddressId: 'address-01',
      quantityKg: 20000,
      requiredArrivalAt: iso(6),
      pickupMode: 'DELIVERY',
      ...extra,
    }),
    '买家下单',
    201,
  );
  return data.order;
}

async function fulfillToLoaded(api, id, { before = 15500, after = 35500 } = {}) {
  await expectApi(await api('seller', 'POST', '/api/orders/' + id + '/accept'), '接单 ' + id);
  await expectApi(
    await api('seller', 'POST', '/api/orders/' + id + '/vehicle', {
      vehiclePlate: '苏A30003',
      driverName: '李师傅',
      driverPhone: '13900000000',
    }),
    '报备 ' + id,
    201,
  );
  await expectApi(await api('seller', 'POST', '/api/orders/' + id + '/dispatch'), '开始配送 ' + id);
  return expectApi(
    await api('seller', 'POST', '/api/orders/' + id + '/load', {
      loadBeforeKg: before,
      loadAfterKg: after,
      loadTicketNo: 'BD-' + id.slice(-6),
      loadTicketPhotoRef: 'photos/load-' + id.slice(-6) + '.jpg',
      loadedAt: now(),
      sealNo: 'QF-0001',
      sealPhotoRef: 'photos/seal-' + id.slice(-6) + '.jpg',
    }),
    '装货 ' + id,
  );
}

async function unload(api, id, { before = 35500, after = 15600 } = {}) {
  return expectApi(
    await api('buyer', 'POST', '/api/orders/' + id + '/unload', {
      unloadBeforeKg: before,
      unloadAfterKg: after,
      unloadTicketNo: 'BX-' + id.slice(-6),
      unloadTicketPhotoRef: 'photos/unload-' + id.slice(-6) + '.jpg',
      unloadedAt: now(),
      unloadSealNo: 'QF-0001',
      sealCheck: 'OK',
      sealCheckPhotoRef: null,
      sealCheckNote: null,
    }),
    '买家卸货 ' + id,
  );
}

async function submitSettlement(api, id, settlementKg) {
  return expectApi(
    await api('seller', 'POST', '/api/orders/' + id + '/fulfillment', { settlementKg }),
    '提交结算量 ' + id,
  );
}

async function accountValues(api) {
  const { accounts } = await expectApi(await api('ops', 'GET', '/api/accounts'), '账户三值回读');
  return accounts.find((account) => account.buyerId === 'buyer-01');
}

async function fillDepositForm(page, ref, yuan) {
  await page.locator('.seller-form select[name="buyerId"]').selectOption('buyer-01');
  await page.locator('.seller-form input[name="paymentRef"]').fill(ref);
  await page.locator('.seller-form input[name="amountYuan"]').fill(yuan);
}

async function submitDeposit(page) {
  await page.getByRole('button', { name: '登记到账', exact: true }).click();
}

// 简易 CSV 解析（含引号转义），用于导出与页面/API 同源一致性比对。
function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  const src = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r') {
      // skip
    } else if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

function adjustTotalFen(dbPath, deltaFen) {
  const db = new DatabaseSync(dbPath);
  db.exec('UPDATE accounts SET total_fen = total_fen + (' + deltaFen + ") WHERE id = 'account-01'");
  db.close();
}

const dbPath = join(tmpdir(), 'ops-console-verify-' + Date.now() + '.db');
const browser = await launchBrowser();
const page = await browser.newPage();
await page.setViewportSize({ width: 1280, height: 900 });
await mkdir(dir, { recursive: true });

try {
  await withServer(
    async ({ origin, api }) => {
      // ---------- 1.1 登记表单 + 空态 + 校验 ----------
      await page.goto(origin + '/?page=ops-deposits', { waitUntil: 'networkidle' });
      await waitText(page, '暂无到账登记');
      await shoot(page, 'ops-deposits-empty');

      await submitDeposit(page);
      await waitText(page, '请选择买家企业');
      await fillDepositForm(page, 'PAY-V-001', '0');
      await submitDeposit(page);
      await waitText(page, '必须大于 0 元');
      await shoot(page, 'ops-deposits-validation');

      // Tab 可达性：企业 → 付款单号
      await page.locator('.seller-form select[name="buyerId"]').focus();
      await page.keyboard.press('Tab');
      check(
        await page.evaluate(() => document.activeElement?.name === 'paymentRef'),
        'Tab 键可达登记表单操作项',
      );

      // 登记 80,000 元 → 三端一致（运营账户 / 到账结果 / 买家 bootstrap）
      await fillDepositForm(page, 'PAY-V-001', '80000');
      await submitDeposit(page);
      await waitText(page, '登记成功');
      await waitText(page, '80,000.00');
      const opsAccount = await accountValues(api);
      check(
        opsAccount.totalFen === 8_000_000 && opsAccount.availableFen === 8_000_000,
        '登记 80,000 元后运营账户 total=available=8,000,000 分',
      );
      const buyerBootstrap = await expectApi(
        await api('buyer', 'GET', '/api/bootstrap'),
        '买家 bootstrap',
      );
      check(
        buyerBootstrap.account.totalFen === 8_000_000 &&
          buyerBootstrap.account.availableFen === 8_000_000,
        '买家端余额与运营端一致（三端同源）',
      );
      await shoot(page, 'ops-deposits-registered');
      await page.goto(origin + '/buyer/?page=profile', { waitUntil: 'networkidle' });
      await waitText(page, '80,000.00');
      await shoot(page, 'buyer-profile-consistency');
      await page.goto(origin + '/?page=ops-deposits', { waitUntil: 'networkidle' });
      await waitText(page, 'PAY-V-001');
      check(true, '最近登记列表刷新读回（SQLite 持久化）');

      // 幂等重放：同单号同金额只入账一次
      await fillDepositForm(page, 'PAY-V-001', '80000');
      await submitDeposit(page);
      await waitText(page, '幂等重放');
      const replayLedger = await expectApi(
        await api('ops', 'GET', '/api/ledger?paymentRef=PAY-V-001'),
        '按单号查流水',
      );
      check(replayLedger.entries.length === 1, '同单号重复提交只一条 DEPOSIT 流水');
      await shoot(page, 'ops-deposits-replay');

      // 同单号改金额 → 409 原金额提示
      await fillDepositForm(page, 'PAY-V-001', '80001');
      await submitDeposit(page);
      await waitText(page, '该单号已登记为 80000 元');
      await shoot(page, 'ops-deposits-conflict');

      // ---------- 1.2 疑似重复警示：取消不写入 / 确认放行 ----------
      await fillDepositForm(page, 'PAY-V-002', '80000');
      await submitDeposit(page);
      await waitText(page, '疑似重复到账警示');
      await waitText(page, '10 分钟内已有同企业同金额到账');
      await shoot(page, 'ops-deposits-duplicate-dialog');
      await page.getByRole('button', { name: '取消', exact: true }).click();
      await waitText(page, '已取消登记');
      const cancelled = await api('ops', 'GET', '/api/deposits?paymentRef=PAY-V-002');
      check(cancelled.status === 404, '取消疑似重复后未写入任何数据');
      await shoot(page, 'ops-deposits-duplicate-cancelled');
      await submitDeposit(page);
      await waitText(page, '疑似重复到账警示');
      await page.getByRole('button', { name: '确认是不同笔，继续入账' }).click();
      await waitText(page, '登记成功');
      const afterDuplicate = await accountValues(api);
      check(afterDuplicate.totalFen === 16_000_000, '确认疑似重复后放行入账（16,000,000 分）');
      await shoot(page, 'ops-deposits-duplicate-confirmed');

      // 按单号查回 + 该单流水
      await page.locator('input[name="lookupPaymentRef"]').fill('PAY-V-001');
      await page.getByRole('button', { name: '按单号查回', exact: true }).click();
      await waitText(page, '到账记录 · PAY-V-001');
      await page.getByRole('button', { name: '查看该单流水（DEPOSIT/REVERSAL）' }).click();
      await waitText(page, '付款单号 PAY-V-001 的流水');
      await shoot(page, 'ops-deposits-lookup');

      // 冲正：理由必填 + 原单金额与可用余额展示 + 余额复原 + 原流水保留
      await page.getByRole('button', { name: '冲正到账 PAY-V-002' }).click();
      await waitText(page, '冲正到账 · PAY-V-002');
      await waitText(page, '原单金额（元）');
      await waitText(page, '当前可用余额（元）');
      await shoot(page, 'ops-deposits-reverse-dialog');
      await page.getByRole('button', { name: '确认冲正' }).click();
      await waitText(page, '请填写理由后再提交');
      await shoot(page, 'ops-deposits-reverse-reason');
      await page.locator('dialog textarea[name="reason"]').fill('误登重复到账，红字冲正。');
      await page.getByRole('button', { name: '确认冲正' }).click();
      await waitText(page, '冲正完成：余额已复原');
      const afterReverse = await accountValues(api);
      check(afterReverse.totalFen === 8_000_000, '冲正后总余额复原 8,000,000 分');
      const reverseLedger = await expectApi(
        await api('ops', 'GET', '/api/ledger?paymentRef=PAY-V-002'),
        '冲正关联流水',
      );
      check(
        reverseLedger.entries.length === 2 &&
          reverseLedger.entries[0].type === 'DEPOSIT' &&
          reverseLedger.entries[1].type === 'REVERSAL',
        '原 DEPOSIT 流水保留、REVERSAL 流水成对可查',
      );
      await shoot(page, 'ops-deposits-reversed');

      // ---------- 2.1 停用/恢复 + 存量可完结（先造 O1 冻结） ----------
      const quote = await expectApi(
        await api('seller', 'POST', '/api/quotes', {
          requestId: rid(),
          sourceSiteId: 'source-01',
          exWorksFenPerTon: 380000,
          supplyKg: 140000,
          pickupModes: 'BOTH',
          expiresAt: iso(48),
          deliverBy: iso(24),
        }),
        '卖家发布报价',
        201,
      );
      const q1 = quote.quote ?? quote;
      const o1 = await placeOrder(api, q1.id);
      const afterFreeze = await accountValues(api);
      check(
        afterFreeze.reservedFen === 8_000_000 && afterFreeze.availableFen === 0,
        '下单 20 吨 × 4,000 元/吨冻结 8,000,000 分、可用 0',
      );

      // 冲正可用不足：可用 0 < 原单 80,000 元
      await page.goto(origin + '/?page=ops-deposits', { waitUntil: 'networkidle' });
      await page.getByRole('button', { name: '冲正到账 PAY-V-001' }).click();
      await waitText(page, '当前可用余额小于原单金额');
      await page.locator('dialog textarea[name="reason"]').fill('尝试冲正已冻结资金。');
      await page.getByRole('button', { name: '确认冲正' }).click();
      await waitText(page, '不足冲正');
      await shoot(page, 'ops-deposits-reverse-insufficient');
      await page.getByRole('button', { name: '取消', exact: true }).click();

      // 停用（理由弹窗 + 空理由拦截）
      await page.goto(origin + '/?page=ops-accounts', { waitUntil: 'networkidle' });
      await waitText(page, '账户明细');
      await shoot(page, 'ops-accounts-list');

      // UX 重做：安心条（人话标题 + 小字上下文，公式术语下沉明细表）
      await waitText(page, '账实相符 · 对账通过');
      await waitText(page, '笔流水已逐笔重放');
      await waitText(page, '最后对账');
      const assureText = await page.locator('.ops-assure').innerText();
      check(!/I1|I2|I3/.test(assureText), '安心条不含 I1/I2/I3 公式术语');
      check(
        !/0\.00/.test(assureText.split('\n')[0]),
        '安心条标题不摆大号金额（金额只在小字上下文）',
      );
      await waitText(page, '需要关注');
      check(
        (await page.locator('.ops-att').count()) === 3,
        '「需要关注」三张异常卡（停滞/争议/差额）',
      );
      check(
        (await page.locator('.ops-att[data-attention="diffs"] .av').innerText()) === '0',
        '差额异常卡为 0（账实一致）',
      );
      await shoot(page, 'ops-accounts-assurance');
      await page.getByRole('button', { name: '停用课堂买家 A 账户' }).click();
      await waitText(page, '停用账户 · 课堂买家 A');
      await page.getByRole('button', { name: '确认停用' }).click();
      await waitText(page, '请填写理由后再提交');
      await page.locator('dialog textarea[name="reason"]').fill('课堂演示：风控临时停用。');
      await shoot(page, 'ops-accounts-disable-dialog');
      await page.getByRole('button', { name: '确认停用' }).click();
      await waitText(page, '账户已停用');
      await waitText(page, '账户事件（审计留痕）');
      await shoot(page, 'ops-accounts-disabled');

      // 停用后：新到账被拒（页面联测）+ 新单被拒（API）
      await page.goto(origin + '/?page=ops-deposits', { waitUntil: 'networkidle' });
      await fillDepositForm(page, 'PAY-V-DIS', '100');
      await submitDeposit(page);
      await waitText(page, '账户已停用，不能登记到账');
      await shoot(page, 'ops-accounts-disabled-deposit-rejected');
      const blockedOrder = await api('buyer', 'POST', '/api/orders', {
        requestId: rid(),
        quoteId: q1.id,
        deliveryAddressId: 'address-01',
        quantityKg: 10000,
        requiredArrivalAt: iso(6),
        pickupMode: 'DELIVERY',
      });
      check(
        blockedOrder.status === 409 && blockedOrder.data.error.code === 'ACCOUNT_DISABLED',
        '停用后新下单被拒 409 ACCOUNT_DISABLED',
      );

      // 存量订单 O1 在停用期间可完结（课堂基准：按装 DEDUCT 80,000 后三值全 0）
      await fulfillToLoaded(api, o1.id);
      await unload(api, o1.id);
      await submitSettlement(api, o1.id, 20000);
      await expectApi(
        await api('buyer', 'POST', '/api/orders/' + o1.id + '/confirm-receipt'),
        '买家确认收货 O1',
      );
      const o1Settled = await expectApi(
        await api('seller', 'POST', '/api/orders/' + o1.id + '/confirm-settlement'),
        '卖家最终确认 O1（账户停用期间存量可完结）',
      );
      check(
        o1Settled.order.status === 'COMPLETED' && o1Settled.settlement.settledFen === 8_000_000,
        '停用期间存量订单完结：DEDUCT 8,000,000 分',
      );
      const zeroAccount = await accountValues(api);
      check(
        zeroAccount.totalFen === 0 &&
          zeroAccount.reservedFen === 0 &&
          zeroAccount.availableFen === 0,
        '课堂基准：按装结算后三值全 0',
      );

      // 恢复
      await page.goto(origin + '/?page=ops-accounts', { waitUntil: 'networkidle' });
      await page.getByRole('button', { name: '恢复课堂买家 A 账户' }).click();
      await waitText(page, '恢复账户 · 课堂买家 A');
      await page.locator('dialog textarea[name="reason"]').fill('风控解除，恢复账户。');
      await page.getByRole('button', { name: '确认恢复' }).click();
      await waitText(page, '账户已恢复');
      await shoot(page, 'ops-accounts-enabled');

      // ---------- 2.2 对账面板：全流程后三值全 0、I1/I2/I3 通过 ----------
      await page.locator('select[name="reconBuyer"]').selectOption('buyer-01');
      await page.getByRole('button', { name: '读取对账' }).click();
      await waitText(page, '对账通过');
      await waitText(page, '流水重放');
      const recon = await expectApi(
        await api('ops', 'GET', '/api/reconciliation?buyerId=buyer-01'),
        '对账校验回读',
      );
      check(
        recon.checks.I1.pass && recon.checks.I2.pass && recon.checks.I3.pass && recon.replay.pass,
        'I1/I2/I3 与流水重放全部通过',
      );
      await shoot(page, 'ops-accounts-reconciliation');

      // 构造差额 → 对应项标红（外部连接临时 +100 元，随后复原）
      adjustTotalFen(dbPath, 10000);
      await page.getByRole('button', { name: '读取对账' }).click();
      await waitText(page, '账实不一致');
      await waitText(page, '账实不符 · 需要处理');
      await waitText(page, '总余额与流水重算相差 100.00 元');
      check((await page.locator('.ops-assure.bad').count()) === 1, '差额时安心条转红「账实不符」');
      check(
        (await page.locator('.ops-att.bad[data-attention="diffs"]').count()) === 1,
        '差额异常卡标红、点击可定位明细',
      );
      const reconBad = await expectApi(
        await api('ops', 'GET', '/api/reconciliation?buyerId=buyer-01'),
        '构造差额对账',
      );
      check(
        reconBad.checks.I1.differenceFen === 10000 && !reconBad.checks.I1.pass,
        '构造差额后 I1 差额 100 元、校验不通过',
      );
      check(
        (await page.locator('.ops-diff-bad').count()) > 0,
        '差额非 0 项页面标红（ops-diff-bad）',
      );
      await shoot(page, 'ops-accounts-reconciliation-mismatch');
      adjustTotalFen(dbPath, -10000);
      await page.getByRole('button', { name: '读取对账' }).click();
      await waitText(page, '对账通过');
      await waitText(page, '账实相符 · 对账通过');
      check(true, '复原差额后对账恢复通过、安心条回绿');

      // CSV 导出与页面/API 同源一致
      const [csvDownload] = await Promise.all([
        page.waitForEvent('download'),
        page.getByRole('button', { name: '导出流水 CSV（与页面同源）' }).click(),
      ]);
      const csvPath = join(dir, 'ledger-export-buyer-01.csv');
      await csvDownload.saveAs(csvPath);
      const csvRows = parseCsv(await readFile(csvPath, 'utf8'));
      const buyerLedger = await expectApi(
        await api('ops', 'GET', '/api/ledger?buyerId=buyer-01'),
        '企业流水回读',
      );
      check(csvRows.length - 1 === buyerLedger.entries.length, 'CSV 行数与流水条数一致');
      const header = csvRows[0];
      const typeIndex = header.indexOf('type');
      const amountIndex = header.indexOf('amountFen');
      const balanceIndex = header.indexOf('balanceAfterFen');
      check(
        buyerLedger.entries.every(
          (entry, index) =>
            csvRows[index + 1][typeIndex] === entry.type &&
            Number(csvRows[index + 1][amountIndex]) === entry.amountFen &&
            Number(csvRows[index + 1][balanceIndex]) === entry.balanceAfterFen,
        ),
        'CSV 内容与 API/页面数据一致（类型/金额/余额快照）',
      );

      // ---------- 3.1 流水查询：按订单 / 付款单号 / 企业 ----------
      await page.goto(origin + '/?page=ops-ledger', { waitUntil: 'networkidle' });
      await waitText(page, '流水查询');
      await waitText(page, '当前没有争议中的订单');
      await waitText(page, '当前没有停滞订单');
      await shoot(page, 'ops-ledger-initial');

      await page.locator('select[name="dimension"]').selectOption('orderId');
      await page.locator('select[name="orderId"]').selectOption(o1.id);
      await page.getByRole('button', { name: '查询流水' }).click();
      await waitText(page, '流水明细');
      await waitText(page, '冻结 FREEZE');
      await waitText(page, '扣款 DEDUCT');
      const o1Ledger = await expectApi(
        await api('ops', 'GET', '/api/ledger?orderId=' + o1.id),
        '按订单查流水',
      );
      check(
        o1Ledger.entries.length === 2 &&
          o1Ledger.entries[0].type === 'FREEZE' &&
          o1Ledger.entries[1].type === 'DEDUCT',
        '按订单号查回一 FREEZE 一 DEDUCT 及余额快照',
      );
      await shoot(page, 'ops-ledger-order');

      await page.locator('select[name="dimension"]').selectOption('paymentRef');
      await page.locator('input[name="paymentRef"]').fill('PAY-V-002');
      await page.getByRole('button', { name: '查询流水' }).click();
      await waitText(page, '冲正 REVERSAL');
      await waitText(page, '到账 DEPOSIT');
      await shoot(page, 'ops-ledger-payment-ref');

      await page.locator('select[name="dimension"]').selectOption('buyerId');
      await page.locator('select[name="buyerId"]').selectOption('buyer-01');
      await page.getByRole('button', { name: '查询流水' }).click();
      await waitText(page, '流水明细');
      const rowCount = await page.locator('.ops-ledger-table tbody tr').count();
      check(rowCount === buyerLedger.entries.length, '企业维度流水条数与 API 一致');
      const [ledgerDownload] = await Promise.all([
        page.waitForEvent('download'),
        page.getByRole('button', { name: '导出 CSV（与页面同源）' }).click(),
      ]);
      const ledgerCsvPath = join(dir, 'ledger-page-export.csv');
      await ledgerDownload.saveAs(ledgerCsvPath);
      const ledgerCsv = parseCsv(await readFile(ledgerCsvPath, 'utf8'));
      check(ledgerCsv.length - 1 === rowCount, '流水页导出 CSV 与页面行数一致');
      await shoot(page, 'ops-ledger-buyer');

      // ---------- 3.2 裁决工作台：ADJUST 区间 / 类别必填 / 版本引用 ----------
      await deposit(api, 'PAY-V-003', 8_000_000);
      const o2 = await placeOrder(api, q1.id);
      await fulfillToLoaded(api, o2.id);
      await unload(api, o2.id);
      await submitSettlement(api, o2.id, 20000);
      await expectApi(
        await api('buyer', 'POST', '/api/orders/' + o2.id + '/dispute', {
          category: 'WEIGHT',
          reason: '实收 19.9 吨少于实装 20 吨，超出允差，申请复核。',
          evidenceKind: '卸货磅单照片',
          evidenceRef: 'photos/unload-o2.jpg',
          evidenceNote: '到站复磅记录',
        }),
        '买家发起异议 O2',
        201,
      );
      await expectApi(
        await api('seller', 'POST', '/api/orders/' + o2.id + '/dispute-evidence', {
          kind: '装货磅单照片',
          ref: 'photos/load-o2.jpg',
          note: '装港磅单与铅封照片齐全。',
        }),
        '卖家补证 O2',
      );

      await page.goto(origin + '/?page=ops-ledger', { waitUntil: 'networkidle' });
      await waitText(page, o2.orderNo);
      await page.getByRole('button', { name: '裁决订单 ' + o2.orderNo }).click();
      await waitText(page, '争议详情与双方证据');
      await waitText(page, '买家证据');
      await waitText(page, '卖家证据');
      await waitText(page, '默认结算量（吨，合同口径，只读）');
      await shoot(page, 'ops-ledger-workbench');

      await page.locator('select[name="resolution"]').selectOption('ADJUST');
      await waitText(page, '[19.9, 20] 吨');
      await shoot(page, 'ops-ledger-adjust-hint');
      await page.locator('input[name="adjustTons"]').fill('19.8');
      await page.getByRole('button', { name: '提交裁决' }).click();
      await waitText(page, '区间内');
      await shoot(page, 'ops-ledger-adjust-range');

      await page.locator('input[name="adjustTons"]').fill('19.95');
      await page.getByRole('button', { name: '提交裁决' }).click();
      await waitText(page, '必须选择理由类别');
      await shoot(page, 'ops-ledger-adjust-category');

      await page.locator('select[name="reasonCategory"]').selectOption('TICKET_ERROR');
      await page.getByRole('button', { name: '提交裁决' }).click();
      await waitText(page, '必须附凭证引用');

      // 真实上传：文件选择 → POST /api/uploads → ref 自动填入凭证引用
      const pngBytes = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        'base64',
      );
      await page.locator('.ops-upload input[type="file"]').setInputFiles({
        name: 'arbitration-o2.png',
        mimeType: 'image/png',
        buffer: pngBytes,
      });
      await page.waitForFunction(
        () => document.querySelector('input[name="evidenceRef"]')?.value.startsWith('/uploads/'),
        undefined,
        { timeout: 20000 },
      );
      const uploadedRef = await page.locator('input[name="evidenceRef"]').inputValue();
      const uploadedImage = await fetch(origin + uploadedRef);
      check(uploadedImage.status === 200, '上传凭证可经 GET /uploads/<file> 读回（真实落盘）');
      check((await page.locator('.lv-thumb img').count()) === 1, '上传后凭证缩略图可见');
      await shoot(page, 'ops-ledger-evidence-upload');
      await page
        .locator('textarea[name="resolutionNote"]')
        .fill('复磅核实卸货磅单差错，复核量取 19.95 吨。');
      await page.getByRole('button', { name: '提交裁决' }).click();
      await waitText(page, '裁决完成');
      await waitText(page, '裁决结果（买卖双方可见）');
      await waitText(page, uploadedRef);
      await shoot(page, 'ops-ledger-resolved');
      const o2Detail = await expectApi(
        await api('ops', 'GET', '/api/orders/' + o2.id),
        '裁决后订单回读',
      );
      check(
        o2Detail.order.status === 'PENDING_BUYER_CONFIRM' &&
          o2Detail.order.settlementKg === 19950 &&
          o2Detail.order.settlementSource === 'ADJUDICATED',
        '裁决后回待买家确认、复核量 19,950 kg、口径 ADJUDICATED',
      );
      const resolveEvent = o2Detail.events.find((event) => event.action === 'RESOLVE');
      check(
        resolveEvent?.detail?.evidenceRef === uploadedRef,
        '上传凭证引用写入 RESOLVE 事件留痕（服务端持久化）',
      );
      for (const role of ['buyer', 'seller']) {
        const view = await expectApi(
          await api(role, 'GET', '/api/orders/' + o2.id + '/dispute'),
          role + ' 查看裁决',
        );
        check(
          view.dispute.resolution === 'ADJUST' &&
            view.dispute.reasonCategory === 'TICKET_ERROR' &&
            view.dispute.resolvedSettlementKg === 19950,
          '裁决理由与复核量对 ' + role + ' 可见',
        );
      }
      await expectApi(
        await api('buyer', 'POST', '/api/orders/' + o2.id + '/confirm-receipt'),
        '裁决后买家确认收货 O2',
      );
      const o2Settled = await expectApi(
        await api('seller', 'POST', '/api/orders/' + o2.id + '/confirm-settlement'),
        '卖家最终确认 O2',
      );
      check(o2Settled.settlement.settledFen === 7_980_000, '按复核量结算 DEDUCT 7,980,000 分');

      // 自提单：仅 KEEP
      await deposit(api, 'PAY-V-004', 3_800_000);
      const o3 = await placeOrder(api, q1.id, { quantityKg: 10000, pickupMode: 'SELF_PICKUP' });
      await expectApi(await api('seller', 'POST', '/api/orders/' + o3.id + '/accept'), '接单 O3');
      await expectApi(
        await api('buyer', 'POST', '/api/orders/' + o3.id + '/vehicle', {
          vehiclePlate: '苏B50005',
          driverName: '王师傅',
          driverPhone: '13700000000',
        }),
        '自提单买家报备',
        201,
      );
      await expectApi(
        await api('seller', 'POST', '/api/orders/' + o3.id + '/dispatch'),
        '开始提货 O3',
      );
      await expectApi(
        await api('seller', 'POST', '/api/orders/' + o3.id + '/load', {
          loadBeforeKg: 15500,
          loadAfterKg: 25500,
          loadTicketNo: 'BD-O3',
          loadTicketPhotoRef: 'photos/load-o3.jpg',
          loadedAt: now(),
          sealNo: 'QF-0003',
          sealPhotoRef: 'photos/seal-o3.jpg',
        }),
        '自提装货 O3',
      );
      await submitSettlement(api, o3.id, 10000);
      await expectApi(
        await api('buyer', 'POST', '/api/orders/' + o3.id + '/dispute', {
          category: 'TICKET_AUTHENTICITY',
          reason: '装货凭证真实性存疑，申请核验。',
          evidenceKind: '凭证照片',
          evidenceRef: 'photos/ticket-o3.jpg',
          evidenceNote: null,
        }),
        '自提买家凭证异议 O3',
        201,
      );
      await page.goto(origin + '/?page=ops-ledger', { waitUntil: 'networkidle' });
      await page.getByRole('button', { name: '裁决订单 ' + o3.orderNo }).click();
      await waitText(page, '自提订单仅可 KEEP');
      check(
        (await page.locator('select[name="resolution"] option').allTextContents()).every((t) =>
          t.includes('KEEP'),
        ),
        '自提单裁决仅提供 KEEP 选项',
      );
      await shoot(page, 'ops-ledger-self-pickup-keep');
      await page
        .locator('textarea[name="resolutionNote"]')
        .fill('凭证核验真实，维持装货净重 10 吨。');
      await page.getByRole('button', { name: '提交裁决' }).click();
      await waitText(page, '裁决完成');
      await shoot(page, 'ops-ledger-self-pickup-resolved');
      await expectApi(
        await api('buyer', 'POST', '/api/orders/' + o3.id + '/confirm-receipt'),
        '自提买家确认 O3',
      );
      const o3Settled = await expectApi(
        await api('seller', 'POST', '/api/orders/' + o3.id + '/confirm-settlement'),
        '自提最终确认 O3',
      );
      check(o3Settled.settlement.settledFen === 3_800_000, '自提结算 DEDUCT 3,800,000 分');

      // ---------- 3.3 停滞列表 + 代确认 / 强制结算 ----------
      await deposit(api, 'PAY-V-005', 8_000_000);
      const o4 = await placeOrder(api, q1.id);
      await fulfillToLoaded(api, o4.id, { before: 15500, after: 35560 }); // 实装 20.06 吨（恰好上限）
      await unload(api, o4.id, { before: 35560, after: 15660 }); // 实收 19.9 吨
      await submitSettlement(api, o4.id, 20060); // 结算 80,240 > 冻结 80,000 → 补差 240 元
      await deposit(api, 'PAY-V-006', 8_000_000);
      const o5 = await placeOrder(api, q1.id);
      await fulfillToLoaded(api, o5.id);
      await unload(api, o5.id);
      await submitSettlement(api, o5.id, 20000);
      await expectApi(
        await api('buyer', 'POST', '/api/orders/' + o5.id + '/confirm-receipt'),
        '买家确认收货 O5',
      );

      // UX 重做：账户页「需要关注」停滞卡计数 + 点击直达处置
      await page.goto(origin + '/?page=ops-accounts', { waitUntil: 'networkidle' });
      await waitText(page, '需要关注');
      await page.waitForFunction(
        () => document.querySelector('.ops-att[data-attention="stalled"] .av')?.textContent === '2',
        undefined,
        { timeout: 20000 },
      );
      await waitText(page, '待买家确认 1 · 待卖家确认 1');
      check(true, '异常卡停滞订单计数 2（o4 待买家确认 / o5 待卖家确认）');
      await shoot(page, 'ops-accounts-attention-stalled');
      await page.locator('.ops-att[data-attention="stalled"]').click();
      await page.waitForURL((url) => url.searchParams.get('page') === 'ops-ledger');
      await waitText(page, '停滞订单处置');
      check(true, '异常卡点击直达流水页停滞处置');

      await page.goto(origin + '/?page=ops-ledger', { waitUntil: 'networkidle' });
      await waitText(page, '停滞订单处置');
      await waitText(page, o4.orderNo);
      await waitText(page, o5.orderNo);
      await waitText(page, '已停滞');
      const stalled = await expectApi(
        await api('ops', 'GET', '/api/stalled-orders'),
        '停滞列表回读',
      );
      const s4 = stalled.orders.find((order) => order.id === o4.id);
      const s5 = stalled.orders.find((order) => order.id === o5.id);
      check(
        s4?.actions.proxyConfirm === true && s5?.actions.forceSettle === true,
        '待买家确认露出代确认、待卖家确认露出强制结算',
      );
      check(
        Number.isFinite(s4?.stalledMs) && s4.stalledMinutes >= 0,
        '停滞时长由服务端派生（stalledMs/stalledMinutes）',
      );
      await shoot(page, 'ops-ledger-stalled');

      // 代确认（二次确认 + 事件留痕）
      await page.getByRole('button', { name: '代确认订单 ' + o4.orderNo }).click();
      await waitText(page, '代确认收货 · ' + o4.orderNo);
      await waitText(page, '不产生补差授权');
      await shoot(page, 'ops-ledger-proxy-dialog');
      await page.getByRole('button', { name: '确认代确认' }).click();
      await waitText(page, '代确认完成：PROXY_CONFIRM 事件已留痕');
      await waitText(page, '运营代确认');
      const o4AfterProxy = await expectApi(
        await api('ops', 'GET', '/api/orders/' + o4.id),
        '代确认后订单回读',
      );
      check(
        o4AfterProxy.order.status === 'PENDING_SELLER_CONFIRM' &&
          o4AfterProxy.order.topUpAuthorizedFen == null &&
          o4AfterProxy.events.some((event) => event.action === 'PROXY_CONFIRM'),
        '代确认：状态推进、无补差授权、事件留痕',
      );
      await shoot(page, 'ops-ledger-proxy-done');

      // 强制结算：无授权先被拒（缺口指引）→ 勾选封顶重试成功
      await page.getByRole('button', { name: '强制结算订单 ' + o4.orderNo }).click();
      await waitText(page, '强制结算 · ' + o4.orderNo);
      await waitText(page, '放弃超额 240.00 元');
      await shoot(page, 'ops-ledger-force-dialog');
      await page.getByRole('button', { name: '确认强制结算' }).click();
      await waitText(page, '不能自动补扣');
      await shoot(page, 'ops-ledger-force-blocked');
      await page.locator('dialog input[name="cap"]').check();
      await page.getByRole('button', { name: '确认强制结算' }).click();
      await waitText(page, '封顶强制结算完成');
      await waitText(page, '运营强制结算');
      const o4Done = await expectApi(
        await api('ops', 'GET', '/api/orders/' + o4.id),
        '封顶强制结算回读',
      );
      check(
        o4Done.order.status === 'COMPLETED' &&
          o4Done.order.settledFen === 8_000_000 &&
          o4Done.order.waivedFen === 24000 &&
          o4Done.events.some((event) => event.action === 'FORCE_SETTLE'),
        '封顶强制结算：实扣冻结额、放弃超额 240 元留痕、FORCE_SETTLE 事件',
      );
      await shoot(page, 'ops-ledger-force-cap-done');

      // 事件留痕回查（详情入口）+ 常规强制结算（账务与正常路径一致）
      await page.getByRole('button', { name: '查看订单 ' + o5.orderNo + ' 事件留痕' }).click();
      await waitText(page, '处置留痕 · ' + o5.orderNo);
      await waitText(page, '买家确认收货');
      await shoot(page, 'ops-ledger-trace');
      await page.getByRole('button', { name: '强制结算订单 ' + o5.orderNo }).click();
      await waitText(page, '强制结算 · ' + o5.orderNo);
      await page.getByRole('button', { name: '确认强制结算' }).click();
      await waitText(page, '强制结算完成');
      const o5Done = await expectApi(
        await api('ops', 'GET', '/api/orders/' + o5.id),
        '常规强制结算回读',
      );
      check(
        o5Done.order.status === 'COMPLETED' &&
          o5Done.order.settledFen === 8_000_000 &&
          o5Done.order.waivedFen === 0 &&
          o5Done.events.some((event) => event.action === 'FORCE_SETTLE'),
        '常规强制结算与最终确认账务一致（只扣一次、事件留痕）',
      );
      await shoot(page, 'ops-ledger-force-normal-done');

      // ---------- 全程对账收口 + 角色切换 ----------
      await page.goto(origin + '/?page=ops-accounts', { waitUntil: 'networkidle' });
      await page.locator('select[name="reconBuyer"]').selectOption('buyer-01');
      await page.getByRole('button', { name: '读取对账' }).click();
      await waitText(page, '对账通过');
      const finalRecon = await expectApi(
        await api('ops', 'GET', '/api/reconciliation?buyerId=buyer-01'),
        '全程对账收口',
      );
      check(
        finalRecon.pass &&
          finalRecon.account.totalFen === 20000 &&
          finalRecon.account.reservedFen === 0 &&
          finalRecon.account.availableFen === 20000,
        '全程对账通过：总余额 200 元（O2 复核差额）、冻结 0、可用 200 元',
      );
      await shoot(page, 'ops-accounts-reconciliation-final');

      // 重新对账（withLoading 旋转反馈）→ toast + 安心条保持最新结论
      await page.getByRole('button', { name: '重新对账' }).click();
      await waitText(page, '对账已刷新');
      await waitText(page, '账实相符 · 对账通过');
      check(true, '重新对账（withLoading）刷新安心条并 toast 反馈');
      await shoot(page, 'ops-accounts-recheck');

      await page.getByRole('link', { name: '卖家后台' }).click();
      await waitText(page, '货源地');
      check(
        !(await page.evaluate(() => document.body.innerText.includes('PAY-V-001'))),
        '角色切换后旧运营数据撤下',
      );
      await shoot(page, 'role-switch-seller');

      console.log('截图 ' + shots.length + ' 张；检查 ' + results.length + ' 项全部通过。');
    },
    { dbPath },
  );
} catch (problem) {
  console.error('验收失败：' + problem.message);
  console.error(problem.stack);
  process.exitCode = 1;
} finally {
  await browser.close();
  await rm(dbPath, { force: true }).catch(() => {});
}
