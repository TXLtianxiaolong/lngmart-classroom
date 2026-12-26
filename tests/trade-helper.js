import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
import { createClassroomServer } from '../server/index.js';
import { openClassroomDatabase } from '../server/database.js';

export async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'trade-')),
    dbPath = join(dir, 'test.sqlite');
  const db = openClassroomDatabase(dbPath);
  const servers = [];
  t.after(async () => {
    for (const s of servers) if (s.listening) await new Promise((resolve) => s.close(resolve));
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  async function start(readOnly = false) {
    const server = createClassroomServer({ dbPath, readOnly });
    servers.push(server);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return async (role, path, data, status = 200) => {
      const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/' + path, {
        method: data === undefined ? 'GET' : 'POST',
        headers: { authorization: 'Bearer classroom-' + role, 'content-type': 'application/json' },
        body: JSON.stringify(data),
      });
      const body = response.headers.get('content-type').startsWith('image/')
        ? Buffer.from(await response.arrayBuffer())
        : await response.json();
      assert.ok(
        [status].flat().includes(response.status),
        role + ' ' + path + ' ' + response.status + ' ' + JSON.stringify(body).slice(0, 250),
      );
      return body;
    };
  }
  const api = await start();
  const pay = (amountFen = 8000000, paymentNo = 'PAY001') =>
    api('ops', 'deposits', { buyerId: 'buyer-01', amountFen, paymentNo });
  const quote = async (factoryFenPerTon = 380000) => {
    const { id } = await api(
      'seller',
      'quotes',
      { sourceSiteId: 'source-01', factoryFenPerTon, expiresAt: Date.now() + 3600000 },
      201,
    );
    return {
      requestId: 'req1',
      quoteId: id,
      quantityKg: 20000,
      arrivalAt: Date.now() + 7200000,
      deliveryAddressId: 'address-01',
      factoryFenPerTon,
      freightFenPerTon: 20000,
      deliveredFenPerTon: factoryFenPerTon + 20000,
    };
  };
  const buy = async (data) => (await api('buyer', 'orders', data ?? (await quote()))).order;
  const count = (table) => db.prepare('SELECT count(*) AS n FROM ' + table).get().n;
  return {
    api,
    db,
    start,
    pay,
    quote,
    buy,
    count,
    stop: () => new Promise((resolve) => servers.at(-1).close(resolve)),
  };
}

export const png =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
export const evidence = {
  version: 0,
  loadedKg: 20000,
  unloadedKg: 19900,
  loadedNo: 'L',
  unloadedNo: 'U',
  loadedImage: png,
  unloadedImage: png,
};
export function stamp({ version, pauseRound, status }) {
  return { version, pauseRound, status };
}
export async function shipping(t, amountFen = 8000000) {
  const f = await fixture(t);
  await f.pay(amountFen);
  const order = await f.buy(),
    path = 'orders/' + order.id;
  const act = async (role, action, body = {}, status = 200) => {
    const result = await f.api(role, path + '/' + action, body, status);
    return result.order ?? result.error;
  };
  await act('seller', 'accept');
  await act('seller', 'start');
  const submit = (change = {}, status) =>
    act('seller', 'fulfill', { ...evidence, ...change }, status);
  const read = async (role = 'buyer') => (await f.api(role, path)).order;
  return { ...f, order, path, act, submit, read };
}
