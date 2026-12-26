import assert from 'node:assert/strict';
import { randomInt } from 'node:crypto';
import { once } from 'node:events';
import { createClassroomServer } from '../server/index.js';

export async function fixture(t, options = {}) {
  let clock = Date.now();
  const now = () => clock;
  const server = createClassroomServer({ dbPath: ':memory:', now, ...options });
  // Windows 的动态端口可能落在 fetch 禁用的低端口段，测试实例使用独立的高端口。
  for (let attempt = 0; ; attempt++) {
    try {
      server.listen(randomInt(49152, 65536), '127.0.0.1');
      await once(server, 'listening');
      break;
    } catch (error) {
      if (!['EADDRINUSE', 'EACCES'].includes(error.code) || attempt >= 15) {
        server.close();
        throw error;
      }
    }
  }
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const api = async (role, path, body, method = body ? 'POST' : 'GET') => {
    const headers = { 'Content-Type': 'application/json' };
    if (role)
      headers.Authorization =
        'Bearer ' + (['buyer', 'seller', 'ops'].includes(role) ? 'classroom-' + role : role);
    const response = await fetch(origin + '/api' + path, {
      method,
      headers,
      body: body ? JSON.stringify({ requestId: crypto.randomUUID(), ...body }) : undefined,
    });
    return { status: response.status, data: await response.json() };
  };
  async function post(role, path, body) {
    const { status, data } = await api(role, path, body);
    assert.ok(status >= 200 && status < 300, path + ' ' + status + ' ' + JSON.stringify(data));
    return data;
  }
  const deposit = (yuan = 120000, paymentNo = crypto.randomUUID()) =>
    post('ops', '/deposits', { buyerId: 'buyer-01', amountFen: Math.round(yuan * 100), paymentNo });
  async function quote(overrides = {}) {
    return post('seller', '/quotes', {
      sourceSiteId: 'source-01',
      exFactoryFenPerTon: 480000,
      expiresAt: new Date(now() + 86400000).toISOString(),
      ...overrides,
    });
  }
  async function order(orderedKg = 20000, overrides = {}) {
    const quoteId = overrides.quoteId ?? (await quote()).id;
    return post('buyer', '/orders', {
      quoteId,
      deliveryAddressId: 'address-01',
      priceFenPerTon: 500000,
      orderedKg,
      arrivalDueAt: new Date(now() + 86400000).toISOString(),
      contactName: '测试收货人',
      contactPhone: '13800000000',
      ...overrides,
    });
  }
  const act = (role, order, action, body = {}) =>
    post(role, '/orders/' + order.id + '/' + action, { expectedVersion: order.version, ...body });
  return {
    db: server.db,
    server,
    origin,
    api,
    post,
    deposit,
    quote,
    order,
    act,
    now,
    advance(ms) {
      clock += ms;
    },
  };
}
