// 卖家后台浏览器验收（add-seller-console-trading）：Playwright(msedge) 桌面 + 390px。
// UX 重做点验：待办聚焦横幅、摘要带平衡布局、一键接单、磅单/封签真实上传（含类型错误态）、
// 车牌/手机号即时提示与服务端 422 文案、装货照片缺失本地拦截。
// 造数走同源 API（运营到账→卖家发报价→买家下单→卖家接单履约→确认结算），
// 页面操作用真实点击；截图存 docs/verification/add-seller-console-trading/。
// 课堂基准：到站价 4,000 元/吨（出厂 3,800 + 运费 200）、20 吨冻结 80,000 元、
// 按装 80,000 / 按卸 79,600 差 400 元（O1 实收 19.9 吨对照）。
import { Buffer } from 'node:buffer';
import console from 'node:console';
import process from 'node:process';
import { setTimeout as delay } from 'node:timers/promises';
import { withServer, launchBrowser, capture } from './ui-verify.js';

/* global document -- Playwright waitForFunction/evaluate 回调在浏览器内执行 */

const dir = 'docs/verification/add-seller-console-trading';
const results = [];
const shots = [];

function check(ok, label) {
  results.push({ label, ok: Boolean(ok) });
  if (!ok) throw new Error('验收失败：' + label);
  console.log('PASS ' + label);
}

async function shoot(page, name) {
  await page.waitForTimeout(1100); // 等 entrance 级联与 countUp 停住再截图
  shots.push(...(await capture(page, dir, name)));
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.waitForTimeout(120);
}

// 1×1 PNG（真实上传用）；上传走页面 FileReader → POST /api/uploads → ref 随表单提交。
const pngBuffer = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);
async function uploadPhoto(page, name, file = 'ticket.png') {
  await page
    .locator('input[data-photo="' + name + '"]')
    .setInputFiles({ name: file, mimeType: 'image/png', buffer: pngBuffer });
  await page.waitForFunction(
    (n) => document.querySelector('input[name="' + n + '"]')?.value.startsWith('/uploads/'),
    name,
    { timeout: 20000 },
  );
}

async function waitText(page, text) {
  await page.waitForFunction((t) => document.body.innerText.includes(t), text, { timeout: 20000 });
}

const iso = (hours) => new Date(Date.now() + hours * 3600_000).toISOString();
const now = () => new Date().toISOString();
function localInput(value) {
  const d = new Date(value);
  const p = (n) => String(n).padStart(2, '0');
  return (
    d.getFullYear() +
    '-' +
    p(d.getMonth() + 1) +
    '-' +
    p(d.getDate()) +
    'T' +
    p(d.getHours()) +
    ':' +
    p(d.getMinutes())
  );
}

let seq = 0;
const rid = () => 'verify-' + ++seq + '-' + Date.now();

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
    note: '卖家后台验收造数',
  };
  let result = await api('ops', 'POST', '/api/deposits', body);
  // R2.5 疑似重复警示：同企业同金额 10 分钟内 → 确认后放行（不同单号是不同笔）。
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

async function fulfillToLoaded(api, id, { before = 15500, after = 35560 } = {}) {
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

async function unload(api, id, extra = {}) {
  return expectApi(
    await api('buyer', 'POST', '/api/orders/' + id + '/unload', {
      unloadBeforeKg: 35560,
      unloadAfterKg: 15560,
      unloadTicketNo: 'BX-' + id.slice(-6),
      unloadTicketPhotoRef: 'photos/unload-' + id.slice(-6) + '.jpg',
      unloadedAt: now(),
      unloadSealNo: 'QF-0001',
      sealCheck: 'OK',
      sealCheckPhotoRef: null,
      sealCheckNote: null,
      ...extra,
    }),
    '买家卸货 ' + id,
  );
}

async function submitAndConfirmReceipt(api, id, settlementKg) {
  await expectApi(
    await api('seller', 'POST', '/api/orders/' + id + '/fulfillment', { settlementKg }),
    '提交结算量 ' + id,
  );
  return expectApi(
    await api('buyer', 'POST', '/api/orders/' + id + '/confirm-receipt'),
    '买家确认收货 ' + id,
  );
}

async function buyerAccount(api) {
  return (await expectApi(await api('buyer', 'GET', '/api/bootstrap'), '买家 bootstrap')).account;
}

async function openOrder(page, origin, id) {
  await page.goto(origin + '/?page=seller-orders&id=' + encodeURIComponent(id), {
    waitUntil: 'networkidle',
  });
}

const browser = await launchBrowser();
const page = await browser.newPage();
await page.setViewportSize({ width: 1280, height: 900 });

try {
  await withServer(async ({ origin, api }) => {
    // ---------- 空态 ----------
    await page.goto(origin + '/?page=seller-quotes', { waitUntil: 'networkidle' });
    await waitText(page, '当前暂无报价');
    await shoot(page, 'seller-quotes-empty');
    await page.goto(origin + '/?page=seller-orders', { waitUntil: 'networkidle' });
    await waitText(page, '当前暂无订单');
    await shoot(page, 'seller-orders-empty');

    // ---------- 1.1 发布表单校验 + 发布 + 刷新读回 + 买家端可查 ----------
    await page.goto(origin + '/?page=seller-quotes', { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: '发布报价', exact: true }).click();
    await waitText(page, '请选择货源地');
    await page.locator('select[name="sourceSiteId"]').selectOption('source-01');
    await page.locator('input[name="supplyTons"]').fill('140');
    await page.locator('select[name="pickupModes"]').selectOption('BOTH');
    await page.locator('input[name="expiresAt"]').fill(localInput(iso(48)));
    await page.locator('input[name="deliverBy"]').fill(localInput(iso(24)));
    await page.locator('input[name="exWorksYuanPerTon"]').fill('-5');
    await page.getByRole('button', { name: '发布报价', exact: true }).click();
    await waitText(page, '出厂价请填写正数金额');
    await shoot(page, 'seller-quotes-validation');

    await page.locator('input[name="exWorksYuanPerTon"]').fill('3900');
    // Tab 可达性：货源地 → 提货方式
    await page.locator('select[name="sourceSiteId"]').focus();
    await page.keyboard.press('Tab');
    check(
      await page.evaluate(() => document.activeElement?.name === 'pickupModes'),
      'Tab 键可达表单操作项',
    );
    await page.getByRole('button', { name: '发布报价', exact: true }).click();
    await waitText(page, '报价已发布');
    await waitText(page, '生效中');
    await shoot(page, 'seller-quotes-list');

    const sellerQuotes = (
      await expectApi(await api('seller', 'GET', '/api/quotes'), '卖家报价回读')
    ).quotes;
    const q1 = sellerQuotes[0];
    check(q1.exWorksFenPerTon === 390000 && q1.supplyKg === 140000, '发布字段分/kg 传输正确');
    const buyerView = await expectApi(
      await api('buyer', 'GET', '/api/quotes?deliveryAddressId=address-01'),
      '买家查价',
    );
    const buyerQ1 = buyerView.quotes.find((q) => q.id === q1.id);
    check(buyerQ1?.selectable === true, '发布后买家端可查可选');
    await page.reload({ waitUntil: 'networkidle' });
    await waitText(page, '3,900.00');
    check(true, '发布后刷新读回（SQLite 持久化）');
    await page.goto(origin + '/buyer/?page=quotes&addressId=address-01', {
      waitUntil: 'networkidle',
    });
    await waitText(page, '启海课堂 LNG 接收站');
    await shoot(page, 'buyer-quotes-active');

    // ---------- 1.2 作废并重发（二次确认、预填、关联） ----------
    await page.goto(origin + '/?page=seller-quotes', { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: '作废并重发' }).first().click();
    await waitText(page, '确认作废该报价并复制原参数');
    await shoot(page, 'seller-quotes-void-dialog');
    await page.getByRole('button', { name: '作废并预填' }).click();
    await waitText(page, '已作废原报价');
    check(
      (await page.locator('input[name="exWorksYuanPerTon"]').inputValue()) === '3900.00',
      '重发预填原参数',
    );
    await page.locator('input[name="exWorksYuanPerTon"]').fill('3800');
    await page.getByRole('button', { name: '发布报价', exact: true }).click();
    await waitText(page, '报价已发布');
    await waitText(page, '已作废');
    await waitText(page, '重发自');
    await waitText(page, '已重发为');
    await shoot(page, 'seller-quotes-reissue');
    const q2 = (await api('seller', 'GET', '/api/quotes')).data.quotes.find(
      (q) => q.status === 'ACTIVE',
    );
    check(q2.relatedQuoteId === q1.id && q2.exWorksFenPerTon === 380000, '重发保留 related 关联');
    const afterVoid = await api('buyer', 'GET', '/api/quotes?deliveryAddressId=address-01');
    const gray = afterVoid.data.quotes.find((q) => q.id === q1.id);
    check(
      gray.selectable === false && gray.unavailableReason === 'QUOTE_VOIDED',
      '作废后买家端灰显',
    );
    const active = afterVoid.data.quotes.find((q) => q.id === q2.id);
    check(active.deliveredFenPerTon === 400000, '重发到站价 4,000 元/吨（3,800+200）');
    await page.goto(origin + '/buyer/?page=quotes&addressId=address-01', {
      waitUntil: 'networkidle',
    });
    await waitText(page, '报价已作废');
    await shoot(page, 'buyer-quotes-voided');

    // ---------- 2.1 待接单详情 + 拒单释放 ----------
    await deposit(api, 'PAY-V-001', 8_000_000);
    const o1 = await placeOrder(api, q2.id);
    check(o1.frozenFen === 8_000_000, '20 吨冻结 80,000 元');
    let account = await buyerAccount(api);
    check(
      account.availableFen === 0 && account.reservedFen === 8_000_000,
      '下单后可用 0、冻结 80,000',
    );
    await page.goto(origin + '/?page=seller-orders', { waitUntil: 'networkidle' });
    await waitText(page, o1.orderNo);
    await waitText(page, '单待你接单');
    await waitText(page, '立即处理');
    await shoot(page, 'seller-orders-list');
    await page.getByRole('button', { name: '立即处理 →' }).click();
    await waitText(page, '接单即承诺');
    check(true, '待办横幅「立即处理」直达待接单详情');
    await shoot(page, 'seller-orders-todo-detail');
    await page.getByRole('button', { name: '返回订单列表' }).click();
    await waitText(page, o1.orderNo);
    await page
      .locator('tr', { hasText: o1.orderNo })
      .getByRole('button', { name: '查看订单 ' + o1.orderNo + ' 详情' })
      .click();
    await waitText(page, '接单即承诺');
    await waitText(page, '要求到站时间');
    await waitText(page, '到站价（元/吨）');
    await waitText(page, '冻结金额（元）');
    await waitText(page, '价格与口径');
    await shoot(page, 'seller-order-pending-accept');

    await deposit(api, 'PAY-V-002', 8_000_000);
    const o2 = await placeOrder(api, q2.id);
    await openOrder(page, origin, o2.id);
    await waitText(page, '接单确认');
    await page.getByRole('button', { name: '拒单', exact: true }).click();
    await waitText(page, '拒单后本单冻结');
    await shoot(page, 'seller-order-reject-dialog');
    await page.getByRole('button', { name: '确认拒单' }).click();
    await waitText(page, '已拒单：冻结 80,000.00 元已释放');
    await shoot(page, 'seller-order-rejected');
    account = await buyerAccount(api);
    check(account.availableFen === 8_000_000, '拒单后冻结释放，买家可用恢复 80,000 元');
    await page.goto(origin + '/buyer/?page=orders', { waitUntil: 'networkidle' });
    await waitText(page, o2.orderNo);
    await shoot(page, 'buyer-orders-rejected');

    // ---------- 2.2 接单 / 报备可改 / 开始配送 ----------
    await openOrder(page, origin, o1.id);
    await page.getByRole('button', { name: '✓ 接单并承诺时效' }).click();
    await waitText(page, '已接单，双方状态更新');
    await shoot(page, 'seller-order-accepted');
    await page.goto(origin + '/?page=seller-orders', { waitUntil: 'networkidle' });
    await waitText(page, '单待你处理'); // o1 已接单待装货 → 待办横幅换口径
    await shoot(page, 'seller-orders-todo-mixed');
    await openOrder(page, origin, o1.id);
    // 车牌/手机号即时提示 + 服务端 422 文案（前端提示不拦截，服务端权威）
    await page.locator('input[name="vehiclePlate"]').fill('苏E·1234');
    await waitText(page, '车牌号格式应为「省份简称 + 字母 + 5~6 位」');
    await page.locator('input[name="driverName"]').fill('张师傅');
    await page.locator('input[name="driverPhone"]').fill('1380000000');
    await waitText(page, '司机手机号应为 11 位有效手机号');
    await page.locator('input[name="driverPhone"]').fill('13800000000');
    await page.getByRole('button', { name: '报备车辆' }).click();
    await page.waitForFunction(
      () =>
        document
          .querySelector('.seller-form .form-result[data-kind="error"]')
          ?.textContent.includes('车牌号格式应为'),
      undefined,
      { timeout: 20000 },
    );
    check(true, '车牌格式错误：即时提示 + 服务端 422 文案展示');
    await shoot(page, 'seller-order-plate-invalid');
    await page.locator('input[name="vehiclePlate"]').fill('苏A10001');
    await page.getByRole('button', { name: '报备车辆' }).click();
    await waitText(page, '派车报备成功');
    await page.locator('input[name="vehiclePlate"]').fill('苏A20002');
    await page.getByRole('button', { name: '修改报备' }).click();
    await waitText(page, '报备已修改');
    await waitText(page, '苏A20002');
    await shoot(page, 'seller-order-vehicle');
    await page.getByRole('button', { name: '开始配送' }).click();
    await waitText(page, '已开始配送');
    await shoot(page, 'seller-order-fulfilling');

    // ---------- 2.2 装货：超上限 422 文案 + 正确登记 ----------
    await page.locator('input[name="loadBeforeTons"]').fill('15.5');
    await page.locator('input[name="loadAfterTons"]').fill('36');
    await page.locator('input[name="loadTicketNo"]').fill('BD-V-001');
    await page.locator('input[name="sealNo"]').fill('QF-0001');
    await page.getByRole('button', { name: '提交装货登记' }).click();
    await waitText(page, '请上传磅单照片。');
    await shoot(page, 'seller-order-load-photo-required');
    await page.locator('input[data-photo="loadTicketPhotoRef"]').setInputFiles({
      name: 'note.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('not an image'),
    });
    await waitText(page, '仅支持 JPG / PNG / WebP 图片。');
    await shoot(page, 'seller-order-upload-type-error');
    await uploadPhoto(page, 'loadTicketPhotoRef', 'load-v-001.png');
    await uploadPhoto(page, 'sealPhotoRef', 'seal-v-001.png');
    check((await page.locator('.lv-thumb img').count()) === 2, '磅单/封签照片真实上传后显示缩略图');
    await shoot(page, 'seller-order-load-uploaded');
    await page.getByRole('button', { name: '提交装货登记' }).click();
    await waitText(page, '超过装货上限');
    await shoot(page, 'seller-order-load-cap-error');
    await page.locator('input[name="loadAfterTons"]').fill('35.5');
    await page.getByRole('button', { name: '提交装货登记' }).click();
    await waitText(page, '装货登记成功：实装量 20 吨');
    await waitText(page, '实装量（吨，服务端算差）');
    check(
      (await page.locator('.seller-photo-link img').count()) >= 2,
      '装货详情只读展示真实照片缩略图',
    );
    const o1Loaded = (await api('seller', 'GET', '/api/orders/' + o1.id)).data;
    check(
      o1Loaded.fulfillments.at(-1).loadTicketPhotoRef.startsWith('/uploads/') &&
        o1Loaded.fulfillments.at(-1).sealPhotoRef.startsWith('/uploads/'),
      '上传 ref 已随装货表单落库',
    );
    await shoot(page, 'seller-order-loaded');

    // ---------- 2.3 配送缺卸货被拒 + 卸货只读 + 提交结算量 ----------
    await page.getByRole('button', { name: '提交结算量', exact: true }).click();
    await waitText(page, '配送模式须先由买家登记卸货与验封');
    await shoot(page, 'seller-order-unload-required');
    await unload(api, o1.id, { unloadBeforeKg: 35500, unloadAfterKg: 15600 });
    await openOrder(page, origin, o1.id);
    await waitText(page, '实收量（吨，服务端算差）');
    await waitText(page, '19.9');
    await shoot(page, 'seller-order-unloaded');
    await page.getByRole('button', { name: '提交结算量', exact: true }).click();
    await waitText(page, '结算量已提交');
    await shoot(page, 'seller-order-pending-buyer');

    // ---------- 2.3 撤回重提一次后入口消失 ----------
    await page.getByRole('button', { name: '撤回重提（仅一次）' }).click();
    await waitText(page, '撤回重提将生成新履约版本');
    await page.getByRole('button', { name: '确认撤回重提' }).click();
    await waitText(page, '已撤回重提');
    await waitText(page, '撤回重提已使用一次，入口已关闭');
    check(
      (await page.getByRole('button', { name: '撤回重提（仅一次）' }).count()) === 0,
      '撤回重提一次后入口消失',
    );
    await shoot(page, 'seller-order-resubmitted');

    // ---------- 3.1 争议：补证 + 双方证据并列 + 裁决理由 ----------
    await expectApi(
      await api('buyer', 'POST', '/api/orders/' + o1.id + '/dispute', {
        category: 'WEIGHT',
        reason: '实收与实装差 100 kg，超出允差，申请复核。',
        evidenceKind: '卸货磅单照片',
        evidenceRef: 'photos/unload-ticket.jpg',
        evidenceNote: '到站复磅记录',
      }),
      '买家发起异议',
      201,
    );
    await openOrder(page, origin, o1.id);
    await waitText(page, '争议中');
    await waitText(page, '买家证据');
    await shoot(page, 'seller-order-disputed');
    await page.locator('input[name="kind"]').fill('装货磅单照片');
    await page.locator('input[name="ref"]').fill('photos/load-ticket.jpg');
    await page.locator('textarea[name="note"]').fill('装港磅单与铅封照片齐全，申请维持装货净重。');
    await page.getByRole('button', { name: '补充证据' }).click();
    await waitText(page, '证据已补充');
    await waitText(page, '装港磅单与铅封照片齐全');
    await shoot(page, 'seller-order-evidence');
    const o1Detail = (await api('seller', 'GET', '/api/orders/' + o1.id)).data;
    await expectApi(
      await api('ops', 'POST', '/api/orders/' + o1.id + '/resolve', {
        resolution: 'KEEP',
        resolvedSettlementKg: null,
        reasonCategory: null,
        evidenceRef: null,
        fulfillmentVersion: o1Detail.fulfillmentVersion,
        resolutionNote: '双方磅单真实，维持合同口径装货净重 20,000 kg。',
      }),
      '运营终局裁决 KEEP',
    );
    await openOrder(page, origin, o1.id);
    await waitText(page, '裁决结果（买卖双方可见）');
    await waitText(page, '维持合同口径量');
    await shoot(page, 'seller-order-resolved');

    // ---------- 3.2 最终确认：结算 ≤ 冻结直接确认 ----------
    await expectApi(
      await api('buyer', 'POST', '/api/orders/' + o1.id + '/confirm-receipt'),
      '买家确认收货 O1',
    );
    await openOrder(page, origin, o1.id);
    await waitText(page, '结算金额 ≤ 冻结金额');
    await shoot(page, 'seller-order-final-confirm');
    await page.getByRole('button', { name: '确认结算', exact: true }).click();
    await waitText(page, '最终确认成功');
    await waitText(page, '扣款流水号');
    await waitText(page, '80,000.00');
    await shoot(page, 'seller-order-completed');
    account = await buyerAccount(api);
    check(
      account.totalFen === 8_000_000 && account.reservedFen === 0,
      '按装结算后 total 80,000 元、冻结 0',
    );
    const o1Done = (await api('seller', 'GET', '/api/orders/' + o1.id)).data;
    check(o1Done.order.settledFen === 8_000_000, 'DEDUCT 8,000,000 分（按装 80,000 元）');
    check(
      o1Done.fulfillments.at(-1).unloadedKg === 19900,
      '课堂对照：实收 19.9 吨（按卸口径应为 79,600 元，差 400 元）',
    );

    // ---------- 3.2 R5.4a 自动补差（授权 + 余额足） ----------
    const o3 = await placeOrder(api, q2.id);
    await fulfillToLoaded(api, o3.id);
    await unload(api, o3.id);
    await submitAndConfirmReceipt(api, o3.id, 20060);
    await deposit(api, 'PAY-V-003', 30_000);
    await openOrder(page, origin, o3.id);
    await waitText(page, '买家已亲自确认并授权补差');
    await shoot(page, 'seller-order-auto-topup');
    await page.getByRole('button', { name: '确认结算（含自动补差 240.00 元）' }).click();
    await waitText(page, '最终确认成功');
    await waitText(page, '自动补差（元）');
    await shoot(page, 'seller-order-auto-topup-done');
    const o3Done = (await api('seller', 'GET', '/api/orders/' + o3.id)).data;
    check(
      o3Done.order.settledFen === 8_024_000,
      '自动补差：实扣 80,240 元（冻结 80,000 + 补差 240）',
    );

    // ---------- 3.2 R5.4b 余额不足：封顶 / 等待补款选项露出 ----------
    await deposit(api, 'PAY-V-004', 8_000_000);
    const o4 = await placeOrder(api, q2.id);
    await fulfillToLoaded(api, o4.id);
    await unload(api, o4.id, {
      unloadAfterKg: 15660,
      unloadSealNo: 'QF-9999',
      sealCheck: 'ABNORMAL',
      sealCheckPhotoRef: 'photos/seal-abnormal.jpg',
      sealCheckNote: '到站封签破损，现场拍照留证。',
    });
    await submitAndConfirmReceipt(api, o4.id, 20060);
    await openOrder(page, origin, o4.id);
    await waitText(page, '超差');
    await waitText(page, '验封异常');
    await waitText(page, '待补款');
    await shoot(page, 'seller-order-flags');
    await page.getByRole('button', { name: '确认结算（含自动补差 240.00 元）' }).click();
    await waitText(page, '等待补款：缺口 180.00 元');
    await waitText(page, '封顶结算（放弃超额 240.00 元）');
    await shoot(page, 'seller-order-topup-options');
    await page.getByRole('button', { name: '封顶结算（放弃超额 240.00 元）' }).click();
    await waitText(page, '放弃部分不再向买家追收');
    await shoot(page, 'seller-order-cap-dialog');
    await page.getByRole('button', { name: '确认封顶结算' }).click();
    await waitText(page, '已封顶结算：放弃超额 240.00 元');
    await waitText(page, '封顶放弃（元）');
    await shoot(page, 'seller-order-capped');
    const o4Done = (await api('seller', 'GET', '/api/orders/' + o4.id)).data;
    check(
      o4Done.order.settledFen === 8_000_000 && o4Done.order.waivedFen === 24_000,
      '封顶结算：实扣 80,000 元、waived 240 元留痕',
    );

    // ---------- 3.2 R5.4b 等待补款：缺口展示 + 补款后重试 ----------
    await deposit(api, 'PAY-V-005', 8_000_000);
    const o5 = await placeOrder(api, q2.id);
    await fulfillToLoaded(api, o5.id);
    await unload(api, o5.id, { unloadAfterKg: 15660 });
    await submitAndConfirmReceipt(api, o5.id, 20060);
    await openOrder(page, origin, o5.id);
    await page.getByRole('button', { name: '确认结算（含自动补差 240.00 元）' }).click();
    await waitText(page, '等待补款：缺口 180.00 元');
    await waitText(page, '登记补款补足缺口后重试');
    await shoot(page, 'seller-order-wait-topup');
    await deposit(api, 'PAY-V-006', 20_000);
    await page.getByRole('button', { name: '补款后重试确认' }).click();
    await waitText(page, '最终确认成功');
    await shoot(page, 'seller-order-wait-retry-done');
    const o5Done = (await api('seller', 'GET', '/api/orders/' + o5.id)).data;
    check(o5Done.order.settledFen === 8_024_000, '等待补款后重试成功（自动补差 240 元）');

    // ---------- 3.2 代确认无授权 + 3.3 arrival_overdue ----------
    await deposit(api, 'PAY-V-007', 8_000_000);
    const o6 = await placeOrder(api, q2.id, { requiredArrivalAt: iso(0.0014) });
    await fulfillToLoaded(api, o6.id);
    await delay(6000);
    await unload(api, o6.id);
    await expectApi(
      await api('seller', 'POST', '/api/orders/' + o6.id + '/fulfillment', { settlementKg: 20060 }),
      '提交结算量 O6',
    );
    await expectApi(
      await api('ops', 'POST', '/api/orders/' + o6.id + '/proxy-confirm'),
      '运营代确认 O6',
    );
    await openOrder(page, origin, o6.id);
    await waitText(page, '未获买家授权（运营代确认不产生授权）');
    await waitText(page, '封顶结算（放弃超额 240.00 元）');
    await waitText(page, '等待补款：缺口 240.00 元');
    await shoot(page, 'seller-order-proxy-options');
    await page.getByRole('button', { name: '封顶结算（放弃超额 240.00 元）' }).click();
    await page.getByRole('button', { name: '确认封顶结算' }).click();
    await waitText(page, '已封顶结算');
    await waitText(page, '到站超时');
    await shoot(page, 'seller-order-arrival-overdue');
    const o6Done = (await api('seller', 'GET', '/api/orders/' + o6.id)).data;
    check(o6Done.flags.arrival_overdue === true, '完成单 arrival_overdue 派生标记');

    // ---------- 2.2 自提单：买家报备、卖家只读核对 ----------
    await deposit(api, 'PAY-V-008', 3_800_000);
    const o7 = await placeOrder(api, q2.id, { quantityKg: 10000, pickupMode: 'SELF_PICKUP' });
    check(o7.unitPriceFenPerTon === 380000, '自提到站价 = 出厂价 3,800 元/吨（无运费）');
    await expectApi(await api('seller', 'POST', '/api/orders/' + o7.id + '/accept'), '接单 O7');
    await expectApi(
      await api('buyer', 'POST', '/api/orders/' + o7.id + '/vehicle', {
        vehiclePlate: '苏B50005',
        driverName: '王师傅',
        driverPhone: '13700000000',
      }),
      '自提单买家报备',
      201,
    );
    await openOrder(page, origin, o7.id);
    await waitText(page, '自提单由买家报备车辆，卖家只读核对');
    await waitText(page, '苏B50005');
    await shoot(page, 'seller-order-self-pickup');
    await page.getByRole('button', { name: '开始提货' }).click();
    await waitText(page, '已开始提货');
    await page.locator('input[name="loadBeforeTons"]').fill('15.5');
    await page.locator('input[name="loadAfterTons"]').fill('25.5');
    await page.locator('input[name="loadTicketNo"]').fill('BD-V-007');
    await page.locator('input[name="sealNo"]').fill('QF-0007');
    await uploadPhoto(page, 'loadTicketPhotoRef', 'load-v-007.png');
    await uploadPhoto(page, 'sealPhotoRef', 'seal-v-007.png');
    await page.getByRole('button', { name: '提交装货登记' }).click();
    await waitText(page, '装货登记成功：实装量 10 吨');
    await waitText(page, '自提单装货即完成交货');
    await page.getByRole('button', { name: '提交结算量', exact: true }).click();
    await waitText(page, '结算量已提交');
    await expectApi(
      await api('buyer', 'POST', '/api/orders/' + o7.id + '/confirm-receipt'),
      '自提买家确认',
    );
    await openOrder(page, origin, o7.id);
    await page.getByRole('button', { name: '确认结算', exact: true }).click();
    await waitText(page, '最终确认成功');
    await waitText(page, '38,000.00');
    await shoot(page, 'seller-order-self-pickup-done');

    // ---------- 3.3 错误 / 重试 / 返回列表 / 角色切换清数据 ----------
    await page.goto(origin + '/?page=seller-orders&id=order-missing', {
      waitUntil: 'networkidle',
    });
    await waitText(page, '订单不存在');
    await shoot(page, 'seller-order-error-retry');
    await page.getByRole('button', { name: '重试' }).click();
    await waitText(page, '订单不存在');
    check(true, '详情错误保留重试入口');
    await page.getByRole('button', { name: '返回订单列表' }).click();
    await waitText(page, o1.orderNo);
    check(true, '错误后可返回订单列表');
    await page.getByRole('link', { name: '运营后台' }).click();
    await waitText(page, '课堂运营');
    await waitText(page, '账户明细');
    check(
      !(await page.evaluate((no) => document.body.innerText.includes(no), o1.orderNo)),
      '角色切换后旧卖家数据撤下',
    );
    await shoot(page, 'role-switch-ops');

    console.log('截图 ' + shots.length + ' 张；检查 ' + results.length + ' 项全部通过。');
  });
} catch (problem) {
  console.error('验收失败：' + problem.message);
  console.error(problem.stack);
  process.exitCode = 1;
} finally {
  await browser.close();
}
