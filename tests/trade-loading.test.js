import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixture } from './trade-helpers.js';
import { balance, begin, evidence, loadBody, refused } from './fulfillment-helpers.js';

test('04-A、04-B、共用-D 装卸前置、净重精度和凭证一致，少装允许发车', async (t) => {
  const f = await fixture(t);
  await f.deposit();
  const pending = await f.order();
  await refused(f, 'seller', pending, 'start');
  await refused(f, 'seller', pending, 'fulfill');
  const loading = await begin(f, pending);
  assert.equal(loading.progress, 'LOADING');
  await refused(f, 'seller', loading, 'dispatch');
  const form = await loadBody(f, loading, 19800);
  for (const overrides of [
    { loadedKg: 20000 },
    { loadedKg: 0, settlementKg: 0 },
    { loadedKg: -1000, settlementKg: -1000 },
    { loadedKg: 20000.1, settlementKg: 20000.1 },
    { evidenceId: '' },
    { vehicleNo: '' },
    { tripNo: '' },
  ]) {
    await refused(f, 'seller', loading, 'load', { ...form, ...overrides });
  }
  const ready = await f.act('seller', loading, 'load', form);
  assert.equal(ready.progress, 'READY');
  assert.equal(ready.orderedKg, 20000);
  assert.equal(ready.load.payableFen, 9900000);
  await refused(f, 'seller', ready, 'fulfill');
  await refused(f, 'seller', ready, 'load', { ...(await loadBody(f, ready, -1000)) });
  const sent = await f.act('seller', ready, 'dispatch');
  const evidenceId = await evidence(f, sent, 'unload');
  await refused(f, 'seller', sent, 'fulfill', { unloadedKg: 19800 });
  for (const unloadedKg of [-1, 0, 19000.123])
    await refused(f, 'seller', sent, 'fulfill', { unloadedKg, evidenceId });
  const delivered = await f.act('seller', sent, 'fulfill', { unloadedKg: 19790, evidenceId });
  assert.equal(delivered.status, 'BUYER_CONFIRM');
  assert.equal(delivered.delivery.loadVersion, ready.load.version);
  assert.equal(delivered.delivery.unloadedKg, 19790);
  assert.equal(delivered.load.loadedKg, 19800);
  assert.equal((await balance(f)).reservedFen, 10000000);
});
