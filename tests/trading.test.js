import assert from 'node:assert/strict';
import test from 'node:test';

import {
  JPEG,
  PNG,
  WEBP,
  acceptAndStart,
  createClock,
  createHarness,
  createTrip,
  deposit,
  isoAfter,
  placeOrder,
  publishQuote,
  uploadImage,
} from './trading-helpers.js';

const HOUR = 60 * 60 * 1000;

test('S-01 配送主流程：按装结算、差异率恰为 0.5%、幂等与运营对账', async (t) => {
  const clock = createClock();
  const h = await createHarness(t, { clock });
  const api = (role, path, options) => h.request(role, path, options);

  // 初始余额为 0。
  const initialBuyer = await api('buyer', '/api/bootstrap', { status: 200 });
  assert.deepEqual(
    {
      totalFen: initialBuyer.account.totalFen,
      reservedFen: initialBuyer.account.reservedFen,
      availableFen: initialBuyer.account.availableFen,
    },
    { totalFen: 0, reservedFen: 0, availableFen: 0 },
  );

  // 运营登记到账；重复登记同内容幂等，不同内容冲突。
  const first = await api('ops', '/api/deposits', {
    method: 'POST',
    body: { buyerId: 'buyer-01', paymentNo: 'PAY-001', amountYuan: '80000' },
    status: 201,
  });
  assert.equal(first.record.amountFen, 8_000_000);
  assert.equal(first.record.status, 'VALID');
  assert.deepEqual(first.account, {
    ...first.account,
    totalFen: 8_000_000,
    reservedFen: 0,
    availableFen: 8_000_000,
  });
  const duplicateDeposit = await api('ops', '/api/deposits', {
    method: 'POST',
    body: { buyerId: 'buyer-01', paymentNo: 'PAY-001', amountYuan: '80000.00' },
    status: 200,
  });
  assert.equal(duplicateDeposit.duplicate, true);
  assert.equal(duplicateDeposit.record.id, first.record.id);
  assert.equal(duplicateDeposit.account.totalFen, 8_000_000);
  const conflictDeposit = await api('ops', '/api/deposits', {
    method: 'POST',
    body: { buyerId: 'buyer-01', paymentNo: 'PAY-001', amountYuan: '8000' },
    status: 409,
  });
  assert.equal(conflictDeposit.error.code, 'CONFLICT');
  assert.match(conflictDeposit.error.message, /冲正/);

  // 卖家发布报价。
  const quote = await publishQuote(h, { price: '3800', tons: '50' });
  assert.equal(quote.exFactoryFenPerTon, 380_000);
  assert.equal(quote.availableKg, 50_000);
  assert.equal(quote.occupiedKg, 0);
  assert.equal(quote.soldKg, 0);
  assert.equal(quote.remainingKg, 50_000);
  assert.equal(quote.status, 'ACTIVE');
  assert.deepEqual(quote.revisions, []);

  // 买家查价：配送与自提。
  const deliveryQuotes = await api(
    'buyer',
    '/api/quotes?pickupType=DELIVERY&deliveryAddressId=address-01',
    { status: 200 },
  );
  assert.equal(deliveryQuotes.pickupType, 'DELIVERY');
  assert.equal(deliveryQuotes.deliveryAddressId, 'address-01');
  assert.equal(deliveryQuotes.quotes.length, 1);
  const deliveryQuote = deliveryQuotes.quotes[0];
  assert.equal(deliveryQuote.exFactoryFenPerTon, 380_000);
  assert.equal(deliveryQuote.freightFenPerTon, 20_000);
  assert.equal(deliveryQuote.arrivalFenPerTon, 400_000);
  assert.equal(deliveryQuote.unitPriceFenPerTon, 400_000);
  assert.equal(deliveryQuote.remainingKg, 50_000);
  assert.equal(deliveryQuote.sellerName, '课堂卖家 A');
  assert.equal(deliveryQuote.sourceSiteName, '启海课堂 LNG 接收站');
  const selfQuotes = await api('buyer', '/api/quotes?pickupType=SELF_PICKUP', { status: 200 });
  assert.equal(selfQuotes.deliveryAddressId, null);
  assert.equal(selfQuotes.quotes.length, 1);
  assert.equal(selfQuotes.quotes[0].freightFenPerTon, 0);
  assert.equal(selfQuotes.quotes[0].arrivalFenPerTon, null);
  assert.equal(selfQuotes.quotes[0].unitPriceFenPerTon, 380_000);

  // 下单前时间校验。
  for (const [requiredTime, message] of [
    [isoAfter(clock, 0), /晚于当前/],
    [isoAfter(clock, -60_000), /晚于当前/],
    [isoAfter(clock, 24 * HOUR + 60_000), /有效期/],
  ]) {
    const bad = await api('buyer', '/api/orders', {
      method: 'POST',
      body: {
        requestKey: 'REQ-BAD-' + message.source,
        quoteId: quote.id,
        pickupType: 'DELIVERY',
        deliveryAddressId: 'address-01',
        purchaseTons: '20',
        requiredTime,
        confirmedAmountYuan: '80000',
      },
      status: 400,
    });
    assert.equal(bad.error.code, 'INVALID_INPUT');
    assert.match(bad.error.message, message);
  }

  // 买家下单 REQ-001。
  const requiredTime = isoAfter(clock, HOUR);
  const orderPayload = {
    requestKey: 'REQ-001',
    quoteId: quote.id,
    pickupType: 'DELIVERY',
    deliveryAddressId: 'address-01',
    purchaseTons: '20',
    requiredTime,
    confirmedAmountYuan: '80000',
  };
  const created = await api('buyer', '/api/orders', {
    method: 'POST',
    body: orderPayload,
    status: 201,
  });
  const order = created.order;
  assert.equal(order.status, 'PENDING_ACCEPT');
  assert.equal(order.pickupType, 'DELIVERY');
  assert.equal(order.unitPriceFenPerTon, 400_000);
  assert.equal(order.estimatedFen, 8_000_000);
  assert.equal(order.purchaseKg, 20_000);
  assert.equal(order.requiredTime, requiredTime);
  assert.equal(order.acceptDeadlineAt, new Date(clock.ms() + 1440 * 60_000).toISOString());
  assert.equal(order.latestVersion, 0);
  assert.equal(order.returnUsed, false);
  assert.equal(order.deliveryAddress.name, '太仓课堂收货站');
  assert.equal(order.deliveryAddress.address, '太仓市 · 太仓示范用气区 1 号');
  assert.equal(order.deliveryAddress.region, '江苏省 苏州市 太仓市');
  assert.equal(order.sourceSite.name, '启海课堂 LNG 接收站');
  assert.equal(created.account.reservedFen, 8_000_000);
  assert.equal(created.account.availableFen, 0);

  // 幂等重放：规范化金额/吨数后仍是同一请求。
  const replay = await api('buyer', '/api/orders', {
    method: 'POST',
    body: {
      ...orderPayload,
      requiredTime: new Date(requiredTime).toISOString(),
      purchaseTons: '20.000',
      confirmedAmountYuan: '80000.00',
    },
    status: 200,
  });
  assert.equal(replay.duplicate, true);
  assert.equal(replay.order.orderNo, order.orderNo);
  assert.equal(replay.account.reservedFen, 8_000_000);
  const byRequest = await api('buyer', '/api/orders/by-request/REQ-001', { status: 200 });
  assert.equal(byRequest.order.orderNo, order.orderNo);
  assert.equal(byRequest.account.reservedFen, 8_000_000);
  const sameKeyDifferent = await api('buyer', '/api/orders', {
    method: 'POST',
    body: { ...orderPayload, purchaseTons: '10', confirmedAmountYuan: '40000' },
    status: 409,
  });
  assert.equal(sameKeyDifferent.error.code, 'CONFLICT');
  const unknownRequest = await api('buyer', '/api/orders/by-request/REQ-UNKNOWN', { status: 404 });
  assert.equal(unknownRequest.error.code, 'NOT_FOUND');

  // 资金与可供量：仅 1 单、1 条冻结、占用 20 吨。
  const buyerOrders = await api('buyer', '/api/orders', { status: 200 });
  assert.equal(buyerOrders.orders.length, 1);
  const listItem = buyerOrders.orders[0];
  assert.equal(listItem.orderNo, order.orderNo);
  assert.equal(listItem.pickupType, 'DELIVERY');
  assert.equal(listItem.status, 'PENDING_ACCEPT');
  assert.equal(listItem.sourceSiteName, '启海课堂 LNG 接收站');
  assert.equal(listItem.deliveryName, '太仓课堂收货站');
  assert.equal(listItem.deliveryRegion, '江苏省 苏州市 太仓市');
  assert.equal(listItem.purchaseKg, 20_000);
  assert.equal(listItem.unitPriceFenPerTon, 400_000);
  assert.equal(listItem.estimatedFen, 8_000_000);
  assert.equal(listItem.requiredTime, requiredTime);
  assert.equal(listItem.acceptDeadlineAt, order.acceptDeadlineAt);
  assert.equal(listItem.latestVersion, 0);
  const sellerOrders = await api('seller', '/api/orders', { status: 200 });
  assert.equal(sellerOrders.orders.length, 1);
  assert.equal(sellerOrders.orders[0].orderNo, order.orderNo);
  assert.equal(sellerOrders.orders[0].acceptDeadlineAt, order.acceptDeadlineAt);
  const sellerQuotes = await api('seller', '/api/quotes', { status: 200 });
  assert.equal(sellerQuotes.quotes[0].occupiedKg, 20_000);
  assert.equal(sellerQuotes.quotes[0].remainingKg, 30_000);
  const buyerDetail = await api('buyer', `/api/orders/${order.orderNo}`, { status: 200 });
  assert.equal(buyerDetail.account.reservedFen, 8_000_000);
  assert.equal(buyerDetail.order.acceptDeadlineAt, order.acceptDeadlineAt);

  // 卖家视图不泄露买家余额、坐标或其他收货地。
  const sellerDetail = await api('seller', `/api/orders/${order.orderNo}`, { status: 200 });
  assert.equal(sellerDetail.account, undefined);
  const sellerDetailText = JSON.stringify(sellerDetail);
  for (const secret of [
    'availableFen',
    'reservedFen',
    'totalFen',
    'latitude',
    'longitude',
    'wechatLocation',
    'address-02',
    'address-03',
  ]) {
    assert.ok(!sellerDetailText.includes(secret), secret);
  }

  // 权限：他人与运营不可读取或操作订单。
  const buyerAsOps = await api('ops', `/api/orders/${order.orderNo}`, { status: 403 });
  assert.equal(buyerAsOps.error.code, 'FORBIDDEN');
  await api('buyer', `/api/orders/${order.orderNo}/accept`, {
    method: 'POST',
    body: {},
    status: 403,
  });
  await api('seller', `/api/orders/${order.orderNo}/buyer-confirm`, {
    method: 'POST',
    body: { version: 1, acknowledged: true },
    status: 403,
  });

  // 卖家接单、开始配送。
  const accepted = await api('seller', `/api/orders/${order.orderNo}/accept`, {
    method: 'POST',
    body: {},
    status: 200,
  });
  assert.equal(accepted.order.status, 'ACCEPTED');
  assert.ok(accepted.order.acceptedAt);
  await api('seller', `/api/orders/${order.orderNo}/start`, {
    method: 'POST',
    body: {},
    status: 200,
  });

  // 车次履约：报备 → 装货 → 铅封 → 在途 → 验封 → 卸货。
  const trip = await createTrip(h, 'seller', order.orderNo);
  assert.equal(trip.seq, 1);
  assert.equal(trip.reportStatus, 'VERIFIED');
  assert.equal(trip.plateNo, '苏E12345');

  const loaded = await api('seller', `/api/orders/${order.orderNo}/trips/${trip.id}/load`, {
    method: 'PUT',
    body: { weightTons: '20', tickets: [{ ticketNo: 'BZ-001', description: '装货磅单' }] },
    status: 200,
  });
  assert.equal(loaded.trip.loadedWeightKg, 20_000);
  assert.equal(loaded.trip.loadTickets.length, 1);
  assert.deepEqual(loaded.notice, []);

  const sealUpload = await uploadImage(h, order.orderNo, trip.id, 'SEAL', JPEG);
  assert.equal(sealUpload.status, 201, JSON.stringify(sealUpload.data));
  assert.equal(sealUpload.data.purpose, 'SEAL');
  assert.equal(sealUpload.data.mime, 'image/jpeg');
  assert.equal(sealUpload.data.sizeBytes, JPEG.length);
  assert.equal(sealUpload.data.url, '/api/attachments/' + sealUpload.data.id);
  const sealed = await api('seller', `/api/orders/${order.orderNo}/trips/${trip.id}/seal`, {
    method: 'PUT',
    body: { sealNo: 'SF-001', photoAttachmentId: sealUpload.data.id },
    status: 200,
  });
  assert.equal(sealed.trip.sealNo, 'SF-001');
  assert.equal(sealed.trip.sealPhoto.id, sealUpload.data.id);
  assert.ok(sealed.trip.sealAt);

  const depart = await api('seller', `/api/orders/${order.orderNo}/trips/${trip.id}/transit`, {
    method: 'POST',
    body: { type: 'DEPART', location: '启海港区' },
    status: 200,
  });
  assert.equal(depart.trip.transitEvents.length, 1);
  const transit = await api('seller', `/api/orders/${order.orderNo}/trips/${trip.id}/transit`, {
    method: 'POST',
    body: { type: 'TRANSIT', location: '途经济南', note: '路况正常' },
    status: 200,
  });
  assert.equal(transit.trip.transitEvents.length, 2);
  const arrived = await api('seller', `/api/orders/${order.orderNo}/trips/${trip.id}/transit`, {
    method: 'POST',
    body: { type: 'ARRIVE', location: '太仓港区' },
    status: 200,
  });
  assert.ok(arrived.trip.arrivedAt);
  assert.equal(arrived.trip.transitEvents.length, 3);

  const checked = await api('seller', `/api/orders/${order.orderNo}/trips/${trip.id}/seal-check`, {
    method: 'PUT',
    body: { result: 'NORMAL' },
    status: 200,
  });
  assert.equal(checked.trip.sealCheckResult, 'NORMAL');
  assert.equal(checked.trip.sealCheckNote, null);
  assert.ok(checked.trip.sealCheckedAt);

  const unloaded = await api('seller', `/api/orders/${order.orderNo}/trips/${trip.id}/unload`, {
    method: 'PUT',
    body: { weightTons: '19.9', tickets: [{ ticketNo: 'XZ-001', description: '卸货磅单' }] },
    status: 200,
  });
  assert.equal(unloaded.trip.unloadedWeightKg, 19_900);
  assert.equal(unloaded.trip.unloadTickets.length, 1);

  // 买家与卖家读到相同的车次与照片元数据。
  const tripBuyerView = await api('buyer', `/api/orders/${order.orderNo}`, { status: 200 });
  assert.equal(tripBuyerView.order.trips.length, 1);
  assert.equal(tripBuyerView.order.trips[0].sealPhoto.url, sealUpload.data.url);
  assert.equal(tripBuyerView.order.trips[0].loadTickets[0].ticketNo, 'BZ-001');

  // 提交交割资料：按装结算 20 吨，差异率恰为 0.5%，不属超差。
  const submitted = await api('seller', `/api/orders/${order.orderNo}/submit`, {
    method: 'POST',
    body: {},
    status: 200,
  });
  const submittedOrder = submitted.order;
  assert.equal(submittedOrder.status, 'PENDING_BUYER_CONFIRM');
  assert.equal(submittedOrder.latestVersion, 1);
  assert.ok(submittedOrder.submittedAt);
  const version = submittedOrder.latestVersionDetail;
  assert.equal(version.version, 1);
  assert.equal(version.loadedTotalKg, 20_000);
  assert.equal(version.unloadedTotalKg, 19_900);
  assert.equal(version.settlementKg, 20_000);
  assert.equal(version.settlementFen, 8_000_000);
  assert.equal(version.orderDiffRate, 0.005);
  assert.equal(version.orderDiffRatePercent, 0.5);
  assert.equal(version.overTolerance, false);
  assert.equal(version.diffNote, null);
  assert.equal(version.hasSealIssue, false);
  assert.equal(version.tripDiffRates.length, 1);
  assert.equal(version.tripDiffRates[0].overTolerance, false);
  assert.equal(version.tripDiffRates[0].diffRate, 0.005);
  assert.equal(version.snapshot.trips.length, 1);
  const afterSubmit = await api('buyer', `/api/orders/${order.orderNo}`, { status: 200 });
  assert.equal(afterSubmit.account.reservedFen, 8_000_000);
  assert.equal(afterSubmit.account.availableFen, 0);

  // 买家确认收货（版本 v1，无需勾选）。
  const confirmed = await api('buyer', `/api/orders/${order.orderNo}/buyer-confirm`, {
    method: 'POST',
    body: { version: 1, acknowledged: false },
    status: 200,
  });
  assert.equal(confirmed.order.status, 'PENDING_SELLER_CONFIRM');
  assert.equal(confirmed.order.buyerConfirmedVersion, 1);
  assert.ok(confirmed.order.buyerConfirmedAt);
  const beforeFinal = await api('buyer', `/api/orders/${order.orderNo}`, { status: 200 });
  assert.equal(beforeFinal.account.reservedFen, 8_000_000);

  // 卖家最终确认：扣款一次、解冻、结清占用与成交。
  const completed = await api('seller', `/api/orders/${order.orderNo}/final-confirm`, {
    method: 'POST',
    body: {},
    status: 200,
  });
  assert.equal(completed.order.status, 'COMPLETED');
  assert.equal(completed.order.completedByRole, 'SELLER');
  assert.ok(completed.order.completedAt);
  const buyerAfter = await api('buyer', '/api/orders/' + order.orderNo, { status: 200 });
  assert.equal(buyerAfter.account.totalFen, 0);
  assert.equal(buyerAfter.account.reservedFen, 0);
  assert.equal(buyerAfter.account.availableFen, 0);
  const quoteAfter = (await api('seller', '/api/quotes', { status: 200 })).quotes.find(
    (item) => item.id === quote.id,
  );
  assert.equal(quoteAfter.occupiedKg, 0);
  assert.equal(quoteAfter.soldKg, 20_000);
  assert.equal(quoteAfter.remainingKg, 30_000);

  // 重复最终确认幂等：不重复扣款、不新增流水、不重复结清。
  const replayFinal = await api('seller', `/api/orders/${order.orderNo}/final-confirm`, {
    method: 'POST',
    body: {},
    status: 200,
  });
  assert.equal(replayFinal.order.status, 'COMPLETED');
  assert.equal(replayFinal.duplicate, true);
  const buyerAfterReplay = await api('buyer', '/api/orders/' + order.orderNo, { status: 200 });
  assert.equal(buyerAfterReplay.account.totalFen, 0);
  assert.equal(buyerAfterReplay.account.reservedFen, 0);
  const quoteAfterReplay = (await api('seller', '/api/quotes', { status: 200 })).quotes.find(
    (item) => item.id === quote.id,
  );
  assert.equal(quoteAfterReplay.occupiedKg, 0);
  assert.equal(quoteAfterReplay.soldKg, 20_000);

  // 时间线完整且详情字段齐全。
  const timelineTypes = buyerAfterReplay.order.timeline.map((item) => item.type);
  assert.deepEqual(timelineTypes, [
    'ORDER_CREATED',
    'ACCEPTED',
    'STARTED',
    'SUBMITTED',
    'BUYER_CONFIRMED',
    'FINAL_CONFIRMED',
  ]);
  for (const item of buyerAfterReplay.order.timeline) {
    assert.equal(typeof item.detail, 'string');
    assert.ok(item.detail.length > 0);
    assert.ok(item.label);
  }

  // 运营流水查询：按付款单号、订单号、类型、买家。
  const byPayment = await api('ops', '/api/ledger?paymentNo=PAY-001', { status: 200 });
  assert.equal(byPayment.entries.length, 1);
  assert.equal(byPayment.entries[0].type, 'DEPOSIT');
  assert.equal(byPayment.entries[0].amountFen, 8_000_000);
  assert.equal(byPayment.entries[0].totalDeltaFen, 8_000_000);
  assert.equal(byPayment.entries[0].reservedDeltaFen, 0);
  assert.equal(byPayment.entries[0].reference, 'PAY-001');
  assert.equal(byPayment.deposits.length, 1);
  assert.equal(byPayment.deposits[0].status, 'VALID');
  assert.equal(byPayment.deposits[0].buyerName, '课堂买家 A');
  const byOrder = await api('ops', '/api/ledger?orderNo=' + order.orderNo, { status: 200 });
  assert.deepEqual(
    byOrder.entries.map((entry) => entry.type),
    ['FREEZE', 'CHARGE'],
  );
  assert.equal(byOrder.entries[0].amountFen, 8_000_000);
  assert.equal(byOrder.entries[0].reservedDeltaFen, 8_000_000);
  assert.equal(byOrder.entries[0].orderNo, order.orderNo);
  assert.equal(byOrder.entries[0].orderStatus, 'COMPLETED');
  assert.equal(byOrder.entries[1].amountFen, 8_000_000);
  assert.equal(byOrder.entries[1].totalDeltaFen, -8_000_000);
  assert.equal(byOrder.entries[1].reservedDeltaFen, -8_000_000);
  assert.equal(byOrder.deposits.length, 0);
  const charges = await api('ops', '/api/ledger?type=CHARGE&buyerId=buyer-01', { status: 200 });
  assert.equal(charges.entries.length, 1);
  const none = await api('ops', '/api/ledger?paymentNo=NOT-EXISTS', { status: 200 });
  assert.deepEqual(none, { entries: [], deposits: [] });
  const badType = await api('ops', '/api/ledger?type=UNKNOWN', { status: 400 });
  assert.equal(badType.error.code, 'INVALID_INPUT');

  // 运营订单兜底摘要与列表：字段齐全且脱敏。
  const opsDetail = await api('ops', '/api/ops/orders/' + order.orderNo, { status: 200 });
  assert.equal(opsDetail.order.orderNo, order.orderNo);
  assert.equal(opsDetail.order.status, 'COMPLETED');
  assert.equal(opsDetail.order.buyerName, '课堂买家 A');
  assert.equal(opsDetail.order.sellerName, '课堂卖家 A');
  assert.equal(opsDetail.order.pickupType, 'DELIVERY');
  assert.equal(opsDetail.order.purchaseKg, 20_000);
  assert.equal(opsDetail.order.unitPriceFenPerTon, 400_000);
  assert.equal(opsDetail.order.estimatedFen, 8_000_000);
  assert.equal(opsDetail.order.latestVersion, 1);
  assert.equal(opsDetail.order.buyerConfirmedVersion, 1);
  assert.equal(opsDetail.order.loadedTotalKg, 20_000);
  assert.equal(opsDetail.order.unloadedTotalKg, 19_900);
  assert.equal(opsDetail.order.settlementKg, 20_000);
  assert.equal(opsDetail.order.settlementFen, 8_000_000);
  assert.equal(opsDetail.order.completedByRole, 'SELLER');
  assert.equal(opsDetail.account.totalFen, 0);
  assert.equal(opsDetail.account.reservedFen, 0);
  assert.deepEqual(
    opsDetail.entries.map((entry) => entry.type),
    ['FREEZE', 'CHARGE'],
  );
  const opsText = JSON.stringify(opsDetail);
  for (const secret of [
    '太仓课堂收货站',
    '太仓示范用气区',
    '苏E12345',
    '张三',
    '13800138000',
    'BZ-001',
    'XZ-001',
    'SF-001',
    '/api/attachments',
    'deliveryAddress',
    'plateNo',
  ]) {
    assert.ok(!opsText.includes(secret), secret);
  }
  const opsList = await api('ops', '/api/ops/orders?status=COMPLETED', { status: 200 });
  assert.equal(opsList.orders.length, 1);
  assert.equal(opsList.orders[0].orderNo, order.orderNo);
  assert.equal(
    (await api('ops', '/api/ops/orders?status=PENDING_ACCEPT', { status: 200 })).orders.length,
    0,
  );
  await api('ops', '/api/ops/orders?status=BAD', { status: 400 });
  await api('ops', '/api/ops/orders/ORD-NOT-EXISTS', { status: 404 });

  // 运营与买家余额一致。
  const opsAccounts = await api('ops', '/api/deposits', { status: 200 });
  assert.equal(opsAccounts.records.length, 1);
  assert.deepEqual(opsAccounts.accounts[0].totalFen, buyerAfter.account.totalFen);
  assert.deepEqual(opsAccounts.accounts[0].reservedFen, buyerAfter.account.reservedFen);
  assert.deepEqual(opsAccounts.accounts[0].availableFen, buyerAfter.account.availableFen);
});

test('S-02 按卸结算、超差说明、退回一次、重提版本校验与勾选', async (t) => {
  const clock = createClock();
  const h = await createHarness(t, {
    clock,
    before(db) {
      db.exec("UPDATE contracts SET settlement_basis = 'UNLOADED_WEIGHT' WHERE id = 'contract-01'");
    },
  });
  const api = (role, path, options) => h.request(role, path, options);

  await deposit(h, { paymentNo: 'PAY-002', amountYuan: '80000' });
  const quote = await publishQuote(h, { price: '3800', tons: '50' });
  const orderPayload = {
    requestKey: 'REQ-002',
    quoteId: quote.id,
    pickupType: 'DELIVERY',
    deliveryAddressId: 'address-01',
    purchaseTons: '20',
    requiredTime: isoAfter(clock, HOUR),
    confirmedAmountYuan: '80000',
  };
  const created = await placeOrder(h, orderPayload, 201);
  const orderNo = created.order.orderNo;
  await acceptAndStart(h, orderNo);

  const trip = await createTrip(h, 'seller', orderNo);
  await api('seller', `/api/orders/${orderNo}/trips/${trip.id}/load`, {
    method: 'PUT',
    body: { weightTons: '20', tickets: [{ ticketNo: 'BZ-002', description: '装货磅单' }] },
    status: 200,
  });
  const sealUpload = await uploadImage(h, orderNo, trip.id, 'SEAL', PNG);
  assert.equal(sealUpload.data.mime, 'image/png');
  await api('seller', `/api/orders/${orderNo}/trips/${trip.id}/seal`, {
    method: 'PUT',
    body: { sealNo: 'SF-002', photoAttachmentId: sealUpload.data.id },
    status: 200,
  });
  await api('seller', `/api/orders/${orderNo}/trips/${trip.id}/transit`, {
    method: 'POST',
    body: { type: 'DEPART', location: '启海港区' },
    status: 200,
  });
  await api('seller', `/api/orders/${orderNo}/trips/${trip.id}/transit`, {
    method: 'POST',
    body: { type: 'ARRIVE', location: '太仓港区' },
    status: 200,
  });
  await api('seller', `/api/orders/${orderNo}/trips/${trip.id}/seal-check`, {
    method: 'PUT',
    body: { result: 'NORMAL' },
    status: 200,
  });
  await api('seller', `/api/orders/${orderNo}/trips/${trip.id}/unload`, {
    method: 'PUT',
    body: { weightTons: '19.8', tickets: [{ ticketNo: 'XZ-002', description: '卸货磅单' }] },
    status: 200,
  });

  // 整单差异率 1% > 0.5%：未填差异说明被拒绝，订单保持履约中且不生成版本。
  const noNote = await api('seller', `/api/orders/${orderNo}/submit`, {
    method: 'POST',
    body: {},
    status: 400,
  });
  assert.equal(noNote.error.code, 'INVALID_INPUT');
  assert.equal(noNote.error.details.overTolerance, true);
  assert.equal(noNote.error.details.orderDiffRate, 0.01);
  const stillDelivery = await api('seller', `/api/orders/${orderNo}`, { status: 200 });
  assert.equal(stillDelivery.order.status, 'IN_DELIVERY');
  assert.equal(stillDelivery.order.latestVersion, 0);

  // 填写差异说明后提交成功：按卸结算 19.8 吨，金额 79,200.00 元。
  const submitted = await api('seller', `/api/orders/${orderNo}/submit`, {
    method: 'POST',
    body: { diffNote: '卸货站地磅读数偏低' },
    status: 200,
  });
  assert.equal(submitted.order.status, 'PENDING_BUYER_CONFIRM');
  assert.equal(submitted.order.latestVersion, 1);
  const v1 = submitted.order.latestVersionDetail;
  assert.equal(v1.settlementKg, 19_800);
  assert.equal(v1.settlementFen, 7_920_000);
  assert.equal(v1.orderDiffRate, 0.01);
  assert.equal(v1.overTolerance, true);
  assert.equal(v1.diffNote, '卸货站地磅读数偏低');

  // 超差未勾选已阅知：拒绝确认。
  const noAck = await api('buyer', `/api/orders/${orderNo}/buyer-confirm`, {
    method: 'POST',
    body: { version: 1, acknowledged: false },
    status: 409,
  });
  assert.equal(noAck.error.code, 'ACK_REQUIRED');
  const stillPending = await api('buyer', `/api/orders/${orderNo}`, { status: 200 });
  assert.equal(stillPending.order.status, 'PENDING_BUYER_CONFIRM');

  // 买家退回一次并填写原因。
  const returned = await api('buyer', `/api/orders/${orderNo}/buyer-return`, {
    method: 'POST',
    body: { version: 1, reason: '卸货凭证编号需更正' },
    status: 200,
  });
  assert.equal(returned.order.status, 'IN_DELIVERY');
  assert.equal(returned.order.returnUsed, true);
  assert.equal(returned.order.buyerConfirmedVersion, null);
  assert.equal(returned.order.returnRecord.reason, '卸货凭证编号需更正');
  assert.equal(returned.order.returnRecord.versionNumber, 1);
  assert.equal(returned.order.returnRecord.snapshot.settlementFen, 7_920_000);
  assert.equal(returned.order.returnRecord.snapshot.overTolerance, true);
  const afterReturn = await api('buyer', `/api/orders/${orderNo}`, { status: 200 });
  assert.equal(afterReturn.account.reservedFen, 8_000_000);
  assert.equal(afterReturn.account.availableFen, 0);

  // 卖家修正卸货凭证编号后重新提交为 v2。
  const fixedUnload = await api('seller', `/api/orders/${orderNo}/trips/${trip.id}/unload`, {
    method: 'PUT',
    body: { weightTons: '19.8', tickets: [{ ticketNo: 'XZ-002A', description: '卸货磅单更正' }] },
    status: 200,
  });
  assert.equal(fixedUnload.trip.unloadTickets[0].ticketNo, 'XZ-002A');
  const resubmitted = await api('seller', `/api/orders/${orderNo}/submit`, {
    method: 'POST',
    body: { diffNote: '卸货站地磅读数偏低' },
    status: 200,
  });
  assert.equal(resubmitted.order.latestVersion, 2);
  assert.equal(resubmitted.order.returnUsed, true);

  // 旧版本 v1 页面确认或退回：409 STALE_VERSION，状态与资金不变。
  const staleConfirm = await api('buyer', `/api/orders/${orderNo}/buyer-confirm`, {
    method: 'POST',
    body: { version: 1, acknowledged: true },
    status: 409,
  });
  assert.equal(staleConfirm.error.code, 'STALE_VERSION');
  assert.equal(staleConfirm.error.details.latestVersion, 2);
  const staleReturn = await api('buyer', `/api/orders/${orderNo}/buyer-return`, {
    method: 'POST',
    body: { version: 1, reason: '旧页面退回' },
    status: 409,
  });
  assert.equal(staleReturn.error.code, 'STALE_VERSION');

  // 第二次退回：409 RETURN_USED。
  const secondReturn = await api('buyer', `/api/orders/${orderNo}/buyer-return`, {
    method: 'POST',
    body: { version: 2, reason: '再次退回' },
    status: 409,
  });
  assert.equal(secondReturn.error.code, 'RETURN_USED');
  assert.match(secondReturn.error.message, /一次/);

  // v2 仍需勾选已阅知；勾选后确认成功并记录确认版本号 v2。
  const v2NoAck = await api('buyer', `/api/orders/${orderNo}/buyer-confirm`, {
    method: 'POST',
    body: { version: 2 },
    status: 409,
  });
  assert.equal(v2NoAck.error.code, 'ACK_REQUIRED');
  const v2Confirmed = await api('buyer', `/api/orders/${orderNo}/buyer-confirm`, {
    method: 'POST',
    body: { version: 2, acknowledged: true },
    status: 200,
  });
  assert.equal(v2Confirmed.order.status, 'PENDING_SELLER_CONFIRM');
  assert.equal(v2Confirmed.order.buyerConfirmedVersion, 2);
  const v2ConfirmedAgain = await api('buyer', `/api/orders/${orderNo}/buyer-confirm`, {
    method: 'POST',
    body: { version: 2, acknowledged: true },
    status: 409,
  });
  assert.equal(v2ConfirmedAgain.error.code, 'STATE_CONFLICT');

  // 最终确认：扣款 79,200.00，解冻 80,000.00，余额 800.00，占用转成交 19.8 吨释放 0.2 吨。
  const completed = await api('seller', `/api/orders/${orderNo}/final-confirm`, {
    method: 'POST',
    body: {},
    status: 200,
  });
  assert.equal(completed.order.status, 'COMPLETED');
  const buyer = await api('buyer', `/api/orders/${orderNo}`, { status: 200 });
  assert.equal(buyer.account.totalFen, 80_000);
  assert.equal(buyer.account.reservedFen, 0);
  assert.equal(buyer.account.availableFen, 80_000);
  const quoteAfter = (await api('seller', '/api/quotes', { status: 200 })).quotes.find(
    (item) => item.id === quote.id,
  );
  assert.equal(quoteAfter.occupiedKg, 0);
  assert.equal(quoteAfter.soldKg, 19_800);
  assert.equal(quoteAfter.remainingKg, 30_200);

  // 流水与运营对账摘要。
  const ledger = await api('ops', '/api/ledger?orderNo=' + orderNo, { status: 200 });
  assert.deepEqual(
    ledger.entries.map((entry) => entry.type),
    ['FREEZE', 'CHARGE'],
  );
  assert.equal(ledger.entries[0].amountFen, 8_000_000);
  assert.equal(ledger.entries[1].amountFen, 7_920_000);
  assert.equal(ledger.entries[1].reservedDeltaFen, -8_000_000);
  const opsDetail = await api('ops', '/api/ops/orders/' + orderNo, { status: 200 });
  assert.equal(opsDetail.order.purchaseKg, 20_000);
  assert.equal(opsDetail.order.unitPriceFenPerTon, 400_000);
  assert.equal(opsDetail.order.latestVersion, 2);
  assert.equal(opsDetail.order.buyerConfirmedVersion, 2);
  assert.equal(opsDetail.order.settlementKg, 19_800);
  assert.equal(opsDetail.order.settlementFen, 7_920_000);
  assert.equal(opsDetail.order.overTolerance, true);
  assert.equal(opsDetail.order.diffNote, '卸货站地磅读数偏低');
  assert.equal(opsDetail.order.returnRecord.versionNumber, 1);
  assert.equal(opsDetail.order.returnRecord.reason, '卸货凭证编号需更正');
  const opsText = JSON.stringify(opsDetail);
  for (const secret of [
    '太仓课堂收货站',
    'XZ-002A',
    '苏E12345',
    '13800138000',
    '/api/attachments',
  ]) {
    assert.ok(!opsText.includes(secret), secret);
  }
});

test('S-03 一单多车自提：报备核验、装货锁定、凭证查重与按装结算', async (t) => {
  const clock = createClock();
  const h = await createHarness(t, { clock });
  const api = (role, path, options) => h.request(role, path, options);

  await deposit(h, { paymentNo: 'PAY-003', amountYuan: '152000' });
  const quote = await publishQuote(h, { price: '3800', tons: '50' });
  const selfQuotes = await api('buyer', '/api/quotes?pickupType=SELF_PICKUP', { status: 200 });
  assert.equal(selfQuotes.quotes.length, 1);
  assert.equal(selfQuotes.quotes[0].unitPriceFenPerTon, 380_000);
  assert.equal(selfQuotes.quotes[0].freightFenPerTon, 0);
  const deliveryQuotes = await api(
    'buyer',
    '/api/quotes?pickupType=DELIVERY&deliveryAddressId=address-01',
    { status: 200 },
  );
  assert.equal(deliveryQuotes.quotes[0].unitPriceFenPerTon, 400_000);

  // 自提订单带收货地被拒绝。
  const withAddress = await api('buyer', '/api/orders', {
    method: 'POST',
    body: {
      requestKey: 'REQ-003-BAD',
      quoteId: quote.id,
      pickupType: 'SELF_PICKUP',
      deliveryAddressId: 'address-01',
      purchaseTons: '40',
      requiredTime: isoAfter(clock, HOUR),
      confirmedAmountYuan: '152000',
    },
    status: 400,
  });
  assert.equal(withAddress.error.code, 'INVALID_INPUT');

  const created = await placeOrder(
    h,
    {
      requestKey: 'REQ-003',
      quoteId: quote.id,
      pickupType: 'SELF_PICKUP',
      purchaseTons: '40',
      requiredTime: isoAfter(clock, HOUR),
      confirmedAmountYuan: '152000',
    },
    201,
  );
  const order = created.order;
  const orderNo = order.orderNo;
  assert.equal(order.pickupType, 'SELF_PICKUP');
  assert.equal(order.deliveryAddress, null);
  assert.equal(order.deliveryAddressId, null);
  assert.equal(order.unitPriceFenPerTon, 380_000);
  assert.equal(order.freightFenPerTon, 0);
  assert.equal(order.arrivalFenPerTon, null);
  assert.equal(order.estimatedFen, 15_200_000);
  assert.equal(created.account.reservedFen, 15_200_000);
  assert.equal(created.account.availableFen, 0);
  const quoteAfter = (await api('seller', '/api/quotes', { status: 200 })).quotes[0];
  assert.equal(quoteAfter.occupiedKg, 40_000);
  assert.equal(quoteAfter.remainingKg, 10_000);

  await acceptAndStart(h, orderNo);

  // 配送由卖家建车次；自提由买家提交报备，卖家不能代填。
  const sellerCreate = await api('seller', `/api/orders/${orderNo}/trips`, {
    method: 'POST',
    body: { plateNo: '苏E10001', driverName: '李四', driverPhone: '13800000001' },
    status: 403,
  });
  assert.equal(sellerCreate.error.code, 'FORBIDDEN');
  const trip1 = await createTrip(h, 'buyer', orderNo, {
    plateNo: '苏E10001',
    driverName: '李四',
    driverPhone: '13800000001',
  });
  assert.equal(trip1.reportStatus, 'PENDING_VERIFY');
  const trip2 = await createTrip(h, 'buyer', orderNo, {
    plateNo: '苏E10002',
    driverName: '王五',
    driverPhone: '13800000002',
  });
  assert.equal(trip2.seq, 2);
  assert.equal(trip2.reportStatus, 'PENDING_VERIFY');

  // 未核验不得装货；卖家不能修改自提报备。
  const loadBeforeVerify = await api('seller', `/api/orders/${orderNo}/trips/${trip1.id}/load`, {
    method: 'PUT',
    body: { weightTons: '20', tickets: [{ ticketNo: 'BZ-101', description: '装货' }] },
    status: 409,
  });
  assert.equal(loadBeforeVerify.error.code, 'STATE_CONFLICT');
  await api('seller', `/api/orders/${orderNo}/trips/${trip1.id}`, {
    method: 'PATCH',
    body: { plateNo: '苏E99999' },
    status: 403,
  });

  // 卖家驳回需填原因；买家修改后回到待核验；卖家核验通过。
  const rejectBad = await api('seller', `/api/orders/${orderNo}/trips/${trip1.id}/verify`, {
    method: 'POST',
    body: { approved: false, reason: '  ' },
    status: 400,
  });
  assert.equal(rejectBad.error.code, 'INVALID_INPUT');
  const rejected = await api('seller', `/api/orders/${orderNo}/trips/${trip1.id}/verify`, {
    method: 'POST',
    body: { approved: false, reason: '车牌照片不清晰' },
    status: 200,
  });
  assert.equal(rejected.trip.reportStatus, 'REJECTED');
  assert.equal(rejected.trip.rejectReason, '车牌照片不清晰');
  const buyerPatched = await api('buyer', `/api/orders/${orderNo}/trips/${trip1.id}`, {
    method: 'PATCH',
    body: { plateNo: '苏E10011', driverName: '李四', driverPhone: '13800000001' },
    status: 200,
  });
  assert.equal(buyerPatched.trip.reportStatus, 'PENDING_VERIFY');
  assert.equal(buyerPatched.trip.rejectReason, null);
  assert.equal(buyerPatched.trip.plateNo, '苏E10011');
  const historyActions = buyerPatched.trip.history.map((item) => item.action);
  assert.deepEqual(historyActions, ['CREATE', 'REJECT', 'RESUBMIT']);
  for (const id of [trip1.id, trip2.id]) {
    const verified = await api('seller', `/api/orders/${orderNo}/trips/${id}/verify`, {
      method: 'POST',
      body: { approved: true },
      status: 200,
    });
    assert.equal(verified.trip.reportStatus, 'VERIFIED');
  }

  // 两车装货与铅封；凭证编号唯一。
  await api('seller', `/api/orders/${orderNo}/trips/${trip1.id}/load`, {
    method: 'PUT',
    body: { weightTons: '20', tickets: [{ ticketNo: 'BZ-101', description: '车次 1 装货磅单' }] },
    status: 200,
  });
  const duplicateInOrder = await api('seller', `/api/orders/${orderNo}/trips/${trip2.id}/load`, {
    method: 'PUT',
    body: { weightTons: '19.5', tickets: [{ ticketNo: ' bz-101 ', description: '重复编号' }] },
    status: 409,
  });
  assert.equal(duplicateInOrder.error.code, 'DUPLICATE_TICKET');
  assert.equal(duplicateInOrder.error.details.tripSeq, 1);
  assert.match(duplicateInOrder.error.message, /车次 1|第 1 车/);
  await api('seller', `/api/orders/${orderNo}/trips/${trip2.id}/load`, {
    method: 'PUT',
    body: { weightTons: '19.5', tickets: [{ ticketNo: 'BZ-102', description: '车次 2 装货磅单' }] },
    status: 200,
  });
  for (const [trip, sealNo] of [
    [trip1, 'SF-101'],
    [trip2, 'SF-102'],
  ]) {
    const uploaded = await uploadImage(h, orderNo, trip.id, 'SEAL', WEBP);
    assert.equal(uploaded.data.mime, 'image/webp');
    await api('seller', `/api/orders/${orderNo}/trips/${trip.id}/seal`, {
      method: 'PUT',
      body: { sealNo, photoAttachmentId: uploaded.data.id },
      status: 200,
    });
  }

  // 自提车次禁止在途、验封、卸货；装货后买家不能改车牌/司机或删除车次。
  for (const [path, method, body] of [
    [
      `/api/orders/${orderNo}/trips/${trip1.id}/transit`,
      'POST',
      { type: 'DEPART', location: '甲地' },
    ],
    [`/api/orders/${orderNo}/trips/${trip1.id}/seal-check`, 'PUT', { result: 'NORMAL' }],
    [
      `/api/orders/${orderNo}/trips/${trip1.id}/unload`,
      'PUT',
      { weightTons: '20', tickets: [{ ticketNo: 'XZ-101', description: '不应允许' }] },
    ],
  ]) {
    const rejected = await api('seller', path, { method, body, status: 409 });
    assert.equal(rejected.error.code, 'STATE_CONFLICT');
  }
  const changePlateAfterLoad = await api('buyer', `/api/orders/${orderNo}/trips/${trip1.id}`, {
    method: 'PATCH',
    body: { plateNo: '苏E99999' },
    status: 409,
  });
  assert.equal(changePlateAfterLoad.error.code, 'STATE_CONFLICT');
  const changePhoneAfterLoad = await api('buyer', `/api/orders/${orderNo}/trips/${trip1.id}`, {
    method: 'PATCH',
    body: { driverPhone: '13900000009' },
    status: 200,
  });
  assert.equal(changePhoneAfterLoad.trip.driverPhone, '13900000009');
  assert.equal(changePhoneAfterLoad.trip.plateNo, '苏E10011');
  assert.equal(changePhoneAfterLoad.trip.reportStatus, 'VERIFIED');
  await api('buyer', `/api/orders/${orderNo}/trips/${trip1.id}`, {
    method: 'DELETE',
    status: 403,
  });

  // 未装货车次买家可删除；已装货后仅卖家可删除。
  const trip3 = await createTrip(h, 'buyer', orderNo, {
    plateNo: '苏E10003',
    driverName: '赵六',
    driverPhone: '13800000003',
  });
  const deletedByBuyer = await api('buyer', `/api/orders/${orderNo}/trips/${trip3.id}`, {
    method: 'DELETE',
    status: 200,
  });
  assert.equal(deletedByBuyer.deleted, true);
  const trip4 = await createTrip(h, 'buyer', orderNo, {
    plateNo: '苏E10004',
    driverName: '孙七',
    driverPhone: '13800000004',
  });
  await api('seller', `/api/orders/${orderNo}/trips/${trip4.id}/verify`, {
    method: 'POST',
    body: { approved: true },
    status: 200,
  });
  await api('seller', `/api/orders/${orderNo}/trips/${trip4.id}/load`, {
    method: 'PUT',
    body: { weightTons: '1', tickets: [{ ticketNo: 'BZ-104', description: '临时车次' }] },
    status: 200,
  });
  const deletedBySeller = await api('seller', `/api/orders/${orderNo}/trips/${trip4.id}`, {
    method: 'DELETE',
    status: 200,
  });
  assert.equal(deletedBySeller.deleted, true);
  const detailBeforeSubmit = await api('seller', `/api/orders/${orderNo}`, { status: 200 });
  assert.deepEqual(
    detailBeforeSubmit.order.trips.map((item) => item.seq),
    [1, 2],
  );

  // 提交：汇总装货 39.5 吨，按装结算 150,100.00 元，不自判定差异率。
  const submitted = await api('seller', `/api/orders/${orderNo}/submit`, {
    method: 'POST',
    body: {},
    status: 200,
  });
  assert.equal(submitted.order.status, 'PENDING_BUYER_CONFIRM');
  const version = submitted.order.latestVersionDetail;
  assert.equal(version.loadedTotalKg, 39_500);
  assert.equal(version.unloadedTotalKg, 0);
  assert.equal(version.settlementKg, 39_500);
  assert.equal(version.settlementFen, 15_010_000);
  assert.equal(version.orderDiffRate, null);
  assert.equal(version.overTolerance, false);
  assert.equal(version.hasSealIssue, false);
  assert.deepEqual(version.tripDiffRates, []);
  assert.equal(version.diffNote, null);

  await api('buyer', `/api/orders/${orderNo}/buyer-confirm`, {
    method: 'POST',
    body: { version: 1, acknowledged: false },
    status: 200,
  });
  const completed = await api('seller', `/api/orders/${orderNo}/final-confirm`, {
    method: 'POST',
    body: {},
    status: 200,
  });
  assert.equal(completed.order.status, 'COMPLETED');
  const buyer = await api('buyer', `/api/orders/${orderNo}`, { status: 200 });
  assert.equal(buyer.account.totalFen, 190_000);
  assert.equal(buyer.account.reservedFen, 0);
  assert.equal(buyer.account.availableFen, 190_000);
  const quoteFinal = (await api('seller', '/api/quotes', { status: 200 })).quotes.find(
    (item) => item.id === quote.id,
  );
  assert.equal(quoteFinal.occupiedKg, 0);
  assert.equal(quoteFinal.soldKg, 39_500);
  assert.equal(quoteFinal.remainingKg, 10_500);
});

test('S-03 补充：按卸结算合同时自提不可查、不可下单', async (t) => {
  const clock = createClock();
  const h = await createHarness(t, {
    clock,
    before(db) {
      db.exec("UPDATE contracts SET settlement_basis = 'UNLOADED_WEIGHT' WHERE id = 'contract-01'");
    },
  });
  await deposit(h, { paymentNo: 'PAY-003B', amountYuan: '100000' });
  const quote = await publishQuote(h, { price: '3800', tons: '50' });
  const selfQuotes = await h.request('buyer', '/api/quotes?pickupType=SELF_PICKUP', {
    status: 200,
  });
  assert.deepEqual(selfQuotes.quotes, []);
  const deliveryQuotes = await h.request(
    'buyer',
    '/api/quotes?pickupType=DELIVERY&deliveryAddressId=address-01',
    { status: 200 },
  );
  assert.equal(deliveryQuotes.quotes.length, 1);
  const rejected = await h.request('buyer', '/api/orders', {
    method: 'POST',
    body: {
      requestKey: 'REQ-003B',
      quoteId: quote.id,
      pickupType: 'SELF_PICKUP',
      purchaseTons: '10',
      requiredTime: isoAfter(clock, HOUR),
      confirmedAmountYuan: '38000',
    },
    status: 409,
  });
  assert.equal(rejected.error.code, 'STATE_CONFLICT');
  assert.match(rejected.error.message, /按卸结算合同不支持自提/);
  assert.equal((await h.request('buyer', '/api/orders', { status: 200 })).orders.length, 0);
});

test('S-04 报价覆盖与修改、下单幂等、价格变动、时间校验与超时关闭', async (t) => {
  const clock = createClock();
  const h = await createHarness(t, { clock, acceptTimeoutMinutes: 1 });
  const api = (role, path, options) => h.request(role, path, options);

  await deposit(h, { paymentNo: 'PAY-004', amountYuan: '100000' });
  const q1 = await publishQuote(h, { price: '3800', tons: '50' });
  assert.equal(q1.status, 'ACTIVE');

  // 先用 Q1 下一单，验证覆盖后旧订单仍按下单快照执行。
  const oldOrder = await placeOrder(
    h,
    {
      requestKey: 'REQ-OLD',
      quoteId: q1.id,
      pickupType: 'DELIVERY',
      deliveryAddressId: 'address-01',
      purchaseTons: '5',
      requiredTime: isoAfter(clock, HOUR),
      confirmedAmountYuan: '20000',
    },
    201,
  );
  assert.equal(oldOrder.order.unitPriceFenPerTon, 400_000);
  assert.equal(oldOrder.order.estimatedFen, 2_000_000);

  // 同货源地发布 Q2：Q1 被覆盖，买家只能查到 Q2。
  const q2Created = await api('seller', '/api/quotes', {
    method: 'POST',
    body: {
      sourceSiteId: 'source-01',
      exFactoryYuanPerTon: '3750',
      validUntil: isoAfter(clock, 24 * HOUR),
      availableTons: '30',
    },
    status: 201,
  });
  assert.equal(q2Created.superseded.quoteNo, q1.quoteNo);
  const q2 = q2Created;
  const sellerQuotes = (await api('seller', '/api/quotes', { status: 200 })).quotes;
  assert.equal(sellerQuotes.find((item) => item.id === q1.id).status, 'SUPERSEDED');
  assert.equal(sellerQuotes.find((item) => item.id === q2.id).status, 'ACTIVE');
  const onlyQ2 = await api(
    'buyer',
    '/api/quotes?pickupType=DELIVERY&deliveryAddressId=address-01',
    { status: 200 },
  );
  assert.deepEqual(
    onlyQ2.quotes.map((item) => item.id),
    [q2.id],
  );
  assert.equal(onlyQ2.quotes[0].arrivalFenPerTon, 395_000);
  const oldOrderDetail = await api('seller', '/api/orders/' + oldOrder.order.orderNo, {
    status: 200,
  });
  assert.equal(oldOrderDetail.order.unitPriceFenPerTon, 400_000);
  assert.equal(oldOrderDetail.order.estimatedFen, 2_000_000);
  assert.equal(oldOrderDetail.order.quoteId, q1.id);

  // 修改 Q2：价格、有效期、可供吨数，并写入 1 条修改记录。
  const patched = await api('seller', '/api/quotes/' + q2.id, {
    method: 'PATCH',
    body: {
      exFactoryYuanPerTon: '3760',
      validUntil: isoAfter(clock, 12 * HOUR),
      availableTons: '20',
    },
    status: 200,
  });
  assert.equal(patched.exFactoryFenPerTon, 376_000);
  assert.equal(patched.availableKg, 20_000);
  assert.equal(patched.revisions.length, 1);
  assert.deepEqual(patched.revisions[0].before, {
    exFactoryFenPerTon: 375_000,
    validUntil: isoAfter(clock, 24 * HOUR),
    availableKg: 30_000,
  });
  assert.deepEqual(patched.revisions[0].after, {
    exFactoryFenPerTon: 376_000,
    validUntil: isoAfter(clock, 12 * HOUR),
    availableKg: 20_000,
  });
  assert.equal(patched.revisions[0].changedBy, 'user-seller');
  const afterPatchQuotes = await api(
    'buyer',
    '/api/quotes?pickupType=DELIVERY&deliveryAddressId=address-01',
    { status: 200 },
  );
  assert.equal(afterPatchQuotes.quotes[0].arrivalFenPerTon, 396_000);

  // 非法修改：可供低于占用+成交、有效期到过去、修改已覆盖报价。
  const req4Time = isoAfter(clock, HOUR);
  const occupiedOnQ2 = await placeOrder(
    h,
    {
      requestKey: 'REQ-004',
      quoteId: q2.id,
      pickupType: 'DELIVERY',
      deliveryAddressId: 'address-01',
      purchaseTons: '10',
      requiredTime: req4Time,
      confirmedAmountYuan: '39600',
    },
    201,
  );
  assert.equal(occupiedOnQ2.order.unitPriceFenPerTon, 396_000);
  assert.equal(occupiedOnQ2.order.estimatedFen, 3_960_000);
  assert.equal(occupiedOnQ2.account.reservedFen, 2_000_000 + 3_960_000);
  assert.equal(occupiedOnQ2.account.availableFen, 10_000_000 - 5_960_000);
  const tooSmall = await api('seller', '/api/quotes/' + q2.id, {
    method: 'PATCH',
    body: { availableTons: '9.999' },
    status: 409,
  });
  assert.equal(tooSmall.error.code, 'CONFLICT');
  assert.equal(tooSmall.error.details.minimumAvailableKg, 10_000);
  const pastValid = await api('seller', '/api/quotes/' + q2.id, {
    method: 'PATCH',
    body: { validUntil: isoAfter(clock, -1000) },
    status: 400,
  });
  assert.equal(pastValid.error.code, 'INVALID_INPUT');
  const patchSuperseded = await api('seller', '/api/quotes/' + q1.id, {
    method: 'PATCH',
    body: { exFactoryYuanPerTon: '3700' },
    status: 409,
  });
  assert.equal(patchSuperseded.error.code, 'STATE_CONFLICT');
  assert.equal(
    (await api('seller', '/api/quotes', { status: 200 })).quotes.find((item) => item.id === q2.id)
      .revisions.length,
    1,
  );

  // 幂等重放、按请求号查单；相同请求号不同内容 409。
  const orderNo = occupiedOnQ2.order.orderNo;
  const replay = await api('buyer', '/api/orders', {
    method: 'POST',
    body: {
      requestKey: 'REQ-004',
      quoteId: q2.id,
      pickupType: 'DELIVERY',
      deliveryAddressId: 'address-01',
      purchaseTons: '10.000',
      requiredTime: req4Time,
      confirmedAmountYuan: '39600.00',
    },
    status: 200,
  });
  assert.equal(replay.duplicate, true);
  assert.equal(replay.order.orderNo, orderNo);
  const queried = await api('buyer', '/api/orders/by-request/REQ-004', { status: 200 });
  assert.equal(queried.order.orderNo, orderNo);
  const sameKeyDiff = await api('buyer', '/api/orders', {
    method: 'POST',
    body: {
      requestKey: 'REQ-004',
      quoteId: q2.id,
      pickupType: 'DELIVERY',
      deliveryAddressId: 'address-01',
      purchaseTons: '11',
      requiredTime: isoAfter(clock, HOUR),
      confirmedAmountYuan: '43560',
    },
    status: 409,
  });
  assert.equal(sameKeyDiff.error.code, 'CONFLICT');

  // 价格变动：旧金额提交被拒绝并返回最新价格，不生成订单。
  const priceChanged = await api('buyer', '/api/orders', {
    method: 'POST',
    body: {
      requestKey: 'REQ-005',
      quoteId: q2.id,
      pickupType: 'DELIVERY',
      deliveryAddressId: 'address-01',
      purchaseTons: '5',
      requiredTime: isoAfter(clock, HOUR),
      confirmedAmountYuan: '19750',
    },
    status: 409,
  });
  assert.equal(priceChanged.error.code, 'PRICE_CHANGED');
  assert.equal(priceChanged.error.details.estimatedFen, 1_980_000);
  assert.equal(priceChanged.error.details.unitPriceFenPerTon, 396_000);
  assert.equal(priceChanged.error.details.purchaseKg, 5_000);
  assert.equal(priceChanged.error.details.freightFenPerTon, 20_000);
  const afterPriceChange = await api('buyer', '/api/orders', { status: 200 });
  assert.equal(afterPriceChange.orders.length, 2);

  // 可供不足：Q2 剩余 10 吨，申请 11 吨。
  const supplyShort = await api('buyer', '/api/orders', {
    method: 'POST',
    body: {
      requestKey: 'REQ-SUPPLY',
      quoteId: q2.id,
      pickupType: 'DELIVERY',
      deliveryAddressId: 'address-01',
      purchaseTons: '11',
      requiredTime: isoAfter(clock, HOUR),
      confirmedAmountYuan: '43560',
    },
    status: 409,
  });
  assert.equal(supplyShort.error.code, 'INSUFFICIENT_SUPPLY');
  assert.equal(supplyShort.error.details.remainingKg, 10_000);
  assert.equal(supplyShort.error.details.requestedKg, 11_000);
  const q2BeforeTimeout = (await api('seller', '/api/quotes', { status: 200 })).quotes.find(
    (item) => item.id === q2.id,
  );
  assert.equal(q2BeforeTimeout.occupiedKg, 10_000);
  assert.equal(q2BeforeTimeout.remainingKg, 10_000);

  // 接单截止时间 = 下单时间 + 1 分钟；超过后自动关闭、解冻并释放占用。
  assert.equal(occupiedOnQ2.order.acceptDeadlineAt, new Date(clock.ms() + 60_000).toISOString());
  clock.advance(60_001);
  const afterTimeout = await api('buyer', '/api/orders', { status: 200 });
  assert.equal(afterTimeout.orders.length, 2);
  for (const item of afterTimeout.orders) {
    assert.equal(item.status, 'CLOSED');
    assert.equal(item.closeReason, 'ACCEPT_TIMEOUT');
    assert.equal(item.closeReasonText, '接单超时关闭');
    assert.ok(item.closedAt);
  }
  const buyerAfterTimeout = await api('buyer', '/api/orders/' + orderNo, { status: 200 });
  assert.equal(buyerAfterTimeout.account.totalFen, 10_000_000);
  assert.equal(buyerAfterTimeout.account.reservedFen, 0);
  assert.equal(buyerAfterTimeout.account.availableFen, 10_000_000);
  assert.equal(buyerAfterTimeout.order.status, 'CLOSED');
  assert.equal(buyerAfterTimeout.order.closeReason, 'ACCEPT_TIMEOUT');

  const timeoutEntries = await api('ops', '/api/ledger?orderNo=' + orderNo, { status: 200 });
  assert.deepEqual(
    timeoutEntries.entries.map((entry) => entry.type),
    ['FREEZE', 'UNFREEZE'],
  );
  assert.equal(timeoutEntries.entries[1].amountFen, 3_960_000);
  assert.equal(timeoutEntries.entries[1].reservedDeltaFen, -3_960_000);
  assert.equal(timeoutEntries.entries[1].totalDeltaFen, 0);
  assert.equal(timeoutEntries.entries[1].reason, '接单超时关闭');
  const q1After = (await api('seller', '/api/quotes', { status: 200 })).quotes.find(
    (item) => item.id === q1.id,
  );
  const q2After = (await api('seller', '/api/quotes', { status: 200 })).quotes.find(
    (item) => item.id === q2.id,
  );
  assert.equal(q1After.occupiedKg, 0);
  assert.equal(q2After.occupiedKg, 0);
  assert.equal(q2After.remainingKg, 20_000);

  // 关闭后卖家接单被拒绝；原请求号重放返回已关闭订单，不重新下单冻结。
  const lateAccept = await api('seller', `/api/orders/${orderNo}/accept`, {
    method: 'POST',
    body: {},
    status: 409,
  });
  assert.equal(lateAccept.error.code, 'STATE_CONFLICT');
  assert.match(lateAccept.error.message, /超时关闭/);
  const replayClosed = await api('buyer', '/api/orders', {
    method: 'POST',
    body: {
      requestKey: 'REQ-004',
      quoteId: q2.id,
      pickupType: 'DELIVERY',
      deliveryAddressId: 'address-01',
      purchaseTons: '10',
      requiredTime: req4Time,
      confirmedAmountYuan: '39600',
    },
    status: 200,
  });
  assert.equal(replayClosed.duplicate, true);
  assert.equal(replayClosed.order.status, 'CLOSED');
  assert.equal(replayClosed.account.reservedFen, 0);
  const allEntries = await api('ops', '/api/ledger', { status: 200 });
  assert.equal(allEntries.entries.filter((entry) => entry.type === 'FREEZE').length, 2);
  assert.equal(allEntries.entries.filter((entry) => entry.type === 'UNFREEZE').length, 2);
  assert.equal(allEntries.entries.filter((entry) => entry.type === 'FREEZE').length, 2);
  assert.equal((await api('buyer', '/api/orders', { status: 200 })).orders.length, 2);
});

test('S-04 补充：接单截止瞬间仍可接单，超时前可接单', async (t) => {
  const clock = createClock();
  const h = await createHarness(t, { clock, acceptTimeoutMinutes: 1 });
  const api = (role, path, options) => h.request(role, path, options);
  await deposit(h, { paymentNo: 'PAY-004B', amountYuan: '80000' });
  const quote = await publishQuote(h, { price: '3800', tons: '50' });
  const created = await placeOrder(h, {
    requestKey: 'REQ-EDGE',
    quoteId: quote.id,
    pickupType: 'DELIVERY',
    deliveryAddressId: 'address-01',
    purchaseTons: '20',
    requiredTime: isoAfter(clock, HOUR),
    confirmedAmountYuan: '80000',
  });
  clock.advance(60_000);
  const accepted = await api('seller', `/api/orders/${created.order.orderNo}/accept`, {
    method: 'POST',
    body: {},
    status: 200,
  });
  assert.equal(accepted.order.status, 'ACCEPTED');
  const detail = await api('buyer', `/api/orders/${created.order.orderNo}`, { status: 200 });
  assert.equal(detail.order.status, 'ACCEPTED');
});

test('S-06 到账冲正、运营强制关闭、代最终确认与幂等', async (t) => {
  const clock = createClock();
  const h = await createHarness(t, { clock });
  const api = (role, path, options) => h.request(role, path, options);

  // 误登 8,000 元后按同付款单号再登 80,000 元 → 409 冲突。
  const first = await api('ops', '/api/deposits', {
    method: 'POST',
    body: { buyerId: 'buyer-01', paymentNo: 'PAY-006', amountYuan: '8000' },
    status: 201,
  });
  assert.equal(first.account.totalFen, 800_000);
  const conflict = await api('ops', '/api/deposits', {
    method: 'POST',
    body: { buyerId: 'buyer-01', paymentNo: 'PAY-006', amountYuan: '80000' },
    status: 409,
  });
  assert.equal(conflict.error.code, 'CONFLICT');
  assert.equal((await api('ops', '/api/deposits', { status: 200 })).accounts[0].totalFen, 800_000);

  // 全额冲正：标记原记录、减少总余额、新增冲正流水。
  const reversed = await api('ops', `/api/deposits/${first.record.id}/reverse`, {
    method: 'POST',
    body: { reason: '金额录入错误' },
    status: 200,
  });
  assert.equal(reversed.record.status, 'REVERSED');
  assert.equal(reversed.record.reverseReason, '金额录入错误');
  assert.equal(reversed.record.reversedBy, 'user-ops');
  assert.ok(reversed.record.reversedAt);
  assert.equal(reversed.account.totalFen, 0);
  assert.equal(reversed.account.reservedFen, 0);
  assert.equal(reversed.account.availableFen, 0);
  const reverseAgain = await api('ops', `/api/deposits/${first.record.id}/reverse`, {
    method: 'POST',
    body: { reason: '重复冲正' },
    status: 409,
  });
  assert.equal(reverseAgain.error.code, 'STATE_CONFLICT');

  // 同号重新登记 80,000 元，生成新的有效到账记录。
  const second = await api('ops', '/api/deposits', {
    method: 'POST',
    body: { buyerId: 'buyer-01', paymentNo: 'PAY-006', amountYuan: '80000' },
    status: 201,
  });
  assert.notEqual(second.record.id, first.record.id);
  assert.equal(second.record.status, 'VALID');
  assert.equal(second.account.totalFen, 8_000_000);
  const history = await api('ops', '/api/ledger?paymentNo=PAY-006', { status: 200 });
  assert.deepEqual(
    history.entries.map((entry) => entry.type),
    ['DEPOSIT', 'REVERSAL', 'DEPOSIT'],
  );
  assert.equal(history.entries[0].amountFen, 800_000);
  assert.equal(history.entries[1].amountFen, 800_000);
  assert.equal(history.entries[1].totalDeltaFen, -800_000);
  assert.equal(history.entries[1].reason, '金额录入错误');
  assert.equal(history.entries[2].amountFen, 8_000_000);
  assert.equal(history.deposits.length, 2);
  assert.deepEqual(
    history.deposits.map((record) => record.status),
    ['REVERSED', 'VALID'],
  );

  // 下单冻结全部余额后，尝试冲正有效到账被拒绝。
  const quote = await publishQuote(h, { price: '3800', tons: '50' });
  const order = (
    await placeOrder(h, {
      requestKey: 'REQ-006',
      quoteId: quote.id,
      pickupType: 'DELIVERY',
      deliveryAddressId: 'address-01',
      purchaseTons: '20',
      requiredTime: isoAfter(clock, HOUR),
      confirmedAmountYuan: '80000',
    })
  ).order;
  const orderNo = order.orderNo;
  const blockedReverse = await api('ops', `/api/deposits/${second.record.id}/reverse`, {
    method: 'POST',
    body: { reason: '尝试冲正' },
    status: 409,
  });
  assert.equal(blockedReverse.error.code, 'CONFLICT');
  assert.match(blockedReverse.error.message, /占用/);
  const afterBlocked = await api('ops', '/api/deposits', { status: 200 });
  assert.equal(afterBlocked.accounts[0].totalFen, 8_000_000);
  assert.equal(afterBlocked.accounts[0].reservedFen, 8_000_000);
  assert.equal(afterBlocked.records.filter((record) => record.status === 'VALID').length, 1);

  // 卖家接单后长期不履约：运营强制关闭（必须填写原因）。
  await api('seller', `/api/orders/${orderNo}/accept`, { method: 'POST', body: {}, status: 200 });
  await api('ops', `/api/ops/orders/${orderNo}/close`, { method: 'POST', body: {}, status: 400 });
  await api('ops', `/api/ops/orders/${orderNo}/close`, {
    method: 'POST',
    body: { reason: '   ' },
    status: 400,
  });
  const closed = await api('ops', `/api/ops/orders/${orderNo}/close`, {
    method: 'POST',
    body: { reason: '卖家长期未履约，双方确认取消' },
    status: 200,
  });
  assert.equal(closed.order.status, 'CLOSED');
  assert.equal(closed.order.closeReason, 'OPS_CLOSE');
  assert.equal(closed.order.closeReasonText, '卖家长期未履约，双方确认取消');
  assert.equal(closed.order.closedBy, 'user-ops');
  assert.equal(closed.account.totalFen, 8_000_000);
  assert.equal(closed.account.reservedFen, 0);
  assert.equal(closed.account.availableFen, 8_000_000);
  const buyerClosed = await api('buyer', `/api/orders/${orderNo}`, { status: 200 });
  assert.equal(buyerClosed.order.status, 'CLOSED');
  assert.equal(buyerClosed.order.closeReason, 'OPS_CLOSE');
  assert.equal(buyerClosed.order.closeReasonText, '卖家长期未履约，双方确认取消');
  assert.equal(buyerClosed.account.reservedFen, 0);
  const sellerClosed = await api('seller', `/api/orders/${orderNo}`, { status: 200 });
  assert.equal(sellerClosed.order.closeReasonText, '卖家长期未履约，双方确认取消');
  const closedEntries = await api('ops', '/api/ledger?orderNo=' + orderNo, { status: 200 });
  assert.deepEqual(
    closedEntries.entries.map((entry) => entry.type),
    ['FREEZE', 'UNFREEZE'],
  );
  assert.equal(closedEntries.entries[1].amountFen, 8_000_000);
  assert.equal(closedEntries.entries[1].note, '运营关闭解冻');
  assert.equal(closedEntries.entries[1].reason, '卖家长期未履约，双方确认取消');
  assert.equal(closedEntries.entries[1].operatorId, 'user-ops');
  const quoteAfterClose = (await api('seller', '/api/quotes', { status: 200 })).quotes[0];
  assert.equal(quoteAfterClose.occupiedKg, 0);
  assert.equal(quoteAfterClose.remainingKg, 50_000);

  // 重复关闭幂等；关闭后所有后续动作被拒绝。
  const replayClose = await api('ops', `/api/ops/orders/${orderNo}/close`, {
    method: 'POST',
    body: { reason: '重复关闭' },
    status: 200,
  });
  assert.equal(replayClose.order.status, 'CLOSED');
  assert.equal(replayClose.duplicate, true);
  assert.equal(
    (await api('ops', '/api/ledger?orderNo=' + orderNo, { status: 200 })).entries.length,
    2,
  );
  assert.equal((await api('ops', '/api/deposits', { status: 200 })).accounts[0].reservedFen, 0);
  const acceptClosed = await api('seller', `/api/orders/${orderNo}/accept`, {
    method: 'POST',
    body: {},
    status: 409,
  });
  assert.equal(acceptClosed.error.code, 'STATE_CONFLICT');
  assert.match(acceptClosed.error.message, /关闭/);
  await api('seller', `/api/orders/${orderNo}/start`, { method: 'POST', body: {}, status: 409 });

  // 冻结归零后冲正成功，再次同号登记；新订单完成买家确认后由运营代最终确认。
  await api('ops', `/api/deposits/${second.record.id}/reverse`, {
    method: 'POST',
    body: { reason: '重新登记' },
    status: 200,
  });
  const third = await api('ops', '/api/deposits', {
    method: 'POST',
    body: { buyerId: 'buyer-01', paymentNo: 'PAY-006', amountYuan: '80000' },
    status: 201,
  });
  assert.equal(third.account.totalFen, 8_000_000);
  const secondOrder = (
    await placeOrder(h, {
      requestKey: 'REQ-007',
      quoteId: quote.id,
      pickupType: 'DELIVERY',
      deliveryAddressId: 'address-01',
      purchaseTons: '20',
      requiredTime: isoAfter(clock, HOUR),
      confirmedAmountYuan: '80000',
    })
  ).order;
  const secondOrderNo = secondOrder.orderNo;
  await acceptAndStart(h, secondOrderNo);
  const trip = await createTrip(h, 'seller', secondOrderNo);
  await api('seller', `/api/orders/${secondOrderNo}/trips/${trip.id}/load`, {
    method: 'PUT',
    body: { weightTons: '20', tickets: [{ ticketNo: 'BZ-006', description: '装货磅单' }] },
    status: 200,
  });
  const sealUpload = await uploadImage(h, secondOrderNo, trip.id, 'SEAL', JPEG);
  await api('seller', `/api/orders/${secondOrderNo}/trips/${trip.id}/seal`, {
    method: 'PUT',
    body: { sealNo: 'SF-006', photoAttachmentId: sealUpload.data.id },
    status: 200,
  });
  await api('seller', `/api/orders/${secondOrderNo}/trips/${trip.id}/transit`, {
    method: 'POST',
    body: { type: 'DEPART', location: '启海港区' },
    status: 200,
  });
  await api('seller', `/api/orders/${secondOrderNo}/trips/${trip.id}/transit`, {
    method: 'POST',
    body: { type: 'ARRIVE', location: '太仓港区' },
    status: 200,
  });
  await api('seller', `/api/orders/${secondOrderNo}/trips/${trip.id}/seal-check`, {
    method: 'PUT',
    body: { result: 'NORMAL' },
    status: 200,
  });
  await api('seller', `/api/orders/${secondOrderNo}/trips/${trip.id}/unload`, {
    method: 'PUT',
    body: { weightTons: '20', tickets: [{ ticketNo: 'XZ-006', description: '卸货磅单' }] },
    status: 200,
  });
  await api('seller', `/api/orders/${secondOrderNo}/submit`, {
    method: 'POST',
    body: {},
    status: 200,
  });

  // 待买家确认时运营不能代最终确认，只能等买家确认。
  const prematureProxy = await api('ops', `/api/ops/orders/${secondOrderNo}/proxy-confirm`, {
    method: 'POST',
    body: { reason: '买家尚未确认' },
    status: 409,
  });
  assert.equal(prematureProxy.error.code, 'STATE_CONFLICT');
  await api('buyer', `/api/orders/${secondOrderNo}/buyer-confirm`, {
    method: 'POST',
    body: { version: 1, acknowledged: false },
    status: 200,
  });

  // 待卖家确认：不可强制关闭，只能代最终确认。
  const closeSellerPending = await api('ops', `/api/ops/orders/${secondOrderNo}/close`, {
    method: 'POST',
    body: { reason: '尝试关闭' },
    status: 409,
  });
  assert.equal(closeSellerPending.error.code, 'STATE_CONFLICT');
  assert.match(closeSellerPending.error.message, /代最终确认/);
  await api('ops', `/api/ops/orders/${secondOrderNo}/proxy-confirm`, {
    method: 'POST',
    body: { reason: '  ' },
    status: 400,
  });

  // 卖家未点最终确认：运营代最终确认后订单完成，卖家再点最终确认幂等不重复扣款。
  const proxied = await api('ops', `/api/ops/orders/${secondOrderNo}/proxy-confirm`, {
    method: 'POST',
    body: { reason: '卖家失联，买家已确认收货' },
    status: 200,
  });
  assert.equal(proxied.order.status, 'COMPLETED');
  assert.equal(proxied.order.completedByRole, 'OPS');
  assert.equal(proxied.order.completeReason, '卖家失联，买家已确认收货');
  assert.equal(proxied.account.totalFen, 0);
  assert.equal(proxied.account.reservedFen, 0);
  assert.equal(proxied.account.availableFen, 0);
  const completed = await api('ops', '/api/ops/orders/' + secondOrderNo, { status: 200 });
  assert.equal(completed.order.completedByRole, 'OPS');
  assert.equal(completed.order.completeReason, '卖家失联，买家已确认收货');
  assert.equal(completed.account.totalFen, 0);
  assert.equal(completed.account.reservedFen, 0);
  assert.equal(completed.account.availableFen, 0);
  const secondEntries = await api('ops', '/api/ledger?orderNo=' + secondOrderNo, { status: 200 });
  assert.deepEqual(
    secondEntries.entries.map((entry) => entry.type),
    ['FREEZE', 'CHARGE'],
  );
  assert.equal(secondEntries.entries[1].amountFen, 8_000_000);
  assert.equal(secondEntries.entries[1].note, '运营代最终确认扣款并解冻');
  assert.equal(secondEntries.entries[1].reason, '卖家失联，买家已确认收货');
  assert.equal(secondEntries.entries[1].operatorRole, 'ops');
  const quoteFinal = (await api('seller', '/api/quotes', { status: 200 })).quotes.find(
    (item) => item.id === quote.id,
  );
  assert.equal(quoteFinal.occupiedKg, 0);
  assert.equal(quoteFinal.soldKg, 20_000);
  assert.equal(quoteFinal.remainingKg, 30_000);

  // 再次代确认 / 卖家最终确认均幂等不重复扣款。
  const replayProxy = await api('ops', `/api/ops/orders/${secondOrderNo}/proxy-confirm`, {
    method: 'POST',
    body: { reason: '卖家失联，买家已确认收货' },
    status: 200,
  });
  assert.equal(replayProxy.duplicate, true);
  const replaySeller = await api('seller', `/api/orders/${secondOrderNo}/final-confirm`, {
    method: 'POST',
    body: {},
    status: 200,
  });
  assert.equal(replaySeller.order.status, 'COMPLETED');
  assert.equal(
    (await api('ops', '/api/ledger?orderNo=' + secondOrderNo, { status: 200 })).entries.length,
    2,
  );
  assert.equal(
    (await api('ops', '/api/ops/orders/' + secondOrderNo, { status: 200 })).account.totalFen,
    0,
  );

  // 非运营不能执行兜底操作。
  await api('seller', `/api/ops/orders/${secondOrderNo}/close`, {
    method: 'POST',
    body: { reason: 'x' },
    status: 403,
  });
  await api('buyer', `/api/ops/orders/${secondOrderNo}/proxy-confirm`, {
    method: 'POST',
    body: { reason: 'x' },
    status: 403,
  });
  const opsAccounts = await api('ops', '/api/deposits', { status: 200 });
  assert.equal(opsAccounts.accounts[0].totalFen, 0);
  assert.equal(opsAccounts.records.filter((record) => record.status === 'VALID').length, 1);
  assert.equal(opsAccounts.records.length, 3);
});
