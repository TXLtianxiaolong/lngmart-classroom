import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixture } from './trade-helpers.js';
import { begin, imageUrl, loadBody, refused } from './fulfillment-helpers.js';

test('凭证先暂存，按单、提交人和用途绑定，运营核账和其他卖家不可读', async (t) => {
  const f = await fixture(t);
  await f.deposit(220000);
  const one = await begin(f, await f.order());
  const two = await begin(f, await f.order());
  const upload = '/orders/' + one.id + '/evidence';
  const body = {
    kind: 'load',
    name: '虚构磅单.png',
    dataUrl: imageUrl,
    requestId: 'retry-evidence',
  };
  const { id } = await f.post('seller', upload, body);
  assert.equal((await f.post('seller', upload, body)).id, id);
  const path = upload + '/' + id;
  assert.equal((await f.api('seller', path)).data.dataUrl, imageUrl);
  assert.equal((await f.api('buyer', path)).status, 404);
  assert.equal((await f.api('buyer', upload, body)).status, 403);
  const unchanged = (await f.api('seller', '/orders/' + one.id)).data;
  assert.equal(unchanged.version, one.version);
  assert.equal(unchanged.progress, 'LOADING');
  const details = { ...(await loadBody(f, two)), evidenceId: id };
  await refused(f, 'seller', two, 'load', details);
  await f.act('seller', one, 'load', details);
  assert.equal((await f.api('buyer', path)).data.dataUrl, imageUrl);
  assert.equal((await f.api('ops', path)).status, 404);
  assert.equal((await f.api('seller', '/orders/' + two.id + '/evidence/' + id)).status, 404);
  f.db.exec(`INSERT INTO sellers(id,name) VALUES ('seller-other','其他卖家');
 INSERT INTO identities VALUES ('seller-user','seller','seller-other','其他卖家','seller-other-token')`);
  assert.equal((await f.api('seller-other-token', path)).status, 404);
  assert.equal((await f.api('seller-other-token', upload, body)).status, 404);
});

test('不允许伪装文件、非法用途、超限内容或错用卸货材料', async (t) => {
  const f = await fixture(t);
  await f.deposit();
  const o = await begin(f, await f.order());
  const path = '/orders/' + o.id + '/evidence';
  for (const dataUrl of [
    'data:text/html;base64,PHN2Zz4=',
    'data:image/jpeg;base64,RkFLRQ==',
    'data:application/pdf;base64,!!',
    imageUrl + 'A',
    'data:image/png;base64,' + Buffer.alloc(2 * 1024 * 1024 + 1).toString('base64'),
  ]) {
    const { status } = await f.api('seller', path, { kind: 'load', name: '伪造凭证', dataUrl });
    assert.ok(status === 400 || status === 413);
  }
  assert.equal(
    (await f.api('seller', path, { kind: 'other', name: '其他', dataUrl: imageUrl })).status,
    400,
  );
  assert.equal(f.db.prepare('SELECT count(*) AS count FROM evidence').get().count, 0);
  const unload = await f.post('seller', path, {
    kind: 'unload',
    name: '卸货.png',
    dataUrl: imageUrl,
  });
  await refused(f, 'seller', o, 'load', { ...(await loadBody(f, o)), evidenceId: unload.id });
});
