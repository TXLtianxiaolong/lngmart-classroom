// 真实图片上传 + 车牌/手机号格式校验测试（UX 优化地基）。
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { createClassroomServer } from '../server/index.js';

async function withServer(options, run) {
  const server = createClassroomServer(options);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    await run(origin);
  } finally {
    await new Promise((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
  }
}

async function api(origin, method, path, { token, body } = {}) {
  const response = await fetch(origin + path, {
    method,
    headers: {
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const type = response.headers.get('content-type') ?? '';
  const payload = type.includes('json')
    ? await response.json()
    : Buffer.from(await response.arrayBuffer());
  return { status: response.status, type, payload };
}

const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

test('上传：合法 PNG 落盘并可只读读回，类型/体积/鉴权/只读守卫生效', async () => {
  await withServer({ dbPath: ':memory:' }, async (origin) => {
    const ok = await api(origin, 'POST', '/api/uploads', {
      token: 'classroom-seller',
      body: { name: '磅单.png', type: 'image/png', dataBase64: PNG },
    });
    assert.equal(ok.status, 201);
    assert.match(ok.payload.ref, /^\/uploads\/[A-Za-z0-9_-]+\.png$/);
    assert.equal(ok.payload.name, '磅单.png');
    const read = await api(origin, 'GET', ok.payload.ref);
    assert.equal(read.status, 200);
    assert.equal(read.type, 'image/png');
    assert.equal(read.payload.toString('base64'), PNG);

    assert.equal(
      (
        await api(origin, 'POST', '/api/uploads', {
          token: 'classroom-seller',
          body: { type: 'image/gif', dataBase64: PNG },
        })
      ).status,
      422,
    );
    assert.equal(
      (
        await api(origin, 'POST', '/api/uploads', {
          token: 'classroom-seller',
          body: { type: 'image/png', dataBase64: '' },
        })
      ).status,
      422,
    );
    const big = Buffer.alloc(5 * 1024 * 1024 + 1, 1).toString('base64');
    assert.equal(
      (
        await api(origin, 'POST', '/api/uploads', {
          token: 'classroom-seller',
          body: { type: 'image/png', dataBase64: big },
        })
      ).status,
      422,
    );
    assert.equal(
      (await api(origin, 'POST', '/api/uploads', { body: { type: 'image/png', dataBase64: PNG } }))
        .status,
      401,
    );
    assert.equal((await api(origin, 'GET', '/uploads/does-not-exist.png')).status, 404);
    assert.equal((await api(origin, 'GET', '/uploads/..%2fseed.json')).status, 404);
  });
  await withServer({ dbPath: ':memory:', readOnly: true }, async (origin) => {
    const blocked = await api(origin, 'POST', '/api/uploads', {
      token: 'classroom-seller',
      body: { type: 'image/png', dataBase64: PNG },
    });
    assert.equal(blocked.status, 403);
    assert.equal(blocked.payload.error.code, 'READ_ONLY');
  });
});

async function acceptedOrder(origin) {
  await api(origin, 'POST', '/api/deposits', {
    token: 'classroom-ops',
    body: { buyerId: 'buyer-01', paymentRef: 'PAY-V-1', amountFen: 8000000, receiptRef: 'R1' },
  });
  const q = await api(origin, 'POST', '/api/quotes', {
    token: 'classroom-seller',
    body: {
      requestId: 'REQ-V-1',
      sourceSiteId: 'source-01',
      exWorksFenPerTon: 380000,
      supplyKg: 100000,
      pickupModes: 'BOTH',
      expiresAt: '2099-12-31T00:00:00.000Z',
      deliverBy: '2099-12-30T12:00:00.000Z',
    },
  });
  const quoteId = q.payload.quote?.id ?? q.payload.id;
  const o = await api(origin, 'POST', '/api/orders', {
    token: 'classroom-buyer',
    body: {
      quoteId,
      deliveryAddressId: 'address-01',
      quantityKg: 20000,
      requiredArrivalAt: '2099-12-30T08:00:00.000Z',
      pickupMode: 'DELIVERY',
      requestId: 'ORD-V-1',
    },
  });
  const orderId = o.payload.order.id;
  await api(origin, 'POST', '/api/orders/' + orderId + '/accept', { token: 'classroom-seller' });
  return orderId;
}

test('报备校验：车牌归一化后验格式、手机号 11 位，非法 422、合法与含间隔点车牌放行', async () => {
  await withServer({ dbPath: ':memory:' }, async (origin) => {
    const orderId = await acceptedOrder(origin);
    const path = '/api/orders/' + orderId + '/vehicle';
    const badPlate = await api(origin, 'POST', path, {
      token: 'classroom-seller',
      body: { vehiclePlate: '苏E·1234', driverName: '张师傅', driverPhone: '13800000001' },
    });
    assert.equal(badPlate.status, 422);
    assert.equal(badPlate.payload.error.code, 'VALIDATION_FAILED');
    const badPhone = await api(origin, 'POST', path, {
      token: 'classroom-seller',
      body: { vehiclePlate: '苏E12345', driverName: '张师傅', driverPhone: '12345' },
    });
    assert.equal(badPhone.status, 422);
    const dotted = await api(origin, 'POST', path, {
      token: 'classroom-seller',
      body: { vehiclePlate: '冀A·LNG01', driverName: '张师傅', driverPhone: '13800000001' },
    });
    assert.equal(dotted.status, 201);
    assert.equal(dotted.payload.fulfillment.vehiclePlate, '冀A·LNG01');
    const modify = await api(origin, 'PUT', path, {
      token: 'classroom-seller',
      body: { vehiclePlate: '苏E12345', driverName: '李师傅', driverPhone: '13912345678' },
    });
    assert.equal(modify.status, 200);
    assert.equal(modify.payload.fulfillment.vehiclePlate, '苏E12345');
  });
});
