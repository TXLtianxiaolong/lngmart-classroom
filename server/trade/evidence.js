import { ensure, newId, notFound, requiredText } from './core.js';
import { getOrder, ownedOrder } from './store.js';

const limit = 2 * 1024 * 1024;
const signatures = {
  'image/png': Buffer.from('89504e470d0a1a0a', 'hex'),
  'image/jpeg': Buffer.from('ffd8ff', 'hex'),
  'application/pdf': Buffer.from('%PDF-'),
};

function readUpload(dataUrl) {
  const match =
    typeof dataUrl === 'string' &&
    /^data:(image\/png|image\/jpeg|application\/pdf);base64,([a-zA-Z0-9+/]+={0,2})$/.exec(dataUrl);
  ensure(match, 400, 'INVALID_FILE', '请选择 PNG、JPEG 图片或 PDF 凭证。');
  const [, type, encoded] = match;
  const bytes = Buffer.from(encoded, 'base64');
  const signature = signatures[type];
  ensure(bytes.length <= limit, 400, 'FILE_TOO_LARGE', '每张凭证最大 2 MiB，请压缩后重试。');
  ensure(
    bytes.length > signature.length &&
      bytes.subarray(0, signature.length).equals(signature) &&
      bytes.toString('base64') === encoded,
    400,
    'INVALID_FILE',
    '凭证内容与文件类型不符，请重新选择。',
  );
  return { type, bytes };
}

function upload(ctx) {
  const { db, params, body, identity, now } = ctx;
  const order = ownedOrder(ctx, params[0]);
  const { kind } = body;
  ensure(
    ['load', 'unload', 'issue', 'termination', 'adjustment'].includes(kind),
    400,
    'INVALID_INPUT',
    '请选择凭证用途。',
  );
  if (!['issue', 'adjustment'].includes(kind)) {
    ensure(identity.role === 'seller', 403, 'FORBIDDEN', '请由本单卖家上传此类凭证。');
  }
  const active = [
    'FULFILLING',
    'BUYER_CONFIRM',
    'CORRECTING',
    'SELLER_CONFIRM',
    'ISSUE',
    'TERMINATION_CONFIRM',
  ];
  const allowed = kind === 'adjustment' ? ['COMPLETED', 'TERMINATED'] : active;
  ensure(allowed.includes(order.status), 409, 'INVALID_STATE', '当前阶段不能上传此类凭证。');
  const name = requiredText(body.name, '文件名', 180);
  const { type, bytes } = readUpload(body.dataUrl);
  const id = newId('EV');
  db.prepare(
    'INSERT INTO evidence(id,order_id,kind,file_name,media_type,content,uploaded_by,uploaded_at) VALUES (?,?,?,?,?,?,?,?)',
  ).run(id, order.id, kind, name, type, bytes, identity.id, now);
  return { id, kind, name };
}

export function bindEvidence(ctx, order, kind) {
  const id = requiredText(ctx.body.evidenceId, '本单凭证', 80);
  const change = ctx.db
    .prepare(
      'UPDATE evidence SET submitted_at=? WHERE id=? AND order_id=? AND kind=? AND uploaded_by=? AND submitted_at IS NULL',
    )
    .run(ctx.now, id, order.id, kind, ctx.identity.id);
  ensure(
    change.changes === 1,
    400,
    'INVALID_EVIDENCE',
    '凭证无效或已提交，请重新上传本单对应的凭证。',
  );
  return id;
}

function read(ctx) {
  const {
    db,
    params: [orderId, id],
    identity,
  } = ctx;
  const ops = identity.role === 'ops';
  if (ops) {
    if (identity.subjectId !== 'ops-01' || !getOrder(db, orderId).sharedEvidenceIds?.includes(id))
      notFound();
  } else {
    ownedOrder(ctx, orderId);
  }
  const row = db
    .prepare(
      'SELECT kind,file_name,media_type,content FROM evidence WHERE id=? AND order_id=? AND (submitted_at IS NOT NULL OR uploaded_by=?)',
    )
    .get(id, orderId, identity.id);
  if (!row || (ops && row.kind !== 'issue')) notFound();
  return {
    id,
    kind: row.kind,
    name: row.file_name,
    dataUrl: 'data:' + row.media_type + ';base64,' + Buffer.from(row.content).toString('base64'),
  };
}

function adjustmentDetail(ctx) {
  const [id, adjustmentId] = ctx.params;
  const info = ownedOrder(ctx, id).adjustments?.find((item) => item.id === adjustmentId);
  if (!info) notFound();
  return info;
}

export const routes = [
  {
    method: 'POST',
    pattern: /^\/orders\/([\w-]+)\/evidence$/,
    roles: ['seller', 'buyer'],
    handle: upload,
  },
  {
    method: 'GET',
    pattern: /^\/orders\/([\w-]+)\/evidence\/([\w-]+)$/,
    roles: ['seller', 'buyer', 'ops'],
    handle: read,
  },
  {
    method: 'GET',
    pattern: /^\/orders\/([\w-]+)\/adjustments\/([\w-]+)$/,
    roles: ['seller', 'buyer'],
    handle: adjustmentDetail,
  },
];
