import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';

import { createClassroomServer } from '../server/index.js';

async function withServer(options, run) {
  const server = createClassroomServer({ dbPath: ':memory:', ...options });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    await run(origin);
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
}

async function get(origin, role, path) {
  const response = await fetch(origin + '/api' + path, {
    headers: { Authorization: 'Bearer classroom-' + role },
  });
  return { response, body: await response.json() };
}

async function post(origin, role, path, body, requestId = randomUUID(), raw = false) {
  const response = await fetch(origin + '/api' + path, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer classroom-' + role,
      'Content-Type': 'application/json',
    },
    body: raw ? body : JSON.stringify({ ...body, requestId }),
  });
  return { response, body: await response.json() };
}

test('真实 HTTP 链路完成到账、发价、查价、下单与断线重放', async () => {
  await withServer({}, async (origin) => {
    const receipt = {
      buyerId: 'buyer-01',
      paymentNo: 'P001',
      amountFen: 8000000,
    };
    const deposit = await post(origin, 'ops', '/deposits', receipt, 'http-deposit');
    assert.equal(deposit.response.status, 200);
    assert.equal(deposit.response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(
      [deposit.body.totalFen, deposit.body.reservedFen, deposit.body.availableFen],
      [8000000, 0, 8000000],
    );
    assert.deepEqual(
      deposit.body.entries.map((entry) => entry.type),
      ['DEPOSIT'],
    );
    assert.deepEqual(
      (await post(origin, 'ops', '/deposits', receipt, 'http-deposit')).body,
      deposit.body,
    );
    const duplicate = await post(origin, 'ops', '/deposits', receipt);
    assert.equal(duplicate.response.status, 200);
    assert.equal(duplicate.body.duplicate, true);
    assert.equal((await get(origin, 'ops', '/ledger?paymentNo=P001')).body.length, 1);

    const future = Date.parse(new Date(Date.now() + 86400000).toISOString());
    const expiresAt = new Date(future).toISOString();
    const quote = await post(origin, 'seller', '/quotes', {
      sourceSiteId: 'source-01',
      factoryFenPerTon: 380000,
      expiresAt,
    });
    assert.equal(quote.response.status, 200);
    const [price] = (await get(origin, 'buyer', '/quotes?deliveryAddressId=address-01')).body;
    assert.equal(price.quoteId, quote.body.quoteId);
    assert.deepEqual(
      [price.factoryFenPerTon, price.freightFenPerTon, price.deliveredFenPerTon],
      [380000, 20000, 400000],
    );
    assert.deepEqual((await get(origin, 'buyer', '/quotes?deliveryAddressId=address-02')).body, []);

    const input = {
      quoteId: price.quoteId,
      deliveryAddressId: 'address-01',
      plannedKg: 20000,
      requiredArrivalAt: new Date(future + 3600000).toISOString(),
      deliveredFenPerTon: 400000,
    };
    const created = await post(origin, 'buyer', '/orders', input, 'http-order');
    assert.equal(created.response.status, 200);
    assert.equal(created.body.status, 'PENDING_ACCEPTANCE');
    assert.equal(created.body.estimatedFen, 8000000);
    assert.equal(created.body.reservedFen, 8000000);
    assert.deepEqual(
      (await post(origin, 'buyer', '/orders', input, 'http-order')).body,
      created.body,
    );
    assert.equal((await get(origin, 'seller', '/orders')).body.length, 1);
    const buyer = (await get(origin, 'buyer', '/bootstrap')).body.account;
    const ops = (await get(origin, 'ops', '/bootstrap')).body.accounts.find(
      (account) => account.buyerId === 'buyer-01',
    );
    for (const account of [buyer, ops])
      assert.deepEqual(
        [account.totalFen, account.reservedFen, account.availableFen],
        [8000000, 8000000, 0],
      );
  });
});

test('真实 HTTP 错误映射覆盖只读、坏 JSON 和超出请求体上限', async () => {
  await withServer({}, async (origin) => {
    for (const raw of ['{', '', '[]']) {
      const bad = await post(origin, 'ops', '/deposits', raw, 'ignored', true);
      assert.equal(bad.response.status, 422);
      assert.equal(bad.body.error.code, 'INVALID_INPUT');
    }
    const oversized = await post(
      origin,
      'ops',
      '/deposits',
      JSON.stringify({ requestId: 'too-big', padding: 'x'.repeat(4_300_000) }),
      'ignored',
      true,
    );
    assert.equal(oversized.response.status, 413);
    assert.equal(oversized.body.error.code, 'PAYLOAD_TOO_LARGE');
  });
  await withServer({ readOnly: true }, async (origin) => {
    const result = await post(origin, 'ops', '/deposits', {
      buyerId: 'buyer-01',
      paymentNo: 'P001',
      amountFen: 1,
    });
    assert.equal(result.response.status, 403);
    assert.equal(result.body.error.code, 'READ_ONLY');
  });
});
