import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { createClassroomServer } from '../server/index.js';

const principal = 8_000_000;
const payment = { action: 'deposit', buyerId: 'buyer-01', paymentNo: 'P01', amountFen: principal };

async function classroom(t) {
  const server = createClassroomServer({ dbPath: ':memory:' });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  async function request(role, body, path = '/api/trade') {
    const response = await fetch(origin + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: 'Bearer classroom-' + role, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: response.status, data: await response.json() };
  }
  async function ok(role, body, path) {
    const { status, data } = await request(role, body, path);
    assert.equal(status, 200, JSON.stringify(data));
    return data;
  }
  async function balances(total, reserved) {
    for (const role of ['buyer', 'ops']) {
      const data = await ok(role, undefined, '/api/bootstrap');
      const account =
        role === 'buyer' ? data.account : data.accounts.find((a) => a.buyerId === 'buyer-01');
      assert.ok(account, role);
      assert.deepEqual(
        [account.totalFen, account.reservedFen, account.availableFen],
        [total, reserved, total - reserved],
      );
    }
  }
  return { request, ok, balances };
}

test('M02 并发登记同一 P01：一个成功，一个重复，双端仅到账一次', async (t) => {
  const { request, ok, balances } = await classroom(t);
  const receipts = await Promise.all([request('ops', payment), request('ops', payment)]);
  assert.deepEqual(receipts.map((r) => r.status).sort(), [200, 409]);
  assert.equal(receipts.find((r) => r.status === 409).data.error.code, 'DUPLICATE_PAYMENT');
  await balances(principal, 0);
  const { ledger } = await ok('ops');
  assert.equal(ledger.length, 1);
  assert.deepEqual(
    [ledger[0].paymentNo, ledger[0].type, ledger[0].amountFen],
    ['P01', '到账', principal],
  );
});
