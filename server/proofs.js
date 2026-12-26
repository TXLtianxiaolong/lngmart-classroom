import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { findIdentity } from './bootstrap.js';

const limit = 5 * 1024 * 1024;
const noStore = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
const editing = ['履约中', '待更正'];

export function initProofs(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS weighbridge_files(
    id TEXT PRIMARY KEY,
    orderId TEXT NOT NULL REFERENCES trade_orders(id),
    kind TEXT NOT NULL CHECK(kind IN ('load','unload')),
    version INTEGER NOT NULL,
    sellerId TEXT NOT NULL REFERENCES sellers(id),
    image BLOB NOT NULL, mime TEXT NOT NULL,
    uploadedAt TEXT NOT NULL,
    bound INTEGER NOT NULL DEFAULT 0 CHECK(bound IN (0,1))
  ) STRICT;
  CREATE INDEX IF NOT EXISTS weighbridge_versions ON weighbridge_files(orderId,version,kind);
  CREATE UNIQUE INDEX IF NOT EXISTS weighbridge_bound ON weighbridge_files(orderId,version,kind) WHERE bound=1;`);
}

function fail(status, message) {
  throw Object.assign(new Error(message), { status, code: 'PROOF_ERROR' });
}

// Executed in the same transaction as the new trade_records revision.
export function bindProofs(db, order, body) {
  for (const kind of ['load', 'unload']) {
    const id = body[kind + 'FileId'];
    if (id === undefined) continue;
    if (typeof id !== 'string' || !id) fail(400, '原件编号无效。');
    const result = db
      .prepare(
        'UPDATE weighbridge_files SET bound=1 WHERE id=? AND orderId=? AND sellerId=? AND version=? AND kind=? AND bound=0',
      )
      .run(id, order.id, order.sellerId, order.version, kind);
    if (result.changes !== 1) fail(409, '磅单与订单、版本或用途不匹配，请重新上传。');
  }
  db.prepare('DELETE FROM weighbridge_files WHERE orderId=? AND version=? AND bound=0').run(
    order.id,
    order.version,
  );
}

function json(response, status, body) {
  response.writeHead(status, { ...noStore, 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(body));
}

function authorized(db, user, orderId) {
  const row = db
    .prepare('SELECT buyerId,sellerId,version,status FROM trade_orders WHERE id=?')
    .get(orderId);
  if (!row || row[user.role + 'Id'] !== user.subjectId) fail(404, '未找到本单原件。');
  return row;
}

let processing = 0;
async function runImage(data, mode) {
  if (processing >= 2) fail(429, '磅单正在处理中，请稍后重试。');
  const ocr = mode === 'ocr';
  const python =
    process.env.CLASSROOM_OCR_PYTHON ||
    fileURLToPath(
      new URL(
        '../output/proof-ocr/' +
          (process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python'),
        import.meta.url,
      ),
    );
  const script = fileURLToPath(
    new URL(ocr ? './proof-ocr.py' : './proof-image.js', import.meta.url),
  );
  processing++;
  try {
    return await new Promise((resolve, reject) => {
      const child = execFile(
        ocr ? python : process.execPath,
        [script, mode],
        { windowsHide: true, timeout: ocr ? 45000 : 10000, maxBuffer: 65536 },
        (err, out) => {
          if (err) return reject(err);
          try {
            resolve(JSON.parse(out));
          } catch (e) {
            reject(e);
          }
        },
      );
      child.stdin.on('error', reject);
      child.stdin.end(data);
    });
  } catch {
    if (ocr) fail(503, '本地识别暂不可用，请对照原件手工录入。');
    fail(400, '图片损坏或尺寸超限，请使用 1200 万像素以内的 PNG 或 JPEG。');
  } finally {
    processing--;
  }
}

async function upload(db, user, request, params) {
  const orderId = params.get('orderId');
  const kind = params.get('kind');
  const version = Number(params.get('version'));
  if (
    !['load', 'unload'].includes(kind) ||
    !/^\d+$/.test(params.get('version')) ||
    !Number.isSafeInteger(version)
  )
    fail(400, '请指定磅单用途和当前版本。');
  function check() {
    const order = authorized(db, user, orderId);
    if (!editing.includes(order.status) || order.version !== version)
      fail(409, '订单已更新，请刷新后操作。');
  }
  check();
  const mime = request.headers['content-type'];
  if (!['image/png', 'image/jpeg'].includes(mime)) fail(415, '请选择 PNG 或 JPEG 磅单。');
  const chunks = [];
  let size = 0;
  if (Number(request.headers['content-length']) > limit) fail(413, '图片不能超过 5 MiB。');
  for await (const part of request) {
    size += part.length;
    if (size > limit) fail(413, '图片不能超过 5 MiB。');
    chunks.push(part);
  }
  if (!size) fail(400, '请上传非空图片。');
  const image = Buffer.concat(chunks);
  await runImage(image, mime);
  db.exec('BEGIN IMMEDIATE');
  try {
    check();
    const id = randomUUID();
    db.prepare(
      'DELETE FROM weighbridge_files WHERE bound=0 AND orderId=? AND version=? AND kind=?',
    ).run(orderId, version + 1, kind);
    db.prepare(
      'INSERT INTO weighbridge_files(id,orderId,kind,version,sellerId,image,mime,uploadedAt) VALUES(?,?,?,?,?,?,?,?)',
    ).run(id, orderId, kind, version + 1, user.subjectId, image, mime, new Date().toISOString());
    db.exec('COMMIT');
    return { id };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export async function handleProofs(db, request, response, settings) {
  try {
    const user = findIdentity(db, request.headers.authorization);
    if (!user) fail(401, '请选择有效的课堂身份。');
    const { pathname, searchParams } = new URL(request.url, 'http://localhost');
    if (!['seller', 'buyer'].includes(user.role)) fail(403, '原件仅供买卖双方核对。');
    if (request.method === 'POST') {
      if (settings.readOnly || user.role !== 'seller') fail(403, '当前身份或实例不能提交磅单。');
      if (pathname === '/api/proofs')
        return json(response, 201, await upload(db, user, request, searchParams));
      if (pathname === '/api/proofs/ocr') {
        const file = db
          .prepare(
            'SELECT image,orderId,version FROM weighbridge_files WHERE id=? AND sellerId=? AND bound=0',
          )
          .get(searchParams.get('fileId'), user.subjectId);
        if (!file) fail(404, '未找到待识别磅单。');
        const row = authorized(db, user, file.orderId);
        if (!editing.includes(row.status) || row.version + 1 !== file.version)
          fail(409, '请刷新后重新上传。');
        return json(response, 200, await runImage(file.image, 'ocr'));
      }
    } else if (request.method === 'GET') {
      if (pathname === '/api/proofs') {
        const orderId = searchParams.get('orderId');
        authorized(db, user, orderId);
        const files = db
          .prepare(
            'SELECT id,kind,uploadedAt FROM weighbridge_files WHERE orderId=? AND version=? AND bound=1 ORDER BY kind',
          )
          .all(orderId, searchParams.get('version'));
        return json(response, 200, { files });
      }
      const id = /^\/api\/proofs\/([a-f0-9-]{36})$/.exec(pathname)?.[1];
      if (id) {
        const row = db
          .prepare('SELECT orderId,mime,image FROM weighbridge_files WHERE id=? AND bound=1')
          .get(id);
        if (!row) fail(404, '未找到本单原件。');
        authorized(db, user, row.orderId);
        response.writeHead(200, {
          ...noStore,
          'Content-Type': row.mime,
          'Content-Security-Policy': "default-src 'none'",
        });
        return response.end(row.image);
      }
    } else fail(405, '原件接口仅支持 GET 和 POST。');
    fail(404, '未找到原件接口。');
  } catch (error) {
    if (error.code !== 'PROOF_ERROR') throw error;
    json(response, error.status, { error: { code: error.code, message: error.message } });
  }
}
