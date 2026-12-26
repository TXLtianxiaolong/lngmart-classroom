// 买家 H5 浏览器验收：Playwright(msedge)，桌面 1280 + 390px 截图留证。
// 运行：node scripts/verify-buyer-h5.mjs（NODE_PATH 指向含 playwright 的 node_modules）。
/* global console, Buffer, fetch */
import { withServer, launchBrowser, capture } from './ui-verify.js';

const dir = 'docs/verification/add-buyer-h5-trading';
const results = [];
function check(label, condition, detail = '') {
  results.push({ label, pass: Boolean(condition), detail });
  console.log((condition ? 'PASS' : 'FAIL') + ' | ' + label + (detail ? ' | ' + detail : ''));
  if (!condition) throw new Error('验收失败：' + label + ' ' + detail);
}
function ok(res, label) {
  if (res.status >= 400) throw new Error(label + ' 失败：' + JSON.stringify(res.data));
  return res.data;
}
const iso = (offsetMs) => new Date(Date.now() + offsetMs).toISOString();
const DAY = 24 * 3600 * 1000;

const browser = await launchBrowser();
const page = await browser.newPage();
page.setDefaultTimeout(25000); // 共享机器并发验收时留足余量

await withServer(async ({ origin, api }) => {
  const buyerUrl = (query) => origin + '/buyer/?' + query;
  const goto = async (query) => {
    await page.goto(buyerUrl(query), { waitUntil: 'networkidle' });
  };
  const shot = async (name) => {
    await page.waitForTimeout(1300); // countUp 停住 + entrance 完成后再截图（重要信息停得住）
    await capture(page, dir, name);
    await page.setViewportSize({ width: 1280, height: 900 });
  };
  const quoteBody = (requestId, sourceSiteId, price, supplyKg, pickupModes, extra = {}) => ({
    requestId,
    sourceSiteId,
    exWorksFenPerTon: price,
    supplyKg,
    pickupModes,
    deliverBy: iso(2 * DAY),
    expiresAt: iso(7 * DAY),
    ...extra,
  });
  const orderBody = (
    requestId,
    quoteId,
    quantityKg,
    pickupMode = 'DELIVERY',
    arrival = iso(2 * DAY),
  ) => ({
    requestId,
    quoteId,
    deliveryAddressId: 'address-01',
    quantityKg,
    requiredArrivalAt: arrival,
    pickupMode,
  });
  const sellerFlow = async (orderId, { plate, load, unload }) => {
    ok(await api('seller', 'POST', '/api/orders/' + orderId + '/accept'), '接单');
    ok(
      await api('seller', 'POST', '/api/orders/' + orderId + '/vehicle', {
        vehiclePlate: plate,
        driverName: '李师傅',
        driverPhone: '13900000000',
      }),
      '报备',
    );
    ok(await api('seller', 'POST', '/api/orders/' + orderId + '/dispatch'), '开始配送');
    ok(await api('seller', 'POST', '/api/orders/' + orderId + '/load', load), '装货');
    if (unload)
      ok(await api('buyer', 'POST', '/api/orders/' + orderId + '/unload', unload), '卸货');
  };

  // ---- 0. 空态 / 错误 / 重试 ----
  await goto('page=orders');
  check('订单空态说明下一步', await page.getByText('暂无订单').isVisible());
  await shot('orders-empty');
  await goto('page=quotes');
  await page.getByText('暂无卖家报价').waitFor();
  check(
    '智能默认收货站：未带参自动落到首个可用站',
    page.url().includes('addressId=address-01') &&
      (await page.locator('.station-picker select').inputValue()) === 'address-01',
  );
  check('空报价友好提示 + 行情速览条在场', await page.locator('.market-strip').isVisible());
  await page.waitForTimeout(1200);
  await shot('quotes-select');
  await page.route('**/api/orders', (route) => route.abort());
  await goto('page=orders');
  check('失败保留重试入口', await page.getByRole('button', { name: '重新加载' }).isVisible());
  await shot('orders-error');
  await page.unroute('**/api/orders');
  await page.getByRole('button', { name: '重新加载' }).click();
  await page.getByText('暂无订单').waitFor();
  check('重试后恢复读取', true);

  // ---- 1. 造数：到账 + 报价（含五类灰显） ----
  ok(
    await api('ops', 'POST', '/api/deposits', {
      buyerId: 'buyer-01',
      paymentRef: 'PAY-1',
      amountFen: 8000000,
      receiptRef: 'R1',
    }),
    '到账 80,000 元',
  );
  const q1 = ok(
    await api(
      'seller',
      'POST',
      '/api/quotes',
      quoteBody('Q-1', 'source-01', 380000, 100000, 'BOTH'),
    ),
    '主报价',
  ).id;
  ok(
    await api(
      'seller',
      'POST',
      '/api/quotes',
      quoteBody('Q-2', 'source-02', 390000, 40000, 'DELIVERY'),
    ),
    '锡山报价',
  );
  ok(
    await api(
      'seller',
      'POST',
      '/api/quotes',
      quoteBody('Q-3', 'source-01', 395000, 60000, 'DELIVERY'),
    ),
    '次低可选报价（4,150）',
  );
  const qVoid = ok(
    await api(
      'seller',
      'POST',
      '/api/quotes',
      quoteBody('Q-V', 'source-01', 398000, 20000, 'DELIVERY'),
    ),
    '作废报价',
  ).id;
  ok(await api('seller', 'POST', '/api/quotes/' + qVoid + '/void'), '作废');
  ok(
    await api(
      'seller',
      'POST',
      '/api/quotes',
      quoteBody('Q-R', 'source-04', 360000, 20000, 'DELIVERY'),
    ),
    '无线路报价',
  );
  ok(
    await api(
      'seller',
      'POST',
      '/api/quotes',
      quoteBody('Q-E', 'source-01', 395000, 20000, 'DELIVERY', { expiresAt: iso(4000) }),
    ),
    '短时效报价',
  );
  ok(
    await api(
      'seller',
      'POST',
      '/api/quotes',
      quoteBody('Q-S', 'source-07', 365000, 20000, 'DELIVERY'),
    ),
    '停用源报价',
  );
  ok(
    await api('seller', 'PUT', '/api/source-sites/source-07', {
      name: '江畔课堂液化工厂',
      address: '和县 · 江畔示范产业区 7 号',
      province: '安徽省',
      city: '马鞍山市',
      district: '和县',
      kind: 'LIQUEFACTION_PLANT',
      status: 'DISABLED',
    }),
    '停用货源地',
  );
  const qSupply = ok(
    await api(
      'seller',
      'POST',
      '/api/quotes',
      quoteBody('Q-B', 'source-01', 380000, 1000, 'DELIVERY'),
    ),
    '买断报价',
  ).id;
  const oSupply = ok(
    await api('buyer', 'POST', '/api/orders', orderBody('O-B', qSupply, 1000)),
    '买断下单',
  ).order;
  ok(await api('seller', 'POST', '/api/orders/' + oSupply.id + '/accept'), '买断接单');
  await page.waitForTimeout(4200); // 等待短时效报价过期

  // ---- 1.1 报价卡：升序 / 三行价格 / 口径 / 灰显 ----
  await goto('page=quotes&addressId=address-01');
  const cards = page.locator('.quote-card');
  await cards.first().waitFor();
  await page.waitForTimeout(1600); // countUp 停住 + entrance 完成后再断言/截图
  check('报价卡数量', (await cards.count()) === 8, String(await cards.count()));
  const stripText = await page.locator('.market-strip').textContent();
  check(
    '行情速览：最低 4,000 / 可供 160 吨 / 余额 76,000（静态停得住）',
    stripText.includes('今日最低到站价') &&
      stripText.includes('4,000.00') &&
      stripText.includes('160') &&
      stripText.includes('76,000.00'),
  );
  check(
    '行情速览：可选报价 2 条',
    (await page.locator('.market-stat').nth(1).locator('.market-stat-value span').textContent()) ===
      '2',
  );
  const heroText = await page.locator('.best-hero').textContent();
  check(
    '今日优选 hero：最低到站价 + 比次低省 150 + 去下单',
    heroText.includes('今日优选') &&
      heroText.includes('4,000.00') &&
      heroText.includes('比次低省 150.00 元/吨') &&
      (await page.locator('.best-hero a.button.primary').count()) === 1,
  );
  check(
    '最优卡稳定高亮 + 推荐标记',
    (await page.locator('.quote-card.best').count()) === 1 &&
      (await page.locator('.quote-card.best').textContent()).includes('推荐'),
  );
  const first = cards.first();
  check('到站价升序：首卡为启海 4,000', (await first.textContent()).includes('4,000.00 元/吨'));
  check(
    '三行价格 3,800+200=4,000',
    (await first.textContent()).includes('3,800.00') &&
      (await first.textContent()).includes('200.00'),
  );
  check(
    '口径允差与途损归属',
    (await first.textContent()).includes('按装结算') &&
      (await first.textContent()).includes('0.3%') &&
      (await first.textContent()).includes('途损由买家承担'),
  );
  check('自提锚点', (await first.textContent()).includes('自提锚点'));
  const bodyText = await page.locator('#buyer-content').textContent();
  for (const reason of [
    '报价已作废',
    '货源地已停用',
    '暂无可用线路',
    '已过有效期',
    '剩余可供量不足',
  ]) {
    check('灰显原因：' + reason, bodyText.includes(reason));
  }
  check('灰显卡不可点', (await page.locator('.quote-card.unavailable a').count()) === 0);
  await shot('quotes');
  // 换站重新核价
  await page.locator('.station-picker select').selectOption('address-02');
  await page.waitForURL('**addressId=address-02**');
  await page.locator('.quote-card').first().waitFor();
  const station2 = await page.locator('#buyer-content').textContent();
  check('换站重新核价：锡山 3,900+120=4,020', station2.includes('4,020.00'));
  check('换站后启海线路不可用', station2.includes('该货源地到所选收货站暂无可用线路'));
  await shot('quotes-station2');

  // ---- 1.2 下单确认页：余额不足 → 补款 → 提交 ----
  await goto('page=quotes&addressId=address-01&quoteId=' + q1);
  const confirmForm = page.locator('form[aria-label="下单确认"]');
  await confirmForm.waitFor();
  let confirmText = await confirmForm.textContent();
  check('预计货款 80,000（U3）', confirmText.includes('80,000.00'));
  check('口径对照 400 元示例', confirmText.includes('79,600.00') && confirmText.includes('400.00'));
  check('冻结与撤单说明', confirmText.includes('待接单阶段可撤单'));
  check('余额不足缺口预览（缺口 4,000）', confirmText.includes('缺口 4,000.00'));
  await shot('order-confirm-gap');
  await confirmForm.locator('button[type=submit]').click();
  await page.getByText('下单未生效').waitFor();
  check(
    '服务端 INSUFFICIENT_BALANCE 缺口与补款指引',
    (await confirmForm.textContent()).includes('请联系运营登记到账'),
  );
  await shot('order-insufficient');
  ok(
    await api('ops', 'POST', '/api/deposits', {
      buyerId: 'buyer-01',
      paymentRef: 'PAY-2',
      amountFen: 400000,
      receiptRef: 'R2',
    }),
    '补款 4,000 元',
  );
  await page.getByRole('button', { name: '刷新' }).click();
  await confirmForm.waitFor();
  confirmText = await confirmForm.textContent();
  check(
    '补款后可用余额 80,000',
    confirmText.includes('80,000.00') && !confirmText.includes('缺口'),
  );
  await shot('order-confirm');
  const before = ok(await api('buyer', 'GET', '/api/orders'), '订单数').orders.length;
  // 防重复：同一 tick 连点两次只生成一单
  await page.evaluate(() => {
    // eslint-disable-next-line no-undef -- 回调在浏览器上下文执行
    const submit = document.querySelector('form[aria-label="下单确认"] button[type=submit]');
    submit.click();
    submit.click();
  });
  await page.waitForURL('**page=orders&id=**');
  await page.locator('.order-detail-heading').waitFor();
  const afterOrders = ok(await api('buyer', 'GET', '/api/orders'), '订单数').orders;
  check(
    '防重复提交：只生成一单',
    afterOrders.length === before + 1,
    before + '→' + afterOrders.length,
  );
  const o1 = afterOrders.find((o) => o.quantityKg === 20000 && o.status === 'PENDING_ACCEPT');
  check(
    '成功跳订单详情：待接单 + 冻结 80,000',
    (await page.locator('.order-detail-heading').textContent()).includes('待接单') &&
      o1.frozenFen === 8000000,
  );
  await shot('order-pending');

  // ---- 3.1 资料页三值 / 冻结明细 / 合同摘要，与运营端一致 ----
  await goto('page=profile');
  await page.getByText('在途冻结明细').waitFor();
  await page.waitForTimeout(1300); // 账户三值 countUp 停住后再核对
  const profileText = await page.locator('#buyer-content').textContent();
  const opsAccount = ok(await api('ops', 'GET', '/api/bootstrap'), '运营账户').accounts[0];
  check(
    '三值与运营端一致（总 84,000 / 冻结 84,000 / 可用 0）',
    opsAccount.totalFen === 8400000 &&
      opsAccount.reservedFen === 8400000 &&
      opsAccount.availableFen === 0 &&
      profileText.includes('84,000.00') &&
      profileText.includes('0.00'),
  );
  check(
    '冻结明细逐单可核对',
    profileText.includes(o1.orderNo) &&
      profileText.includes(oSupply.orderNo) &&
      profileText.includes('合计冻结 84,000.00'),
  );
  check(
    '合同摘要只读（口径/允差/途损归属）',
    profileText.includes('合同摘要（只读）') &&
      profileText.includes('0.3%') &&
      profileText.includes('途损由买家承担'),
  );
  await shot('profile-frozen');

  // ---- 1.3 撤单：余额恢复；接单后入口消失 ----
  await goto('page=orders&id=' + o1.id);
  await page.getByRole('button', { name: '撤单（释放冻结）' }).click();
  await page.locator('.buyer-dialog').waitFor();
  await shot('order-cancel-dialog');
  await page.locator('.buyer-dialog .button.primary').click();
  await page.getByText('已撤单，本单冻结金额已全额恢复可用').waitFor();
  const restored = ok(await api('ops', 'GET', '/api/bootstrap'), '撤单后账户').accounts[0];
  check(
    '撤单后余额恢复（可用 80,000）',
    restored.availableFen === 8000000 && restored.reservedFen === 400000,
  );
  await shot('order-cancelled');
  const o1b = ok(
    await api('buyer', 'POST', '/api/orders', orderBody('O-MAIN-2', q1, 20000)),
    '重新下单',
  ).order;
  ok(await api('seller', 'POST', '/api/orders/' + o1b.id + '/accept'), '接单');
  await goto('page=orders&id=' + o1b.id);
  await page.locator('.order-detail-heading').waitFor();
  check(
    '接单后撤单入口消失',
    (await page.getByRole('button', { name: '撤单（释放冻结）' }).count()) === 0,
  );
  await shot('order-accepted');

  ok(
    await api('ops', 'POST', '/api/deposits', {
      buyerId: 'buyer-01',
      paymentRef: 'PAY-3',
      amountFen: 2000000,
      receiptRef: 'R3',
    }),
    '课堂补充到账 20,000 元',
  );

  // ---- 1.2 自提明示 + 2.1 自提报备 ----
  await goto('page=quotes&addressId=address-01&quoteId=' + q1);
  await confirmForm.waitFor();
  await confirmForm.locator('select').selectOption('SELF_PICKUP');
  await confirmForm.locator('input[type=number]').fill('2');
  check('自提强制按装明示', await page.getByText('自提单强制按装结算').first().isVisible());
  await shot('order-confirm-selfpickup');
  await confirmForm.locator('button[type=submit]').click();
  await page.waitForURL('**page=orders&id=**');
  await page.locator('.order-detail-heading').waitFor();
  const o3 = ok(await api('buyer', 'GET', '/api/orders'), '自提单').orders.find(
    (o) => o.pickupMode === 'SELF_PICKUP',
  );
  check('自提单按装口径快照', o3.settlementBasis === 'LOADED_WEIGHT');
  ok(await api('seller', 'POST', '/api/orders/' + o3.id + '/accept'), '自提接单');
  await goto('page=orders&id=' + o3.id);
  const vehicleForm = page.locator('form.trade-form', { hasText: '自提派车报备' });
  await vehicleForm.waitFor();
  await page.getByLabel('车牌号', { exact: true }).fill('苏E1234');
  check(
    '车牌即时校验提示（与服务端同式）',
    await page.getByText('车牌号格式应为「省份简称 + 字母 + 5~6 位」').first().isVisible(),
  );
  await page.getByLabel('司机手机号', { exact: true }).fill('12345');
  check(
    '手机号即时校验提示',
    await page.getByText('手机号应为 11 位有效手机号').first().isVisible(),
  );
  await page.getByLabel('车牌号', { exact: true }).fill('苏E12345');
  await page.getByLabel('司机姓名', { exact: true }).fill('张师傅');
  await page.getByLabel('司机手机号', { exact: true }).fill('13800000000');
  check('改正后即时错误消失', (await page.locator('.field-error:visible').count()) === 0);
  await shot('selfpickup-vehicle');
  await vehicleForm.locator('button[type=submit]').click();
  await page.getByText('当前版本：v1').waitFor();
  check(
    '自提报备提交后读回',
    (await page.locator('#buyer-content').textContent()).includes('苏E12345'),
  );
  ok(await api('seller', 'POST', '/api/orders/' + o3.id + '/dispatch'), '自提开始');
  ok(
    await api('seller', 'POST', '/api/orders/' + o3.id + '/load', {
      loadBeforeKg: 15000,
      loadAfterKg: 17000,
      loadTicketNo: 'LT-3',
      loadTicketPhotoRef: 'PHOTO-LOAD-3',
      loadedAt: iso(0),
      sealNo: 'SEAL-3',
      sealPhotoRef: 'PHOTO-SEAL-3',
    }),
    '自提装货',
  );
  ok(
    await api('seller', 'POST', '/api/orders/' + o3.id + '/fulfillment', { settlementKg: 2000 }),
    '自提提交结算量',
  );
  await goto('page=orders&id=' + o3.id);
  await page.getByRole('button', { name: '确认收货', exact: true }).waitFor();
  check(
    '自提确认页无卸货登记',
    (await page.locator('#buyer-content').textContent()).includes('自提强制按装'),
  );
  await shot('selfpickup-confirm');
  await page.getByRole('button', { name: '确认收货', exact: true }).click();
  await page
    .locator('#buyer-content .trade-notice', { hasText: '已确认收货，等待卖家确认结算' })
    .waitFor();
  ok(await api('seller', 'POST', '/api/orders/' + o3.id + '/confirm-settlement'), '自提结算');

  // ---- 2.1 主单卸货与验封登记 ----
  await sellerFlow(o1b.id, {
    plate: '苏A88888',
    load: {
      loadBeforeKg: 15000,
      loadAfterKg: 35000,
      loadTicketNo: 'LT-1',
      loadTicketPhotoRef: 'PHOTO-LOAD-1',
      loadedAt: iso(0),
      sealNo: 'SEAL-A',
      sealPhotoRef: 'PHOTO-SEAL-A',
    },
  });
  await goto('page=orders&id=' + o1b.id);
  const unloadForm = page.locator('form.trade-form', { hasText: '卸货与验封登记' });
  await unloadForm.waitFor();
  await page.getByLabel('卸前车重（吨）').fill('35');
  await page.getByLabel('卸后车重（吨）').fill('15.1');
  await page.getByLabel('卸货磅单号').fill('UT-1');
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  );
  const ticketField = page.locator('.photo-field', { hasText: '卸货磅单照片' });
  await ticketField.locator('input[type=file]').setInputFiles({
    name: 'unload-ticket.png',
    mimeType: 'image/png',
    buffer: png,
  });
  await ticketField.locator('.lv-thumb img').waitFor();
  check('磅单照片真实上传后缩略图预览', true);
  await page.getByLabel('卸货现场封号').fill('SEAL-A');
  await shot('order-unload-form');
  await unloadForm.locator('button[type=submit]').click();
  await page.getByText('当前版本：v3').waitFor();
  const unloadedText = await page.locator('#buyer-content').textContent();
  check(
    '卸货后净重/封号比对只读展示',
    unloadedText.includes('19.9 吨') && unloadedText.includes('封号比对（只读）一致'),
  );
  const sellerView = ok(await api('seller', 'GET', '/api/orders/' + o1b.id), '卖家读回');
  check(
    '提交后卖家可见新版本',
    sellerView.fulfillmentVersion === 3 && sellerView.fulfillments.at(-1).unloadedKg === 19900,
  );
  const uploadedRef = sellerView.fulfillments.at(-1).unloadTicketPhotoRef;
  check('unloadTicketPhotoRef 为真实上传 ref', uploadedRef.startsWith('/uploads/'), uploadedRef);
  const uploadedImage = await fetch(origin + uploadedRef);
  check(
    'GET /uploads 读回图片（200 + image/png）',
    uploadedImage.status === 200 && uploadedImage.headers.get('content-type') === 'image/png',
  );
  check('履约记录展示上传照片缩略图', (await page.locator('.photo-ref-link img').count()) >= 1);
  await shot('order-unloaded');
  await page.reload({ waitUntil: 'networkidle' });
  check(
    '刷新读回同一版本',
    (await page.locator('#buyer-content').textContent()).includes('当前版本：v3'),
  );

  // ---- 2.2 确认收货：口径对照 + 超差二次确认 ----
  ok(
    await api('seller', 'POST', '/api/orders/' + o1b.id + '/fulfillment', { settlementKg: 20000 }),
    '提交结算量',
  );
  await goto('page=orders&id=' + o1b.id);
  await page.getByRole('button', { name: '确认收货', exact: true }).waitFor();
  const receiptText = await page.locator('.confirm-panel').textContent();
  check(
    '确认页两种口径对照（80,000 / 79,600 / 400）',
    receiptText.includes('80,000.00') &&
      receiptText.includes('79,600.00') &&
      receiptText.includes('400.00'),
  );
  check(
    '超差只读标记',
    receiptText.includes('超差') &&
      (await page.locator('.order-row-top .badge.danger').count()) >= 1,
  );
  await shot('order-confirm-receipt');
  await page.getByRole('button', { name: '确认收货', exact: true }).click();
  await page.locator('.buyer-dialog').waitFor();
  check(
    '超差二次确认弹窗',
    (await page.locator('.buyer-dialog').textContent()).includes('超差二次确认'),
  );
  await shot('order-second-confirm');
  await page.locator('.buyer-dialog .button.primary').click();
  await page
    .locator('#buyer-content .trade-notice', { hasText: '已确认收货，等待卖家确认结算' })
    .waitFor();
  check(
    '确认后状态待卖家确认',
    (await page.locator('.order-row-top').textContent()).includes('待卖家确认'),
  );
  await shot('order-pending-seller');
  ok(await api('seller', 'POST', '/api/orders/' + o1b.id + '/confirm-settlement'), '主单结算');
  const settled = ok(await api('ops', 'GET', '/api/bootstrap'), '结算后账户').accounts[0];
  check(
    '按装结算 DEDUCT 80,000：总余额 16,400、冻结仅剩买断单 4,000',
    settled.totalFen === 1640000 && settled.reservedFen === 400000,
    JSON.stringify(settled),
  );

  // ---- 2.3 异议与裁决（封签异常单） ----
  const o4 = ok(
    await api('buyer', 'POST', '/api/orders', orderBody('O-DISPUTE', q1, 1000)),
    '异议单下单',
  ).order;
  await sellerFlow(o4.id, {
    plate: '苏B66666',
    load: {
      loadBeforeKg: 15000,
      loadAfterKg: 16000,
      loadTicketNo: 'LT-4',
      loadTicketPhotoRef: 'PHOTO-LOAD-4',
      loadedAt: iso(0),
      sealNo: 'SEAL-4',
      sealPhotoRef: 'PHOTO-SEAL-4',
    },
    unload: {
      unloadBeforeKg: 16000,
      unloadAfterKg: 15010,
      unloadTicketNo: 'UT-4',
      unloadTicketPhotoRef: 'PHOTO-UNLOAD-4',
      unloadedAt: iso(0),
      unloadSealNo: 'SEAL-4-X',
      sealCheck: 'ABNORMAL',
      sealCheckPhotoRef: 'PHOTO-SEALBAD-4',
      sealCheckNote: '封条破损，现场拍照留证',
    },
  });
  ok(
    await api('seller', 'POST', '/api/orders/' + o4.id + '/fulfillment', { settlementKg: 1000 }),
    '异议单提交结算量',
  );
  await goto('page=orders&id=' + o4.id);
  const disputeForm = page.locator('form.trade-form', { hasText: '发起异议' });
  await disputeForm.waitFor();
  const o4Text = await page.locator('#buyer-content').textContent();
  check('封签异常标记 + 封号不一致只读', o4Text.includes('封签异常') && o4Text.includes('不一致'));
  await page.getByLabel('异议理由（必填）').fill('卸货净重差异异常且封条破损，怀疑途中损耗超标');
  await page.getByLabel('证据引用（必填）').fill('PHOTO-DISPUTE-4');
  await shot('dispute-form');
  await disputeForm.locator('button[type=submit]').click();
  await page.getByText('争议详情').waitFor();
  check(
    '异议后状态争议中',
    (await page.locator('.order-row-top').textContent()).includes('争议中'),
  );
  ok(
    await api('seller', 'POST', '/api/orders/' + o4.id + '/dispute-evidence', {
      kind: 'PHOTO',
      ref: 'PHOTO-SELLER-4',
      note: '装货磅单与封签照片齐全',
    }),
    '卖家补证',
  );
  const o4Detail = ok(await api('seller', 'GET', '/api/orders/' + o4.id), '版本读回');
  ok(
    await api('ops', 'POST', '/api/orders/' + o4.id + '/resolve', {
      resolution: 'ADJUST',
      resolvedSettlementKg: 995,
      reasonCategory: 'TICKET_ERROR',
      evidenceRef: 'PHOTO-OPS-4',
      fulfillmentVersion: o4Detail.fulfillmentVersion,
      resolutionNote: '复核磅单后按 995 kg 结算',
    }),
    '运营裁决',
  );
  await goto('page=orders&id=' + o4.id);
  await page.getByText('争议详情').waitFor();
  const resolvedText = await page.locator('#buyer-content').textContent();
  check(
    '证据互见 + 裁决理由可见',
    resolvedText.includes('PHOTO-SELLER-4') &&
      resolvedText.includes('磅单差错') &&
      resolvedText.includes('复核磅单后按 995 kg 结算'),
  );
  check(
    '裁决后按复核量重算（995 kg → 3,980 元）',
    resolvedText.includes('0.995 吨') && resolvedText.includes('3,980.00'),
  );
  check(
    '异议入口不再可用',
    (await page.locator('form.trade-form', { hasText: '发起异议' }).count()) === 0,
  );
  await shot('dispute-resolved');
  await page.getByRole('button', { name: '确认收货', exact: true }).click();
  await page.locator('.buyer-dialog').waitFor();
  await page.locator('.buyer-dialog .button.primary').click();
  await page
    .locator('#buyer-content .trade-notice', { hasText: '已确认收货，等待卖家确认结算' })
    .waitFor();

  // ---- 2.2 待补款缺口与授权文案 ----
  const o5 = ok(
    await api('buyer', 'POST', '/api/orders', orderBody('O-TOPUP', q1, 1000)),
    '补差单下单',
  ).order;
  await sellerFlow(o5.id, {
    plate: '苏C55555',
    load: {
      loadBeforeKg: 15000,
      loadAfterKg: 16003,
      loadTicketNo: 'LT-5',
      loadTicketPhotoRef: 'PHOTO-LOAD-5',
      loadedAt: iso(0),
      sealNo: 'SEAL-5',
      sealPhotoRef: 'PHOTO-SEAL-5',
    },
    unload: {
      unloadBeforeKg: 16003,
      unloadAfterKg: 15003,
      unloadTicketNo: 'UT-5',
      unloadTicketPhotoRef: 'PHOTO-UNLOAD-5',
      unloadedAt: iso(0),
      unloadSealNo: 'SEAL-5',
      sealCheck: 'OK',
    },
  });
  ok(
    await api('seller', 'POST', '/api/orders/' + o5.id + '/fulfillment', { settlementKg: 1003 }),
    '补差单提交结算量',
  );
  await goto('page=orders&id=' + o5.id);
  await page.getByRole('button', { name: '确认收货', exact: true }).waitFor();
  const topUpText = await page.locator('#buyer-content').textContent();
  check(
    '待补款标记 + 缺口 12 元 + 补款指引',
    topUpText.includes('待补款') &&
      topUpText.includes('12.00') &&
      topUpText.includes('请联系运营登记补款'),
  );
  check('补差授权文案', topUpText.includes('确认即授权从可用余额补扣'));
  await shot('order-topup');
  await page.getByRole('button', { name: '确认收货', exact: true }).click();
  await page
    .locator('#buyer-content .trade-notice', { hasText: '已确认收货，等待卖家确认结算' })
    .waitFor();
  check(
    '确认后补差授权额展示',
    (await page.locator('#buyer-content').textContent()).includes('本单补差授权额：12.00 元'),
  );
  await shot('order-topup-authorized');

  // ---- 3.2 arrival_overdue 完成单 ----
  const o6 = ok(
    await api(
      'buyer',
      'POST',
      '/api/orders',
      orderBody('O-OVERDUE', q1, 1000, 'DELIVERY', iso(3000)),
    ),
    '超时单下单',
  ).order;
  await page.waitForTimeout(3200);
  await sellerFlow(o6.id, {
    plate: '苏D44444',
    load: {
      loadBeforeKg: 15000,
      loadAfterKg: 16000,
      loadTicketNo: 'LT-6',
      loadTicketPhotoRef: 'PHOTO-LOAD-6',
      loadedAt: iso(0),
      sealNo: 'SEAL-6',
      sealPhotoRef: 'PHOTO-SEAL-6',
    },
    unload: {
      unloadBeforeKg: 16000,
      unloadAfterKg: 15000,
      unloadTicketNo: 'UT-6',
      unloadTicketPhotoRef: 'PHOTO-UNLOAD-6',
      unloadedAt: iso(0),
      unloadSealNo: 'SEAL-6',
      sealCheck: 'OK',
    },
  });
  ok(
    await api('seller', 'POST', '/api/orders/' + o6.id + '/fulfillment', { settlementKg: 1000 }),
    '超时单提交',
  );
  ok(await api('buyer', 'POST', '/api/orders/' + o6.id + '/confirm-receipt', {}), '超时单确认');
  ok(await api('seller', 'POST', '/api/orders/' + o6.id + '/confirm-settlement'), '超时单结算');
  await goto('page=orders&id=' + o6.id);
  await page.getByText('结算结果').waitFor();
  const overdueText = await page.locator('#buyer-content').textContent();
  check(
    'arrival_overdue 文字+颜色标记',
    overdueText.includes('到站超时') && (await page.locator('.badge.warning').count()) >= 1,
  );
  await shot('order-overdue');

  // ---- 2.1b 验封异常：真实上传留证 + 必填拦截（UI 全流程） ----
  ok(
    await api('ops', 'POST', '/api/deposits', {
      buyerId: 'buyer-01',
      paymentRef: 'PAY-4',
      amountFen: 800000,
      receiptRef: 'R4',
    }),
    '验封异常单补充到账 8,000 元',
  );
  const o7 = ok(
    await api('buyer', 'POST', '/api/orders', orderBody('O-SEALBAD', q1, 1000)),
    '验封异常单下单',
  ).order;
  await sellerFlow(o7.id, {
    plate: '苏F77777',
    load: {
      loadBeforeKg: 15000,
      loadAfterKg: 16000,
      loadTicketNo: 'LT-7',
      loadTicketPhotoRef: 'PHOTO-LOAD-7',
      loadedAt: iso(0),
      sealNo: 'SEAL-7',
      sealPhotoRef: 'PHOTO-SEAL-7',
    },
  });
  await goto('page=orders&id=' + o7.id);
  const badForm = page.locator('form.trade-form', { hasText: '卸货与验封登记' });
  await badForm.waitFor();
  await page.getByLabel('卸前车重（吨）').fill('16');
  await page.getByLabel('卸后车重（吨）').fill('15.01');
  await page.getByLabel('卸货磅单号').fill('UT-7');
  await page.getByLabel('卸货现场封号').fill('SEAL-7-X');
  await page.getByLabel('验封结果').selectOption('ABNORMAL');
  check(
    '验封异常强提示（不阻断流程）',
    await page.getByText('验封异常须上传照片并填写说明').isVisible(),
  );
  await page.getByLabel('验封说明').fill('封条破损，现场拍照留证（真实上传）');
  await badForm.locator('button[type=submit]').click();
  await page.locator('.form-result', { hasText: '请先上传卸货磅单照片' }).waitFor();
  check('缺磅单照片拦截提交', true);
  const png7 = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  );
  const ticket7 = page.locator('.photo-field', { hasText: '卸货磅单照片' });
  await ticket7.locator('input[type=file]').setInputFiles({
    name: 'unload-7.png',
    mimeType: 'image/png',
    buffer: png7,
  });
  await ticket7.locator('.lv-thumb img').waitFor();
  await badForm.locator('button[type=submit]').click();
  await page.locator('.form-result', { hasText: '验封异常须上传验封照片留证' }).waitFor();
  check('异常缺验封照片拦截提交', true);
  const seal7 = page.locator('.photo-field', { hasText: '验封照片' });
  await seal7.locator('input[type=file]').setInputFiles({
    name: 'seal-broken-7.png',
    mimeType: 'image/png',
    buffer: png7,
  });
  await seal7.locator('.lv-thumb img').waitFor();
  await shot('order-unload-abnormal-form');
  await badForm.locator('button[type=submit]').click();
  await page.getByText('当前版本：v3').waitFor();
  const badText = await page.locator('#buyer-content').textContent();
  check(
    '验封异常留证 + 封号不一致只读展示',
    badText.includes('验封异常已留证') && badText.includes('不一致'),
  );
  const badView = ok(await api('seller', 'GET', '/api/orders/' + o7.id), '异常单卖家读回');
  check(
    'sealCheckPhotoRef 为真实上传 ref',
    badView.fulfillments.at(-1).sealCheckPhotoRef.startsWith('/uploads/'),
    badView.fulfillments.at(-1).sealCheckPhotoRef,
  );
  await page.waitForTimeout(900);
  await shot('order-unload-abnormal');

  // ---- 3.2 列表标记 / 角色切换 ----
  await goto('page=orders');
  await page.locator('.order-row').first().waitFor();
  const listText = await page.locator('#buyer-content').textContent();
  check(
    '列表状态与标记齐备',
    listText.includes('已完成') &&
      listText.includes('已撤单') &&
      listText.includes('待卖家确认') &&
      listText.includes('待补款') &&
      listText.includes('封签异常'),
  );
  await shot('orders-list');
  await page.getByRole('link', { name: '卖家后台' }).click();
  await page.waitForURL('**/?page=sources**');
  await page.locator('#page-content').waitFor();
  const sellerText = await page.locator('body').textContent();
  check(
    '角色切换撤下买家数据',
    !sellerText.includes('在途冻结明细') && !sellerText.includes('课堂买家 A'),
  );
  await shot('role-switch-seller');
});

await browser.close();
console.log('用例 ' + results.length + ' 项全部通过。截图目录：' + dir);
