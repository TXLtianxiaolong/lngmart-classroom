import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { openClassroomDatabase } from '../server/database.js';
import { createClassroomServer } from '../server/index.js';

export const JPEG = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01,
  0x00, 0x01, 0x00, 0x00, 0xff, 0xd9,
]);
export const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('classroom-png-body'),
]);
export const WEBP = Buffer.concat([
  Buffer.from('RIFF'),
  Buffer.from([0x18, 0x00, 0x00, 0x00]),
  Buffer.from('WEBPVP8 '),
  Buffer.from('classroom-webp-body'),
]);

export function createClock(start = '2026-12-26T04:00:00.000Z') {
  let current = typeof start === 'number' ? start : Date.parse(start);
  return {
    now: () => new Date(current),
    advance(milliseconds) {
      current += milliseconds;
    },
    iso: () => new Date(current).toISOString(),
    ms: () => current,
  };
}

export function isoAfter(clock, milliseconds) {
  return new Date(clock.ms() + milliseconds).toISOString();
}

export async function createHarness(t, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'lngmart-trade-'));
  const dbPath = options.dbPath ?? join(dir, 'classroom.sqlite');
  const uploadDir = options.uploadDir ?? join(dir, 'uploads');
  const setupKey = options.setupKey ?? 'setup-' + Math.random().toString(36).slice(2);
  const clock = options.clock ?? null;
  const baseOptions = {
    dbPath,
    uploadDir,
    setupKey,
    readOnly: options.readOnly ?? false,
    now: clock ? clock.now : options.now,
  };
  if (options.acceptTimeoutMinutes !== undefined) {
    baseOptions.acceptTimeoutMinutes = options.acceptTimeoutMinutes;
  }
  if (options.before) {
    const db = openClassroomDatabase(dbPath);
    try {
      await options.before(db);
    } finally {
      db.close();
    }
  }
  let server;
  let origin;
  async function start(overrides = {}) {
    server = createClassroomServer({ ...baseOptions, ...overrides });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    origin = 'http://127.0.0.1:' + server.address().port;
  }
  async function stop() {
    if (!server?.listening) return;
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
  await start();
  t.after(async () => {
    await stop();
    await rm(dir, { recursive: true, force: true });
  });

  async function raw(role, path, { method = 'GET', body, headers = {}, setup = false } = {}) {
    const requestHeaders = { ...headers };
    if (setup) requestHeaders.Authorization = 'Bearer ' + setupKey;
    else if (role) requestHeaders.Authorization = 'Bearer classroom-' + role;
    let payload;
    if (body !== undefined) {
      if (Buffer.isBuffer(body) || typeof body === 'string') {
        payload = body;
      } else {
        requestHeaders['Content-Type'] = requestHeaders['Content-Type'] ?? 'application/json';
        payload = JSON.stringify(body);
      }
    }
    const response = await fetch(origin + path, { method, headers: requestHeaders, body: payload });
    const type = response.headers.get('content-type') || '';
    const data = type.includes('application/json')
      ? await response.json()
      : Buffer.from(await response.arrayBuffer());
    return { status: response.status, data, headers: response.headers };
  }

  async function request(role, path, options = {}) {
    const result = await raw(role, path, options);
    if (options.status !== undefined) {
      const expected = Array.isArray(options.status) ? options.status : [options.status];
      assert.ok(
        expected.includes(result.status),
        `${options.method ?? 'GET'} ${path} => ${result.status}: ${JSON.stringify(result.data)}`,
      );
    }
    return result.data;
  }

  return {
    dir,
    dbPath,
    uploadDir,
    setupKey,
    clock,
    baseOptions,
    request,
    raw,
    start,
    stop,
    get origin() {
      return origin;
    },
  };
}

export async function deposit(
  h,
  { paymentNo = 'PAY-001', amountYuan = '80000', buyerId = 'buyer-01' } = {},
) {
  const result = await h.raw('ops', '/api/deposits', {
    method: 'POST',
    body: { buyerId, paymentNo, amountYuan },
  });
  assert.ok([200, 201].includes(result.status), JSON.stringify(result.data));
  return result.data;
}

export async function publishQuote(
  h,
  {
    sourceSiteId = 'source-01',
    price = '3800',
    tons = '50',
    validUntil = isoAfter(h.clock, 24 * 60 * 60 * 1000),
  } = {},
) {
  const result = await h.raw('seller', '/api/quotes', {
    method: 'POST',
    body: { sourceSiteId, exFactoryYuanPerTon: price, validUntil, availableTons: tons },
  });
  assert.equal(result.status, 201, JSON.stringify(result.data));
  return result.data;
}

export function orderBody({
  requestKey,
  quoteId,
  pickupType = 'DELIVERY',
  deliveryAddressId = 'address-01',
  purchaseTons = '20',
  requiredTime = isoAfter({ ms: () => Date.now() }, 60 * 60 * 1000),
  confirmedAmountYuan,
}) {
  const body = {
    requestKey,
    quoteId,
    pickupType,
    purchaseTons,
    requiredTime,
    confirmedAmountYuan,
  };
  if (pickupType === 'DELIVERY') body.deliveryAddressId = deliveryAddressId;
  return body;
}

export async function placeOrder(h, body, status = 201) {
  return h.request('buyer', '/api/orders', { method: 'POST', body, status });
}

export async function acceptAndStart(h, orderNo) {
  await h.request('seller', `/api/orders/${orderNo}/accept`, {
    method: 'POST',
    body: {},
    status: 200,
  });
  await h.request('seller', `/api/orders/${orderNo}/start`, {
    method: 'POST',
    body: {},
    status: 200,
  });
}

export async function createTrip(
  h,
  role,
  orderNo,
  { plateNo = '苏E12345', driverName = '张三', driverPhone = '13800138000' } = {},
) {
  const result = await h.raw(role, `/api/orders/${orderNo}/trips`, {
    method: 'POST',
    body: { plateNo, driverName, driverPhone },
  });
  assert.equal(result.status, 201, JSON.stringify(result.data));
  return result.data.trip;
}

export async function uploadImage(h, orderNo, tripId, purpose, buffer = JPEG, role = 'seller') {
  const result = await h.raw(role, `/api/orders/${orderNo}/attachments`, {
    method: 'POST',
    body: buffer,
    headers: {
      'Content-Type': 'application/octet-stream',
      'x-purpose': purpose,
      'x-trip-id': String(tripId),
    },
  });
  return result;
}

// 将配送订单推进到「履约中」，可选登记第 1 车与装货；返回订单号与车次。
export async function setupDeliveryOrder(h, options = {}) {
  const {
    paymentNo = 'PAY-001',
    amountYuan = '80000',
    price = '3800',
    quoteTons = '50',
    orderTons = '20',
    confirmedAmountYuan = '80000',
    requestKey = 'REQ-001',
    addressId = 'address-01',
    quoteId: existingQuoteId,
  } = options;
  if (!options.skipDeposit) await deposit(h, { paymentNo, amountYuan });
  const quote = existingQuoteId
    ? { id: existingQuoteId }
    : await publishQuote(h, { price, tons: quoteTons });
  const created = await placeOrder(h, {
    requestKey,
    quoteId: quote.id,
    pickupType: 'DELIVERY',
    deliveryAddressId: addressId,
    purchaseTons: orderTons,
    requiredTime: isoAfter(h.clock, 60 * 60 * 1000),
    confirmedAmountYuan,
  });
  const orderNo = created.order.orderNo;
  await acceptAndStart(h, orderNo);
  return { quote, order: created.order, orderNo };
}

export async function listOpsEntries(h, query) {
  const data = await h.request('ops', '/api/ledger' + (query ? '?' + query : ''), { status: 200 });
  return data;
}
