import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createClassroomServer } from '../server/index.js';
import { openClassroomDatabase } from '../server/database.js';

async function start(t, dbPath, readOnly = false) {
  const server = createClassroomServer({ dbPath, readOnly });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return async (role, status, body, address) => {
    const response = await fetch(
      'http://127.0.0.1:' +
        server.address().port +
        '/api/quotes' +
        (address ? '?deliveryAddressId=' + address : ''),
      {
        method: body ? 'POST' : 'GET',
        headers: { Authorization: 'Bearer classroom-' + role, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
    );
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    return data;
  };
}
const quote = {
  sourceSiteId: 'source-01',
  factoryFenPerTon: 380001,
  expiresAt: Date.now() + 3600000,
};

test('新库发布、重启读回、换站及实时失效', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'classroom-quote-'));
  const path = join(dir, 'test.sqlite');
  const api = await start(t, path);
  const { id } = await api('seller', 201, quote);
  const read = await start(t, path, true);
  const query = async (address = 'address-01') =>
    (await read('buyer', 200, undefined, address)).quotes;
  assert.equal((await read('seller', 200)).quotes[0].id, id);
  await read('seller', 403, quote);
  const [item] = await query();
  assert.equal(item.id, id);
  assert.equal(item.freightFenPerTon, 20000);
  assert.equal(item.deliveredFenPerTon, 400001);
  assert.deepEqual(await query('address-02'), []);
  const db = openClassroomDatabase(path);
  t.after(() => db.close());
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [table, assignment] of [
    ['source_sites', "status='DISABLED'"],
    ['routes', "status='DISABLED'"],
    ['contracts', "status='SUSPENDED'"],
    ['quotes', 'expires_at=1'],
  ]) {
    db.exec('UPDATE ' + table + ' SET ' + assignment);
    assert.deepEqual(await query(), []);
    if (table !== 'quotes')
      db.exec(
        'UPDATE ' + table + " SET status='" + (table === 'contracts' ? 'ACTIVE' : 'ENABLED') + "'",
      );
  }
  assert.equal((await read('seller', 200)).quotes.length, 1);
});

test('拒绝越权、非法报价、无效站点，失败不写入', async (t) => {
  const api = await start(t, ':memory:');
  await api('buyer', 403, quote);
  await api('ops', 403);
  await api('unknown', 401);
  await api('buyer', 400, undefined, 'other');
  await api('seller', 409, { ...quote, sourceSiteId: 'other' });
  for (const patch of [
    { expiresAt: Date.now() - 1 },
    { factoryFenPerTon: 0 },
    { factoryFenPerTon: 1.1 },
    { sellerId: 'other' },
  ])
    await api('seller', 400, { ...quote, ...patch });
  assert.deepEqual((await api('seller', 200)).quotes, []);
});
