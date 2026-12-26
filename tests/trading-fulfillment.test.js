import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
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

test('下单校验、余额不足、可供不足与并发幂等', async (t) => {
  const clock = createClock();
  const h = await createHarness(t, {
    clock,
    before(db) {
      db.exec(`
        INSERT INTO buyers (id, name, status) VALUES ('buyer-02', '其他课堂买家', 'APPROVED');
        INSERT INTO identities (id, role, subject_id, display_name, token)
          VALUES ('user-buyer-02', 'buyer', 'buyer-02', '采购员 B', 'classroom-buyer-02');
        INSERT INTO delivery_addresses (id, buyer_id, name, address, status)
          VALUES ('address-99', 'buyer-02', '其他企业收货地', '虚构地址', 'APPROVED'),
                 ('address-pending', 'buyer-01', '待审批收货地', '虚构地址', 'PENDING');
      `);
    },
  });
  const api = (role, path, options) => h.request(role, path, options);

  // 余额不足：先只到账 10,000 元，20 吨需 80,000 元。
  await deposit(h, { paymentNo: 'PAY-B1', amountYuan: '10000' });
  const quote = await publishQuote(h, { price: '3800', tons: '50' });
  const basePayload = {
    requestKey: 'REQ-LOW',
    quoteId: quote.id,
    pickupType: 'DELIVERY',
    deliveryAddressId: 'address-01',
    purchaseTons: '20',
    requiredTime: isoAfter(clock, HOUR),
    confirmedAmountYuan: '80000',
  };
  const low = await api('buyer', '/api/orders', {
    method: 'POST',
    body: basePayload,
    status: 409,
  });
  assert.equal(low.error.code, 'INSUFFICIENT_BALANCE');
  assert.deepEqual(low.error.details, {
    requiredFen: 8_000_000,
    availableFen: 1_000_000,
    shortfallFen: 7_000_000,
  });
  assert.equal((await api('buyer', '/api/orders', { status: 200 })).orders.length, 0);
  assert.equal((await api('ops', '/api/ledger', { status: 200 })).entries.length, 1);
  assert.equal((await api('seller', '/api/quotes', { status: 200 })).quotes[0].occupiedKg, 0);

  // 各类非法输入均 400，且不产生订单、流水或占用。
  const valid = {
    requestKey: 'REQ-VALID',
    quoteId: quote.id,
    pickupType: 'DELIVERY',
    deliveryAddressId: 'address-01',
    purchaseTons: '10',
    requiredTime: isoAfter(clock, HOUR),
    confirmedAmountYuan: '40000',
  };
  const invalidPayloads = [
    {},
    { ...valid, requestKey: '' },
    { ...valid, requestKey: 'x'.repeat(65) },
    { ...valid, requestKey: 'REQ\u0001X' },
    { ...valid, pickupType: 'OTHER' },
    { ...valid, pickupType: 'SELF_PICKUP', deliveryAddressId: 'address-01' },
    { ...valid, deliveryAddressId: undefined },
    { ...valid, deliveryAddressId: 'address-pending' },
    { ...valid, deliveryAddressId: 'address-99' },
    { ...valid, purchaseTons: '0' },
    { ...valid, purchaseTons: '-1' },
    { ...valid, purchaseTons: '1.2345' },
    { ...valid, purchaseTons: 10 },
    { ...valid, requiredTime: '2026-12-26' },
    { ...valid, requiredTime: '2026-02-30T10:00' },
    { ...valid, requiredTime: '2026-12-26T25:00' },
    { ...valid, confirmedAmountYuan: '0' },
    { ...valid, confirmedAmountYuan: '1.234' },
    { ...valid, confirmedAmountYuan: 40000 },
    { ...valid, extraField: true },
  ];
  for (const payload of invalidPayloads) {
    const result = await api('buyer', '/api/orders', {
      method: 'POST',
      body: payload,
      status: 400,
    });
    assert.equal(result.error.code, 'INVALID_INPUT', JSON.stringify(payload));
  }
  const badQuote = await api('buyer', '/api/orders', {
    method: 'POST',
    body: { ...valid, requestKey: 'REQ-NOQUOTE', quoteId: 9999 },
    status: 404,
  });
  assert.equal(badQuote.error.code, 'NOT_FOUND');
  await api('buyer', '/api/orders', {
    method: 'POST',
    body: { ...valid, requestKey: 'REQ-BADID', quoteId: 'abc' },
    status: 400,
  });
  assert.equal((await api('buyer', '/api/orders', { status: 200 })).orders.length, 0);

  // 补充到账后下单成功：总余额 200,000 元。
  await deposit(h, { paymentNo: 'PAY-B2', amountYuan: '190000' });
  const firstOrder = await placeOrder(
    h,
    { ...valid, requestKey: 'REQ-FIRST', purchaseTons: '20', confirmedAmountYuan: '80000' },
    201,
  );
  assert.equal(firstOrder.order.estimatedFen, 8_000_000);
  assert.equal(firstOrder.account.reservedFen, 8_000_000);
  assert.equal(firstOrder.account.availableFen, 12_000_000);

  // 相同请求号并发重复提交：只创建 1 单、只冻结 1 次、只占用 1 次。
  const concurrentBody = {
    requestKey: 'REQ-CONC',
    quoteId: quote.id,
    pickupType: 'DELIVERY',
    deliveryAddressId: 'address-01',
    purchaseTons: '10',
    requiredTime: isoAfter(clock, HOUR),
    confirmedAmountYuan: '40000',
  };
  const concurrent = await Promise.all(
    [0, 1, 2, 3, 4].map(() =>
      h.raw('buyer', '/api/orders', { method: 'POST', body: concurrentBody }),
    ),
  );
  assert.deepEqual(concurrent.map((item) => item.status).sort(), [200, 200, 200, 200, 201]);
  const orderNos = new Set(concurrent.map((item) => item.data.order.orderNo));
  assert.equal(orderNos.size, 1);
  const concOrderNo = [...orderNos][0];
  const ordersAfterConc = await api('buyer', '/api/orders', { status: 200 });
  assert.equal(ordersAfterConc.orders.length, 2);
  const ledgerAfterConc = await api('ops', '/api/ledger?orderNo=' + concOrderNo, { status: 200 });
  assert.deepEqual(
    ledgerAfterConc.entries.map((entry) => entry.type),
    ['FREEZE'],
  );
  let buyerDetail = await api('buyer', '/api/orders/' + concOrderNo, { status: 200 });
  assert.equal(buyerDetail.account.reservedFen, 12_000_000);
  assert.equal(buyerDetail.account.availableFen, 8_000_000);
  let quoteState = (await api('seller', '/api/quotes', { status: 200 })).quotes[0];
  assert.equal(quoteState.occupiedKg, 30_000);
  assert.equal(quoteState.remainingKg, 20_000);

  // 不同请求号并发抢剩余可供 20 吨：一个 15 吨成功，另一个因可供不足被拒绝。
  const supplyRace = await Promise.all([
    h.raw('buyer', '/api/orders', {
      method: 'POST',
      body: {
        requestKey: 'REQ-SUPPLY-A',
        quoteId: quote.id,
        pickupType: 'DELIVERY',
        deliveryAddressId: 'address-01',
        purchaseTons: '15',
        requiredTime: isoAfter(clock, HOUR),
        confirmedAmountYuan: '60000',
      },
    }),
    h.raw('buyer', '/api/orders', {
      method: 'POST',
      body: {
        requestKey: 'REQ-SUPPLY-B',
        quoteId: quote.id,
        pickupType: 'DELIVERY',
        deliveryAddressId: 'address-01',
        purchaseTons: '15',
        requiredTime: isoAfter(clock, HOUR),
        confirmedAmountYuan: '60000',
      },
    }),
  ]);
  assert.deepEqual(supplyRace.map((item) => item.status).sort(), [201, 409]);
  const supplyFailure = supplyRace.find((item) => item.status === 409).data;
  assert.equal(supplyFailure.error.code, 'INSUFFICIENT_SUPPLY');
  assert.equal(supplyFailure.error.details.remainingKg, 5_000);
  assert.equal(supplyFailure.error.details.requestedKg, 15_000);
  quoteState = (await api('seller', '/api/quotes', { status: 200 })).quotes[0];
  assert.equal(quoteState.occupiedKg, 45_000);
  assert.equal(quoteState.remainingKg, 5_000);
  buyerDetail = await api('buyer', '/api/orders', { status: 200 });
  assert.equal(buyerDetail.orders.length, 3);

  // 提高可供后并发抢余额：可用 20,000 元，两单各 16,000 元，只能成功一单。
  await api('seller', '/api/quotes/' + quote.id, {
    method: 'PATCH',
    body: { availableTons: '60' },
    status: 200,
  });
  const balanceRace = await Promise.all([
    h.raw('buyer', '/api/orders', {
      method: 'POST',
      body: {
        requestKey: 'REQ-BAL-A',
        quoteId: quote.id,
        pickupType: 'DELIVERY',
        deliveryAddressId: 'address-01',
        purchaseTons: '4',
        requiredTime: isoAfter(clock, HOUR),
        confirmedAmountYuan: '16000',
      },
    }),
    h.raw('buyer', '/api/orders', {
      method: 'POST',
      body: {
        requestKey: 'REQ-BAL-B',
        quoteId: quote.id,
        pickupType: 'DELIVERY',
        deliveryAddressId: 'address-01',
        purchaseTons: '4',
        requiredTime: isoAfter(clock, HOUR),
        confirmedAmountYuan: '16000',
      },
    }),
  ]);
  assert.deepEqual(balanceRace.map((item) => item.status).sort(), [201, 409]);
  const balanceFailure = balanceRace.find((item) => item.status === 409).data;
  assert.equal(balanceFailure.error.code, 'INSUFFICIENT_BALANCE');
  assert.equal(balanceFailure.error.details.requiredFen, 1_600_000);
  assert.equal(balanceFailure.error.details.availableFen, 400_000);
  assert.equal(balanceFailure.error.details.shortfallFen, 1_200_000);
  const finalAccount = (await api('buyer', '/api/orders', { status: 200 })).orders.length;
  assert.equal(finalAccount, 4);
  const opsAccount = (await api('ops', '/api/deposits', { status: 200 })).accounts[0];
  assert.equal(opsAccount.totalFen, 20_000_000);
  assert.equal(opsAccount.reservedFen, 19_600_000);
  assert.equal(opsAccount.availableFen, 400_000);
  const quoteFinal = (await api('seller', '/api/quotes', { status: 200 })).quotes[0];
  assert.equal(quoteFinal.occupiedKg, 49_000);
  assert.equal(quoteFinal.remainingKg, 11_000);

  // 按请求号查询与其他企业访问边界。
  assert.equal(
    (await api('buyer', '/api/orders/by-request/REQ-CONC', { status: 200 })).order.orderNo,
    concOrderNo,
  );
  await api('buyer-02', '/api/orders/by-request/REQ-CONC', { status: 404 });
  await api('seller', '/api/orders/by-request/REQ-CONC', { status: 403 });
  await api('ops', '/api/orders/by-request/REQ-CONC', { status: 403 });
  await api('buyer-02', '/api/orders/' + concOrderNo, { status: 404 });
  await api('buyer-02', `/api/orders/${concOrderNo}/buyer-confirm`, {
    method: 'POST',
    body: { version: 1, acknowledged: true },
    status: 404,
  });
  await api('buyer-02', `/api/orders/${concOrderNo}/buyer-return`, {
    method: 'POST',
    body: { version: 1, reason: '其他企业' },
    status: 404,
  });
  await api('ops', '/api/orders/' + concOrderNo, { status: 403 });
  await api('buyer-02', '/api/orders', { status: 200 }).then((data) =>
    assert.deepEqual(data.orders, []),
  );
});

test('配送车次步骤顺序、凭证查重、跨订单提示与铅封异常勾选', async (t) => {
  const clock = createClock();
  const h = await createHarness(t, { clock });
  const api = (role, path, options) => h.request(role, path, options);

  await deposit(h, { paymentNo: 'PAY-T1', amountYuan: '300000' });
  const quote = await publishQuote(h, { price: '3800', tons: '50' });
  const orderA = (
    await placeOrder(h, {
      requestKey: 'REQ-A',
      quoteId: quote.id,
      pickupType: 'DELIVERY',
      deliveryAddressId: 'address-01',
      purchaseTons: '30',
      requiredTime: isoAfter(clock, HOUR),
      confirmedAmountYuan: '120000',
    })
  ).order;
  const orderB = (
    await placeOrder(h, {
      requestKey: 'REQ-B',
      quoteId: quote.id,
      pickupType: 'DELIVERY',
      deliveryAddressId: 'address-01',
      purchaseTons: '10',
      requiredTime: isoAfter(clock, HOUR),
      confirmedAmountYuan: '40000',
    })
  ).order;
  await acceptAndStart(h, orderA.orderNo);
  await acceptAndStart(h, orderB.orderNo);

  // 没有车次不能提交。
  const noTrips = await api('seller', `/api/orders/${orderB.orderNo}/submit`, {
    method: 'POST',
    body: {},
    status: 409,
  });
  assert.equal(noTrips.error.code, 'STATE_CONFLICT');
  assert.match(noTrips.error.message, /车次/);

  const trip1 = await createTrip(h, 'seller', orderA.orderNo);
  const tripBase = `/api/orders/${orderA.orderNo}/trips/${trip1.id}`;

  // 步骤乱序全部被拒绝且不落库。
  await api('seller', tripBase + '/transit', {
    method: 'POST',
    body: { type: 'DEPART', location: '甲地' },
    status: 409,
  });
  await api('seller', tripBase + '/seal', {
    method: 'PUT',
    body: { sealNo: 'SF-EARLY', photoAttachmentId: 1 },
    status: 409,
  });
  await api('seller', tripBase + '/seal-check', {
    method: 'PUT',
    body: { result: 'NORMAL' },
    status: 409,
  });
  await api('seller', tripBase + '/unload', {
    method: 'PUT',
    body: { weightTons: '19', tickets: [{ ticketNo: 'XZ-EARLY', description: '早卸' }] },
    status: 409,
  });

  // 装货入参校验。
  for (const body of [
    {},
    { weightTons: '0', tickets: [{ ticketNo: 'BZ-001', description: '装货' }] },
    { weightTons: '20', tickets: [] },
    { weightTons: '20', tickets: [{ description: '缺少编号' }] },
    { weightTons: '20', tickets: [{ ticketNo: '  ', description: '装货' }] },
    { weightTons: '20', tickets: [{ ticketNo: 'BZ-001', description: ' ' }] },
    { weightTons: '20', tickets: [{ ticketNo: 'BZ-001', description: '装货', photoIds: 'x' }] },
    {
      weightTons: '20',
      tickets: [{ ticketNo: 'BZ-001', description: '装货', unexpected: true }],
    },
    {
      weightTons: '20',
      tickets: [{ ticketNo: 'BZ-001', description: '装货', photoIds: [9999] }],
    },
  ]) {
    const result = await api('seller', tripBase + '/load', { method: 'PUT', body, status: 400 });
    assert.equal(result.error.code, 'INVALID_INPUT');
  }

  // 同车次重复编号（忽略首尾空格与大小写）被拒绝，且无部分写入。
  const dupInTrip = await api('seller', tripBase + '/load', {
    method: 'PUT',
    body: {
      weightTons: '20',
      tickets: [
        { ticketNo: 'BZ-001', description: '装货一' },
        { ticketNo: ' bz-001 ', description: '装货二' },
      ],
    },
    status: 409,
  });
  assert.equal(dupInTrip.error.code, 'DUPLICATE_TICKET');
  assert.equal(dupInTrip.error.details.tripSeq, 1);
  let detail = await api('seller', `/api/orders/${orderA.orderNo}`, { status: 200 });
  assert.deepEqual(detail.order.trips[0].loadTickets, []);

  // 上传装货凭证照片并登记装货。
  const loadPhoto = await uploadImage(h, orderA.orderNo, trip1.id, 'LOAD_TICKET', PNG);
  assert.equal(loadPhoto.status, 201, JSON.stringify(loadPhoto.data));
  const loaded = await api('seller', tripBase + '/load', {
    method: 'PUT',
    body: {
      weightTons: '20',
      tickets: [
        { ticketNo: 'BZ-001', description: '第一车装货磅单', photoIds: [loadPhoto.data.id] },
      ],
    },
    status: 200,
  });
  assert.equal(loaded.trip.loadedWeightKg, 20_000);
  assert.equal(loaded.trip.loadTickets[0].photos.length, 1);
  assert.equal(loaded.trip.loadTickets[0].photos[0].id, loadPhoto.data.id);
  assert.equal(loaded.trip.loadTickets[0].photos[0].url, '/api/attachments/' + loadPhoto.data.id);

  // 未加铅封前可修改装货。
  const loadEdited = await api('seller', tripBase + '/load', {
    method: 'PUT',
    body: {
      weightTons: '20',
      tickets: [{ ticketNo: 'BZ-001', description: '第一车装货磅单（已核对）' }],
    },
    status: 200,
  });
  assert.equal(loadEdited.trip.loadTickets[0].description, '第一车装货磅单（已核对）');

  // 同订单第二车使用已占用编号（空格与小写变体）被拒绝。
  const trip2 = await createTrip(h, 'seller', orderA.orderNo, {
    plateNo: '苏E22222',
    driverName: '李四',
    driverPhone: '13800000002',
  });
  const trip2Base = `/api/orders/${orderA.orderNo}/trips/${trip2.id}`;
  const dupAcrossTrips = await api('seller', trip2Base + '/load', {
    method: 'PUT',
    body: { weightTons: '5', tickets: [{ ticketNo: ' bz-001 ', description: '重复编号' }] },
    status: 409,
  });
  assert.equal(dupAcrossTrips.error.code, 'DUPLICATE_TICKET');
  assert.equal(dupAcrossTrips.error.details.tripSeq, 1);
  detail = await api('seller', `/api/orders/${orderA.orderNo}`, { status: 200 });
  assert.deepEqual(detail.order.trips[1].loadTickets, []);
  await api('seller', trip2Base + '/load', {
    method: 'PUT',
    body: { weightTons: '5', tickets: [{ ticketNo: 'BZ-002', description: '第二车装货磅单' }] },
    status: 200,
  });

  // 其他未关闭订单出现相同编号：仅返回 notice 提示，不阻断。
  const tripB = await createTrip(h, 'seller', orderB.orderNo);
  const noticeResult = await api('seller', `/api/orders/${orderB.orderNo}/trips/${tripB.id}/load`, {
    method: 'PUT',
    body: { weightTons: '10', tickets: [{ ticketNo: 'bz-001', description: '跨订单同编号' }] },
    status: 200,
  });
  assert.equal(noticeResult.notice.length, 1);
  assert.ok(noticeResult.notice[0].includes(orderA.orderNo));
  assert.equal(noticeResult.trip.loadTickets[0].ticketNo, 'bz-001');

  // 铅封：照片用途与照片归属校验；加铅封后锁定装货。
  const sealPhoto1 = await uploadImage(h, orderA.orderNo, trip1.id, 'SEAL', JPEG);
  assert.equal(sealPhoto1.status, 201);
  const wrongPurpose = await api('seller', tripBase + '/seal', {
    method: 'PUT',
    body: { sealNo: 'SF-WRONG', photoAttachmentId: loadPhoto.data.id },
    status: 400,
  });
  assert.equal(wrongPurpose.error.code, 'INVALID_INPUT');
  await api('seller', tripBase + '/seal', {
    method: 'PUT',
    body: { sealNo: 'SF-T1', photoAttachmentId: sealPhoto1.data.id },
    status: 200,
  });
  const sealAgain = await api('seller', tripBase + '/seal', {
    method: 'PUT',
    body: { sealNo: 'SF-T1', photoAttachmentId: sealPhoto1.data.id },
    status: 409,
  });
  assert.equal(sealAgain.error.code, 'STATE_CONFLICT');
  await api('seller', tripBase + '/load', {
    method: 'PUT',
    body: { weightTons: '20', tickets: [{ ticketNo: 'BZ-099', description: '已铅封后修改' }] },
    status: 409,
  });
  const uploadAfterSeal = await uploadImage(h, orderA.orderNo, trip1.id, 'LOAD_TICKET', PNG);
  assert.equal(uploadAfterSeal.status, 409);

  // 验封异常照片时机：尚未到达时不能上传。
  const earlyUnseal = await uploadImage(h, orderA.orderNo, trip2.id, 'UNSEAL_EXCEPTION', PNG);
  assert.equal(earlyUnseal.status, 409);

  // 在途节点顺序。
  for (const [body, status] of [
    [{ type: 'FLY', location: '甲地' }, 400],
    [{ type: 'DEPART', location: '  ' }, 400],
    [{ type: 'ARRIVE', location: '太仓港区' }, 409],
  ]) {
    await api('seller', tripBase + '/transit', { method: 'POST', body, status });
  }
  await api('seller', tripBase + '/transit', {
    method: 'POST',
    body: { type: 'DEPART', location: '启海港区' },
    status: 200,
  });
  await api('seller', tripBase + '/transit', {
    method: 'POST',
    body: { type: 'ARRIVE', location: '太仓港区' },
    status: 200,
  });
  await api('seller', tripBase + '/transit', {
    method: 'POST',
    body: { type: 'ARRIVE', location: '重复到达' },
    status: 409,
  });
  await api('seller', tripBase + '/transit', {
    method: 'POST',
    body: { type: 'TRANSIT', location: '到达后追加' },
    status: 409,
  });

  // 第二车完成铅封，但未到达不能验封。
  const sealPhoto2 = await uploadImage(h, orderA.orderNo, trip2.id, 'SEAL', JPEG);
  await api('seller', trip2Base + '/seal', {
    method: 'PUT',
    body: { sealNo: 'SF-T2', photoAttachmentId: sealPhoto2.data.id },
    status: 200,
  });
  await api('seller', trip2Base + '/seal-check', {
    method: 'PUT',
    body: { result: 'NORMAL' },
    status: 409,
  });

  // 验封入参校验。
  for (const body of [
    { result: 'NORMAL', note: '不应说明' },
    { result: 'NORMAL', photoIds: [sealPhoto1.data.id] },
    { result: 'ABNORMAL' },
    { result: 'ABNORMAL', note: '铅封破损' },
    { result: 'ABNORMAL', note: '铅封破损', photoIds: [sealPhoto1.data.id] },
    { result: 'ABNORMAL', note: '铅封破损', photoIds: [] },
    { result: 'ABNORMAL', note: '铅封破损', photoIds: [1, 2, 3, 4] },
  ]) {
    await api('seller', tripBase + '/seal-check', { method: 'PUT', body, status: 400 });
  }
  const normalCheck = await api('seller', tripBase + '/seal-check', {
    method: 'PUT',
    body: { result: 'NORMAL' },
    status: 200,
  });
  assert.equal(normalCheck.trip.sealCheckResult, 'NORMAL');
  assert.equal(normalCheck.trip.sealCheckNote, null);
  assert.deepEqual(normalCheck.trip.sealCheckPhotos, []);

  const unsealPhoto = await uploadImage(h, orderA.orderNo, trip1.id, 'UNSEAL_EXCEPTION', PNG);
  assert.equal(unsealPhoto.status, 201);
  const abnormalCheck = await api('seller', tripBase + '/seal-check', {
    method: 'PUT',
    body: {
      result: 'ABNORMAL',
      note: '铅封编号不一致且外观破损',
      photoIds: [unsealPhoto.data.id],
    },
    status: 200,
  });
  assert.equal(abnormalCheck.trip.sealCheckResult, 'ABNORMAL');
  assert.equal(abnormalCheck.trip.sealCheckNote, '铅封编号不一致且外观破损');
  assert.equal(abnormalCheck.trip.sealCheckPhotos.length, 1);

  // 卸货：未到达/未验封拒绝；本车次区间 19.95 吨；同订单重复编号拒绝。
  await api('seller', trip2Base + '/unload', {
    method: 'PUT',
    body: { weightTons: '5', tickets: [{ ticketNo: 'XZ-002', description: '未到达卸货' }] },
    status: 409,
  });
  for (const body of [
    { weightTons: '19.95', tickets: [] },
    { weightTons: '19.95', tickets: [{ ticketNo: 'XZ-001', description: '' }] },
  ]) {
    await api('seller', tripBase + '/unload', { method: 'PUT', body, status: 400 });
  }
  await api('seller', tripBase + '/unload', {
    method: 'PUT',
    body: { weightTons: '19.95', tickets: [{ ticketNo: 'XZ-001', description: '第一车卸货磅单' }] },
    status: 200,
  });
  await api('seller', trip2Base + '/transit', {
    method: 'POST',
    body: { type: 'DEPART', location: '启海港区' },
    status: 200,
  });
  await api('seller', trip2Base + '/transit', {
    method: 'POST',
    body: { type: 'ARRIVE', location: '太仓港区' },
    status: 200,
  });
  await api('seller', trip2Base + '/seal-check', {
    method: 'PUT',
    body: { result: 'NORMAL' },
    status: 200,
  });
  const dupUnload = await api('seller', trip2Base + '/unload', {
    method: 'PUT',
    body: { weightTons: '5', tickets: [{ ticketNo: ' xz-001 ', description: '重复卸货编号' }] },
    status: 409,
  });
  assert.equal(dupUnload.error.code, 'DUPLICATE_TICKET');
  assert.equal(dupUnload.error.details.tripSeq, 1);
  await api('seller', trip2Base + '/unload', {
    method: 'PUT',
    body: { weightTons: '5', tickets: [{ ticketNo: 'XZ-002', description: '第二车卸货磅单' }] },
    status: 200,
  });

  // 提交：合计装货 25 吨、卸货 24.95 吨、差异率 0.2% 未超差；含铅封异常。
  const submitted = await api('seller', `/api/orders/${orderA.orderNo}/submit`, {
    method: 'POST',
    body: {},
    status: 200,
  });
  const version = submitted.order.latestVersionDetail;
  assert.equal(version.loadedTotalKg, 25_000);
  assert.equal(version.unloadedTotalKg, 24_950);
  assert.equal(version.settlementKg, 25_000);
  assert.equal(version.settlementFen, 10_000_000);
  assert.equal(version.orderDiffRate, 0.002);
  assert.equal(version.overTolerance, false);
  assert.equal(version.hasSealIssue, true);
  assert.equal(version.diffNote, null);
  assert.equal(version.tripDiffRates.length, 2);
  assert.equal(version.tripDiffRates[0].seq, 1);
  assert.equal(version.tripDiffRates[0].diffRate, 0.0025);
  assert.equal(version.tripDiffRates[1].diffRate, 0);

  // 铅封异常须勾选已阅知。
  const noAck = await api('buyer', `/api/orders/${orderA.orderNo}/buyer-confirm`, {
    method: 'POST',
    body: { version: 1, acknowledged: false },
    status: 409,
  });
  assert.equal(noAck.error.code, 'ACK_REQUIRED');
  assert.equal(noAck.error.details.hasSealIssue, true);
  assert.equal(noAck.error.details.overTolerance, false);
  await api('buyer', `/api/orders/${orderA.orderNo}/buyer-confirm`, {
    method: 'POST',
    body: { version: 1, acknowledged: true },
    status: 200,
  });
  await api('seller', `/api/orders/${orderA.orderNo}/final-confirm`, {
    method: 'POST',
    body: {},
    status: 200,
  });
  const buyerDetail = await api('buyer', `/api/orders/${orderA.orderNo}`, { status: 200 });
  assert.equal(buyerDetail.account.totalFen, 20_000_000);
  assert.equal(buyerDetail.account.reservedFen, 4_000_000);
  assert.equal(buyerDetail.account.availableFen, 16_000_000);
  const quoteAfter = (await api('seller', '/api/quotes', { status: 200 })).quotes[0];
  assert.equal(quoteAfter.occupiedKg, 10_000);
  assert.equal(quoteAfter.soldKg, 25_000);
  assert.equal(quoteAfter.remainingKg, 15_000);

  // 每个订单最多 20 个车次。
  for (let index = 0; index < 19; index += 1) {
    await createTrip(h, 'seller', orderB.orderNo, {
      plateNo: '苏E3' + String(index).padStart(4, '0'),
      driverName: '司机' + index,
      driverPhone: '139' + String(index).padStart(8, '0'),
    });
  }
  const orderBDetail = await api('seller', `/api/orders/${orderB.orderNo}`, { status: 200 });
  assert.equal(orderBDetail.order.trips.length, 20);
  const tooMany = await api('seller', `/api/orders/${orderB.orderNo}/trips`, {
    method: 'POST',
    body: { plateNo: '苏E99999', driverName: '超限', driverPhone: '13999999999' },
    status: 409,
  });
  assert.equal(tooMany.error.code, 'STATE_CONFLICT');
  assert.match(tooMany.error.message, /20/);
});

test('车次照片：类型魔数、5 MB 限制、用途时机、存储命名与读取权限', async (t) => {
  const clock = createClock();
  const h = await createHarness(t, {
    clock,
    before(db) {
      db.exec(`
        INSERT INTO sellers (id, name) VALUES ('seller-b', '其他卖家');
        INSERT INTO identities (id, role, subject_id, display_name, token)
          VALUES ('user-seller-b', 'seller', 'seller-b', '销售员 B', 'classroom-seller-b');
        INSERT INTO buyers (id, name, status) VALUES ('buyer-b', '其他买家', 'APPROVED');
        INSERT INTO identities (id, role, subject_id, display_name, token)
          VALUES ('user-buyer-b', 'buyer', 'buyer-b', '采购员 B', 'classroom-buyer-b');
      `);
    },
  });
  const api = (role, path, options) => h.request(role, path, options);

  await deposit(h, { paymentNo: 'PAY-ATT', amountYuan: '80000' });
  const quote = await publishQuote(h, { price: '3800', tons: '50' });
  const order = (
    await placeOrder(h, {
      requestKey: 'REQ-ATT',
      quoteId: quote.id,
      pickupType: 'DELIVERY',
      deliveryAddressId: 'address-01',
      purchaseTons: '20',
      requiredTime: isoAfter(clock, HOUR),
      confirmedAmountYuan: '80000',
    })
  ).order;
  const orderNo = order.orderNo;
  const attachPath = `/api/orders/${orderNo}/attachments`;
  await acceptAndStart(h, orderNo);
  const trip = await createTrip(h, 'seller', orderNo);

  // 鉴权与角色。
  const anonymous = await h.raw(null, attachPath, {
    method: 'POST',
    body: PNG,
    headers: { 'x-purpose': 'LOAD_TICKET', 'x-trip-id': String(trip.id) },
  });
  assert.equal(anonymous.status, 401);
  assert.equal(anonymous.data.error.code, 'UNAUTHORIZED');
  const asBuyer = await uploadImage(h, orderNo, trip.id, 'LOAD_TICKET', PNG, 'buyer');
  assert.equal(asBuyer.status, 403);
  assert.equal(asBuyer.data.error.code, 'FORBIDDEN');
  const asOps = await uploadImage(h, orderNo, trip.id, 'LOAD_TICKET', PNG, 'ops');
  assert.equal(asOps.status, 403);
  const asOtherSeller = await uploadImage(h, orderNo, trip.id, 'LOAD_TICKET', PNG, 'seller-b');
  assert.equal(asOtherSeller.status, 404);
  assert.equal(asOtherSeller.data.error.code, 'NOT_FOUND');

  // 请求头、用途与基础校验。
  for (const [headers, status, code] of [
    [{ 'x-trip-id': String(trip.id) }, 400, 'INVALID_INPUT'],
    [{ 'x-purpose': 'AVATAR', 'x-trip-id': String(trip.id) }, 400, 'INVALID_INPUT'],
    [{ 'x-purpose': 'LOAD_TICKET' }, 400, 'INVALID_INPUT'],
    [{ 'x-purpose': 'LOAD_TICKET', 'x-trip-id': 'abc' }, 400, 'INVALID_INPUT'],
    [{ 'x-purpose': 'LOAD_TICKET', 'x-trip-id': '99999' }, 404, 'NOT_FOUND'],
  ]) {
    const result = await h.raw('seller', attachPath, {
      method: 'POST',
      body: PNG,
      headers: { 'Content-Type': 'application/octet-stream', ...headers },
    });
    assert.equal(result.status, status, JSON.stringify(headers));
    assert.equal(result.data.error.code, code, JSON.stringify(headers));
  }
  const sealBeforeLoad = await uploadImage(h, orderNo, trip.id, 'SEAL', JPEG);
  assert.equal(sealBeforeLoad.status, 409);
  assert.equal(sealBeforeLoad.data.error.code, 'STATE_CONFLICT');
  const empty = await uploadImage(h, orderNo, trip.id, 'LOAD_TICKET', Buffer.alloc(0));
  assert.equal(empty.status, 400);
  const text = await uploadImage(
    h,
    orderNo,
    trip.id,
    'LOAD_TICKET',
    Buffer.from('this is not an image'),
  );
  assert.equal(text.status, 415);
  assert.equal(text.data.error.code, 'UNSUPPORTED_MEDIA_TYPE');
  const gif = await uploadImage(
    h,
    orderNo,
    trip.id,
    'LOAD_TICKET',
    Buffer.from('GIF89a-not-supported'),
  );
  assert.equal(gif.status, 415);
  const tooLarge = await uploadImage(
    h,
    orderNo,
    trip.id,
    'LOAD_TICKET',
    Buffer.alloc(5 * 1024 * 1024 + 1, 0xff),
  );
  assert.equal(tooLarge.status, 413);
  assert.equal(tooLarge.data.error.code, 'PAYLOAD_TOO_LARGE');
  assert.equal((await readdir(h.uploadDir).catch(() => [])).length, 0);

  // 三种真实格式的魔数识别与落盘。
  const uploaded = [];
  for (const [buffer, mime, ext] of [
    [JPEG, 'image/jpeg', '.jpg'],
    [PNG, 'image/png', '.png'],
    [WEBP, 'image/webp', '.webp'],
  ]) {
    const result = await uploadImage(h, orderNo, trip.id, 'LOAD_TICKET', buffer);
    assert.equal(result.status, 201, JSON.stringify(result.data));
    assert.equal(result.data.mime, mime);
    assert.equal(result.data.purpose, 'LOAD_TICKET');
    assert.equal(result.data.sizeBytes, buffer.length);
    assert.equal(result.data.url, '/api/attachments/' + result.data.id);
    const textData = JSON.stringify(result.data);
    assert.ok(!textData.includes(h.uploadDir));
    assert.ok(!textData.includes('storageKey'));
    uploaded.push({ ...result.data, buffer, ext });
  }
  const files = await readdir(h.uploadDir);
  assert.equal(files.length, 3);
  for (const ext of ['.jpg', '.png', '.webp']) {
    assert.ok(
      files.some((name) => name.endsWith(ext) && name.length > ext.length + 10),
      ext,
    );
  }
  assert.ok(!JSON.stringify(JSON.stringify(uploaded)).includes(h.uploadDir));

  // 读取权限：本单买卖双方可以读取；运营、其他企业、其他卖家 404；未登录 401。
  for (const item of uploaded) {
    for (const role of ['seller', 'buyer']) {
      const response = await h.raw(role, '/api/attachments/' + item.id);
      assert.equal(response.status, 200, role);
      assert.equal(response.headers.get('content-type'), item.mime);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.ok(Buffer.isBuffer(response.data));
      assert.ok(response.data.equals(item.buffer));
    }
    for (const role of ['ops', 'buyer-b', 'seller-b']) {
      const denied = await h.raw(role, '/api/attachments/' + item.id);
      assert.equal(denied.status, 404, role);
      assert.equal(denied.data.error.code, 'NOT_FOUND');
    }
    const anonymousRead = await h.raw(null, '/api/attachments/' + item.id);
    assert.equal(anonymousRead.status, 401);
  }
  assert.equal(
    (await api('seller', '/api/attachments/99999', { status: 404 })).error.code,
    'NOT_FOUND',
  );
  assert.equal(
    (await api('seller', '/api/attachments/abc', { status: 404 })).error.code,
    'NOT_FOUND',
  );

  // 使用其中两张作为装货凭证照片。
  await api('seller', `/api/orders/${orderNo}/trips/${trip.id}/load`, {
    method: 'PUT',
    body: {
      weightTons: '20',
      tickets: [
        {
          ticketNo: 'BZ-ATT-1',
          description: '带照片装货凭证',
          photoIds: [uploaded[0].id, uploaded[1].id],
        },
      ],
    },
    status: 200,
  });

  // 用途时机：未到达不能传验封异常照片；未验封不能传卸货凭证照片。
  assert.equal((await uploadImage(h, orderNo, trip.id, 'UNSEAL_EXCEPTION', PNG)).status, 409);
  assert.equal((await uploadImage(h, orderNo, trip.id, 'UNLOAD_TICKET', PNG)).status, 409);

  // 铅封照片与登记；已加铅封后不能继续上传装货凭证照片。
  const sealPhoto = await uploadImage(h, orderNo, trip.id, 'SEAL', JPEG);
  assert.equal(sealPhoto.status, 201);
  await api('seller', `/api/orders/${orderNo}/trips/${trip.id}/seal`, {
    method: 'PUT',
    body: { sealNo: 'SF-ATT', photoAttachmentId: sealPhoto.data.id },
    status: 200,
  });
  assert.equal((await uploadImage(h, orderNo, trip.id, 'LOAD_TICKET', PNG)).status, 409);
  assert.equal((await readdir(h.uploadDir)).length, 4);

  // 重启后附件元数据与文件仍可读回。
  await h.stop();
  await h.start();
  const afterRestart = await h.raw('seller', '/api/attachments/' + sealPhoto.data.id);
  assert.equal(afterRestart.status, 200);
  assert.ok(afterRestart.data.equals(JPEG));
  const detail = await api('buyer', `/api/orders/${orderNo}`, { status: 200 });
  assert.equal(detail.order.trips[0].sealPhoto.id, sealPhoto.data.id);
  assert.equal(detail.order.trips[0].loadTickets[0].photos.length, 2);
});

test('非履约中订单不能上传附件', async (t) => {
  const clock = createClock();
  const h = await createHarness(t, { clock });
  await deposit(h, { paymentNo: 'PAY-ATT2', amountYuan: '10000' });
  const quote = await publishQuote(h, { price: '3800', tons: '50' });
  const order = (
    await placeOrder(h, {
      requestKey: 'REQ-ATT2',
      quoteId: quote.id,
      pickupType: 'DELIVERY',
      deliveryAddressId: 'address-01',
      purchaseTons: '2',
      requiredTime: isoAfter(clock, HOUR),
      confirmedAmountYuan: '8000',
    })
  ).order;
  const result = await uploadImage(h, order.orderNo, 1, 'LOAD_TICKET', PNG);
  assert.equal(result.status, 409);
  assert.equal(result.data.error.code, 'STATE_CONFLICT');
  assert.equal((await readdir(h.uploadDir).catch(() => [])).length, 0);
});

test('最终确认并发只扣款一次；接单与运营关闭并发只生效一次', async (t) => {
  const clock = createClock();
  const h = await createHarness(t, { clock });
  const api = (role, path, options) => h.request(role, path, options);
  await deposit(h, { paymentNo: 'PAY-CONC', amountYuan: '160000' });
  const quote = await publishQuote(h, { price: '3800', tons: '50' });

  // 第一单推进到待卖家确认。
  const orderA = (
    await placeOrder(h, {
      requestKey: 'REQ-CONC-A',
      quoteId: quote.id,
      pickupType: 'DELIVERY',
      deliveryAddressId: 'address-01',
      purchaseTons: '20',
      requiredTime: isoAfter(clock, HOUR),
      confirmedAmountYuan: '80000',
    })
  ).order;
  await acceptAndStart(h, orderA.orderNo);
  const trip = await createTrip(h, 'seller', orderA.orderNo);
  await api('seller', `/api/orders/${orderA.orderNo}/trips/${trip.id}/load`, {
    method: 'PUT',
    body: { weightTons: '20', tickets: [{ ticketNo: 'BZ-C1', description: '装货' }] },
    status: 200,
  });
  const sealPhoto = await uploadImage(h, orderA.orderNo, trip.id, 'SEAL', JPEG);
  await api('seller', `/api/orders/${orderA.orderNo}/trips/${trip.id}/seal`, {
    method: 'PUT',
    body: { sealNo: 'SF-C1', photoAttachmentId: sealPhoto.data.id },
    status: 200,
  });
  await api('seller', `/api/orders/${orderA.orderNo}/trips/${trip.id}/transit`, {
    method: 'POST',
    body: { type: 'DEPART', location: '启海港区' },
    status: 200,
  });
  await api('seller', `/api/orders/${orderA.orderNo}/trips/${trip.id}/transit`, {
    method: 'POST',
    body: { type: 'ARRIVE', location: '太仓港区' },
    status: 200,
  });
  await api('seller', `/api/orders/${orderA.orderNo}/trips/${trip.id}/seal-check`, {
    method: 'PUT',
    body: { result: 'NORMAL' },
    status: 200,
  });
  await api('seller', `/api/orders/${orderA.orderNo}/trips/${trip.id}/unload`, {
    method: 'PUT',
    body: { weightTons: '20', tickets: [{ ticketNo: 'XZ-C1', description: '卸货' }] },
    status: 200,
  });
  await api('seller', `/api/orders/${orderA.orderNo}/submit`, {
    method: 'POST',
    body: {},
    status: 200,
  });
  await api('buyer', `/api/orders/${orderA.orderNo}/buyer-confirm`, {
    method: 'POST',
    body: { version: 1, acknowledged: false },
    status: 200,
  });

  // 卖家最终确认与运营代最终确认并发：都返回 200，只扣款一次。
  const [sellerFinal, opsProxy] = await Promise.all([
    h.raw('seller', `/api/orders/${orderA.orderNo}/final-confirm`, { method: 'POST', body: {} }),
    h.raw('ops', `/api/ops/orders/${orderA.orderNo}/proxy-confirm`, {
      method: 'POST',
      body: { reason: '并发兜底' },
    }),
  ]);
  assert.equal(sellerFinal.status, 200);
  assert.equal(opsProxy.status, 200);
  const completed = await api('ops', '/api/ops/orders/' + orderA.orderNo, { status: 200 });
  assert.equal(completed.order.status, 'COMPLETED');
  assert.ok(['SELLER', 'OPS'].includes(completed.order.completedByRole));
  assert.equal(completed.account.reservedFen, 0);
  assert.equal(completed.account.totalFen, 8_000_000);
  const entriesA = await api('ops', '/api/ledger?orderNo=' + orderA.orderNo, { status: 200 });
  assert.deepEqual(
    entriesA.entries.map((entry) => entry.type),
    ['FREEZE', 'CHARGE'],
  );
  assert.equal(entriesA.entries[1].amountFen, 8_000_000);
  const quoteAfterA = (await api('seller', '/api/quotes', { status: 200 })).quotes[0];
  assert.equal(quoteAfterA.occupiedKg, 0);
  assert.equal(quoteAfterA.soldKg, 20_000);

  // 接单与运营关闭并发：只生效一次、只产生 1 条解冻流水。
  const orderB = (
    await placeOrder(h, {
      requestKey: 'REQ-CONC-B',
      quoteId: quote.id,
      pickupType: 'DELIVERY',
      deliveryAddressId: 'address-01',
      purchaseTons: '20',
      requiredTime: isoAfter(clock, HOUR),
      confirmedAmountYuan: '80000',
    })
  ).order;
  const [accept, close] = await Promise.all([
    h.raw('seller', `/api/orders/${orderB.orderNo}/accept`, { method: 'POST', body: {} }),
    h.raw('ops', `/api/ops/orders/${orderB.orderNo}/close`, {
      method: 'POST',
      body: { reason: '并发兜底关闭' },
    }),
  ]);
  assert.equal(close.status, 200);
  assert.ok([200, 409].includes(accept.status));
  if (accept.status === 409) assert.equal(accept.data.error.code, 'STATE_CONFLICT');
  const closedB = await api('ops', '/api/ops/orders/' + orderB.orderNo, { status: 200 });
  assert.equal(closedB.order.status, 'CLOSED');
  assert.equal(closedB.order.closeReason, 'OPS_CLOSE');
  assert.equal(closedB.order.closeReasonText, '并发兜底关闭');
  assert.equal(closedB.account.reservedFen, 0);
  assert.equal(closedB.account.totalFen, 8_000_000);
  assert.equal(closedB.account.availableFen, 8_000_000);
  const entriesB = await api('ops', '/api/ledger?orderNo=' + orderB.orderNo, { status: 200 });
  assert.deepEqual(
    entriesB.entries.map((entry) => entry.type),
    ['FREEZE', 'UNFREEZE'],
  );
  const quoteAfterB = (await api('seller', '/api/quotes', { status: 200 })).quotes[0];
  assert.equal(quoteAfterB.occupiedKg, 0);

  // 同一卖家并发接单两次：只有一次成功。
  const orderC = (
    await placeOrder(h, {
      requestKey: 'REQ-CONC-C',
      quoteId: quote.id,
      pickupType: 'DELIVERY',
      deliveryAddressId: 'address-01',
      purchaseTons: '20',
      requiredTime: isoAfter(clock, HOUR),
      confirmedAmountYuan: '80000',
    })
  ).order;
  const doubleAccept = await Promise.all([
    h.raw('seller', `/api/orders/${orderC.orderNo}/accept`, { method: 'POST', body: {} }),
    h.raw('seller', `/api/orders/${orderC.orderNo}/accept`, { method: 'POST', body: {} }),
  ]);
  assert.deepEqual(doubleAccept.map((item) => item.status).sort(), [200, 409]);
  const acceptedC = await api('seller', `/api/orders/${orderC.orderNo}`, { status: 200 });
  assert.equal(acceptedC.order.status, 'ACCEPTED');
});

test('运营关闭覆盖各状态、超时优先与已完成订单限制', async (t) => {
  const clock = createClock();
  const h = await createHarness(t, { clock, acceptTimeoutMinutes: 1 });
  const api = (role, path, options) => h.request(role, path, options);
  await deposit(h, { paymentNo: 'PAY-CLOSE', amountYuan: '200000' });
  const quote = await publishQuote(h, { price: '3800', tons: '50' });

  async function makeDeliveryOrder(requestKey, tons, amount) {
    const created = await placeOrder(h, {
      requestKey,
      quoteId: quote.id,
      pickupType: 'DELIVERY',
      deliveryAddressId: 'address-01',
      purchaseTons: tons,
      requiredTime: isoAfter(clock, HOUR),
      confirmedAmountYuan: amount,
    });
    return created.order;
  }
  async function completeTrip(orderNo, seqLabel, tons) {
    await acceptAndStart(h, orderNo);
    const trip = await createTrip(h, 'seller', orderNo, {
      plateNo: '苏E' + seqLabel,
      driverName: '司机' + seqLabel,
      driverPhone: '1370000000' + seqLabel,
    });
    await api('seller', `/api/orders/${orderNo}/trips/${trip.id}/load`, {
      method: 'PUT',
      body: {
        weightTons: tons,
        tickets: [{ ticketNo: 'BZ-' + seqLabel, description: '装货' }],
      },
      status: 200,
    });
    const sealPhoto = await uploadImage(h, orderNo, trip.id, 'SEAL', JPEG);
    await api('seller', `/api/orders/${orderNo}/trips/${trip.id}/seal`, {
      method: 'PUT',
      body: { sealNo: 'SF-' + seqLabel, photoAttachmentId: sealPhoto.data.id },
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
      body: {
        weightTons: tons,
        tickets: [{ ticketNo: 'XZ-' + seqLabel, description: '卸货' }],
      },
      status: 200,
    });
    await api('seller', `/api/orders/${orderNo}/submit`, { method: 'POST', body: {}, status: 200 });
  }

  // 待接单阶段直接运营关闭。
  const pendingOrder = await makeDeliveryOrder('REQ-CLOSE-PENDING', '5', '20000');
  const closedPending = await api('ops', `/api/ops/orders/${pendingOrder.orderNo}/close`, {
    method: 'POST',
    body: { reason: '买家申请取消' },
    status: 200,
  });
  assert.equal(closedPending.order.status, 'CLOSED');
  assert.equal(closedPending.order.closeReason, 'OPS_CLOSE');
  assert.equal(closedPending.account.reservedFen, 0);

  // 待买家确认（履约中已提交）阶段强制关闭：解冻、释放占用、不扣款。
  const submittedOrder = await makeDeliveryOrder('REQ-CLOSE-SUBMIT', '20', '80000');
  await completeTrip(submittedOrder.orderNo, '1', '20');
  const buyerDetail = await api('buyer', `/api/orders/${submittedOrder.orderNo}`, { status: 200 });
  assert.equal(buyerDetail.order.status, 'PENDING_BUYER_CONFIRM');
  const closedSubmitted = await api('ops', `/api/ops/orders/${submittedOrder.orderNo}/close`, {
    method: 'POST',
    body: { reason: '双方协商终止' },
    status: 200,
  });
  assert.equal(closedSubmitted.order.status, 'CLOSED');
  assert.equal(closedSubmitted.order.closeReason, 'OPS_CLOSE');
  assert.equal(closedSubmitted.account.totalFen, 20_000_000);
  assert.equal(closedSubmitted.account.reservedFen, 0);
  const closedEntries = await api('ops', '/api/ledger?orderNo=' + submittedOrder.orderNo, {
    status: 200,
  });
  assert.deepEqual(
    closedEntries.entries.map((entry) => entry.type),
    ['FREEZE', 'UNFREEZE'],
  );
  await api('buyer', `/api/orders/${submittedOrder.orderNo}/buyer-confirm`, {
    method: 'POST',
    body: { version: 1, acknowledged: true },
    status: 409,
  });
  await api('seller', `/api/orders/${submittedOrder.orderNo}/submit`, {
    method: 'POST',
    body: {},
    status: 409,
  });
  const quoteAfterClose = (await api('seller', '/api/quotes', { status: 200 })).quotes[0];
  assert.equal(quoteAfterClose.occupiedKg, 0);
  assert.equal(quoteAfterClose.soldKg, 0);
  assert.equal(quoteAfterClose.remainingKg, 50_000);

  // 已完成订单：不能强制关闭；代最终确认幂等。
  const completedOrder = await makeDeliveryOrder('REQ-CLOSE-DONE', '10', '40000');
  await completeTrip(completedOrder.orderNo, '2', '10');
  await api('buyer', `/api/orders/${completedOrder.orderNo}/buyer-confirm`, {
    method: 'POST',
    body: { version: 1, acknowledged: false },
    status: 200,
  });
  await api('seller', `/api/orders/${completedOrder.orderNo}/final-confirm`, {
    method: 'POST',
    body: {},
    status: 200,
  });
  const closeCompleted = await api('ops', `/api/ops/orders/${completedOrder.orderNo}/close`, {
    method: 'POST',
    body: { reason: '尝试关闭已完成订单' },
    status: 409,
  });
  assert.equal(closeCompleted.error.code, 'STATE_CONFLICT');
  const proxyCompleted = await api(
    'ops',
    `/api/ops/orders/${completedOrder.orderNo}/proxy-confirm`,
    {
      method: 'POST',
      body: { reason: '重复代确认' },
      status: 200,
    },
  );
  assert.equal(proxyCompleted.order.status, 'COMPLETED');
  assert.equal(proxyCompleted.duplicate, true);
  const accountAfterCompleted = (await api('ops', '/api/deposits', { status: 200 })).accounts[0];
  assert.equal(accountAfterCompleted.totalFen, 16_000_000);
  assert.equal(accountAfterCompleted.reservedFen, 0);

  // 待接单超时后运营再关闭：按超时关闭幂等返回，只产生 1 条解冻流水。
  const timeoutOrder = await makeDeliveryOrder('REQ-CLOSE-TIMEOUT', '5', '20000');
  clock.advance(60_001);
  const closeAfterTimeout = await api('ops', `/api/ops/orders/${timeoutOrder.orderNo}/close`, {
    method: 'POST',
    body: { reason: '超时后再关闭' },
    status: 200,
  });
  assert.equal(closeAfterTimeout.order.status, 'CLOSED');
  assert.equal(closeAfterTimeout.order.closeReason, 'ACCEPT_TIMEOUT');
  assert.equal(closeAfterTimeout.order.closeReasonText, '接单超时关闭');
  assert.equal(closeAfterTimeout.order.closedBy, null);
  assert.equal(closeAfterTimeout.duplicate, true);
  assert.equal(closeAfterTimeout.account.reservedFen, 0);
  const timeoutEntries = await api('ops', '/api/ledger?orderNo=' + timeoutOrder.orderNo, {
    status: 200,
  });
  assert.deepEqual(
    timeoutEntries.entries.map((entry) => entry.type),
    ['FREEZE', 'UNFREEZE'],
  );
  assert.equal(timeoutEntries.entries[1].reason, '接单超时关闭');
  assert.equal(timeoutEntries.entries[1].operatorRole, 'system');
});
