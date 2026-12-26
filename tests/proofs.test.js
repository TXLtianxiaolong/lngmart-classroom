import assert from 'node:assert/strict';
import { test } from 'node:test';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import jpeg from 'jpeg-js';
import { PNG } from 'pngjs';
import { createClassroomServer } from '../server/index.js';

const image = { width: 64, height: 64, data: Buffer.alloc(64 * 64 * 4, 255) };
const png = PNG.sync.write(image);
const jpg = jpeg.encode(image).data;
const proof = {
  action: 'submit',
  version: 0,
  trip: 'A-01',
  loadedKg: 20000,
  unloadedKg: 19900,
  loadProof: 'A01',
  unloadProof: 'B02',
};

async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'lng-proof-'));
  const dbPath = join(dir, 'sample.sqlite');
  const server = createClassroomServer({ dbPath });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const db = new DatabaseSync(dbPath);
  t.after(async () => {
    db.close();
    await new Promise((resolve) => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  const api = async (role, path, status = 200, body, type = 'application/json') => {
    const res = await fetch(base + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: 'Bearer classroom-' + role, 'Content-Type': type },
      body,
    });
    const value = res.headers.get('content-type').startsWith('image/')
      ? Buffer.from(await res.arrayBuffer())
      : await res.json();
    assert.equal(res.status, status, JSON.stringify(value).slice(0, 200));
    return value;
  };
  const trade = (role, body, status) => api(role, '/api/trade', status, JSON.stringify(body));
  const future = new Date(Date.now() + 86400000).toISOString();
  const { id: quoteId } = await trade('seller', {
    action: 'quote',
    sourceId: 'source-01',
    priceFenPerTon: 380000,
    expiresAt: future,
  });
  await trade('ops', {
    action: 'deposit',
    buyerId: 'buyer-01',
    paymentNo: 'A',
    amountFen: 16000000,
  });
  async function place() {
    const { id: orderId } = await trade('buyer', {
      action: 'order',
      quoteId,
      addressId: 'address-01',
      requestId: crypto.randomUUID(),
      weightKg: 20000,
      deliveredFenPerTon: 400000,
      arrivalAt: future,
    });
    for (const action of ['accept', 'dispatch'])
      await trade('seller', { action, orderId, version: 0 });
    return orderId;
  }
  const orderId = await place();
  const url = '/api/proofs?orderId=' + orderId + '&kind=load&version=0';
  const upload = (status = 201, data = png) => api('seller', url, status, data, 'image/png');
  return { db, api, trade, place, orderId, url, upload };
}

test('磅单上传校验文件内容、长度、身份、订单状态与暂存替换回滚', async (t) => {
  const { db, api, url, upload } = await fixture(t);
  await api('buyer', url, 403, png, 'image/png');
  await api('seller', url, 415, png, 'text/plain');
  await api('seller', url.replace('version=0', 'version=1'), 409, png, 'image/png');
  await upload(400, jpg);
  await upload(400, png.subarray(0, 32));
  const oversized = Buffer.from(png);
  oversized.writeUInt32BE(200000, 16);
  await upload(400, oversized);
  await upload(413, Buffer.alloc(5 * 1024 * 1024 + 1));
  const { id } = await upload();
  db.exec(
    "CREATE TRIGGER failProof BEFORE INSERT ON weighbridge_files BEGIN SELECT RAISE(ABORT,'simulated upload failure'); END",
  );
  await upload(500);
  assert.equal(db.prepare('SELECT id FROM weighbridge_files').get().id, id);
  db.exec('DROP TRIGGER failProof');
  assert.notEqual((await upload()).id, id);
  assert.equal(db.prepare('SELECT count(*) AS n FROM weighbridge_files').get().n, 1);
});

test('装卸分离、跨单隔离、历史版本原件与权限受控预览', async (t) => {
  const { api, url, db, orderId, trade, upload, place } = await fixture(t);
  const { id: loadFileId } = await upload();
  const { id: unloadFileId } = await api(
    'seller',
    url.replace('kind=load', 'kind=unload'),
    201,
    jpg,
    'image/jpeg',
  );
  const path = '/api/proofs/' + loadFileId;
  const detect = '/api/proofs/ocr?fileId=' + loadFileId;
  await api('buyer', detect, 403, '');
  const python = process.env.CLASSROOM_OCR_PYTHON;
  try {
    process.env.CLASSROOM_OCR_PYTHON = join(tmpdir(), crypto.randomUUID(), 'no-python');
    await api('seller', detect, 503, '');
  } finally {
    if (python === undefined) delete process.env.CLASSROOM_OCR_PYTHON;
    else process.env.CLASSROOM_OCR_PYTHON = python;
  }
  await api('buyer', path, 404);
  await trade('seller', { ...proof, orderId: await place(), loadFileId }, 409);
  await trade('seller', { ...proof, orderId, loadFileId, unloadFileId: loadFileId }, 409);
  await api('buyer', path, 404);
  await trade('seller', { ...proof, orderId, loadFileId, unloadFileId });
  await api('seller', detect, 404, '');
  await upload(409);
  db.exec(
    "INSERT INTO sellers VALUES('s2','其他卖家');INSERT INTO identities VALUES('u2','seller','s2','其他','classroom-other')",
  );
  await api('other', path, 404);
  await api('ops', path, 403);
  assert.deepEqual(await api('buyer', path), png);
  assert.deepEqual(await api('seller', '/api/proofs/' + unloadFileId), jpg);
  await trade('buyer', { orderId, action: 'return', version: 1, reason: '更正磅单' });
  await trade('seller', { ...proof, orderId, version: 1, loadFileId }, 409);
  const { id } = await api('seller', url.replace('version=0', 'version=1'), 201, png, 'image/png');
  await trade('seller', { ...proof, orderId, version: 1, loadFileId: id });
  const list = '/api/proofs?orderId=' + orderId + '&version=';
  assert.deepEqual(
    (await api('buyer', list + '1')).files.map((f) => f.id),
    [loadFileId, unloadFileId],
  );
  assert.deepEqual(
    (await api('seller', list + '2')).files.map((f) => f.id),
    [id],
  );
});
