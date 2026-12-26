import { mkdirSync } from 'node:fs';
import { readFile, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

import {
  HttpError,
  invalid,
  notFound,
  payloadTooLarge,
  stateConflict,
  unsupportedMediaType,
} from '../errors.js';
import { parseId } from '../validation.js';
import { requireRole, withTransaction } from './db.js';
import { requireOrderAccess } from './orders.js';

export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
const PURPOSES = ['SEAL', 'UNSEAL_EXCEPTION', 'LOAD_TICKET', 'UNLOAD_TICKET'];
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function detectImageType(buffer) {
  if (!Buffer.isBuffer(buffer)) return null;
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mime: 'image/jpeg', ext: 'jpg' };
  }
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return { mime: 'image/png', ext: 'png' };
  }
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('latin1') === 'RIFF' &&
    buffer.subarray(8, 12).toString('latin1') === 'WEBP'
  ) {
    return { mime: 'image/webp', ext: 'webp' };
  }
  return null;
}

export async function uploadAttachment(ctx, buffer) {
  const { db, identity, params, request, settings, nowIso } = ctx;
  requireRole(identity, 'seller', '仅本单卖家可以上传交易图片。');
  const headerValue = (value) => (Array.isArray(value) ? value[0] : value);
  const purpose = String(headerValue(request.headers['x-purpose']) ?? '')
    .trim()
    .toUpperCase();
  if (!PURPOSES.includes(purpose)) {
    throw invalid('请通过 x-purpose 请求头指定有效的图片用途。');
  }
  let tripId;
  try {
    tripId = parseId(headerValue(request.headers['x-trip-id']), '车次');
  } catch {
    throw invalid('请通过 x-trip-id 请求头指定本单车次。');
  }
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw invalid('请上传图片文件。');
  }
  if (buffer.length > MAX_ATTACHMENT_BYTES) {
    throw payloadTooLarge('单张图片不能超过 5 MB。');
  }
  const type = detectImageType(buffer);
  if (!type) throw unsupportedMediaType('仅支持 JPEG、PNG、WebP 图片，请重新选择文件。');

  const order = requireOrderAccess(db, params.orderNo, identity, ['seller']);
  if (order.status !== 'IN_DELIVERY') {
    const message =
      order.status === 'CLOSED'
        ? '订单已关闭，不能上传交易图片。'
        : order.status === 'COMPLETED'
          ? '订单已完成，不能上传交易图片。'
          : '订单不在履约中，不能上传交易图片。';
    throw stateConflict(message, { status: order.status });
  }
  const trip = db
    .prepare('SELECT * FROM trips WHERE id = ? AND order_id = ?')
    .get(tripId, order.id);
  if (!trip) throw notFound('车次不存在。');
  const isDelivery = order.pickup_type === 'DELIVERY';
  if (purpose === 'SEAL' && !trip.loaded_at) {
    throw stateConflict('请先完成装货登记，再上传铅封照片。');
  }
  if (purpose === 'UNSEAL_EXCEPTION') {
    if (!isDelivery) throw stateConflict('自提车次不登记验封与异常照片。');
    if (!trip.arrived_at) throw stateConflict('车次尚未登记到达，不能上传验封异常照片。');
  }
  if (purpose === 'UNLOAD_TICKET') {
    if (!isDelivery) throw stateConflict('自提车次不登记卸货凭证。');
    if (!trip.seal_check_result) throw stateConflict('请先完成验封，再上传卸货凭证照片。');
  }
  if (purpose === 'LOAD_TICKET' && trip.seal_at) {
    throw stateConflict('车次已加铅封，不能修改装货凭证照片。');
  }

  const uploadDir = resolve(settings.uploadDir);
  mkdirSync(uploadDir, { recursive: true });
  const storageKey = `${randomUUID()}.${type.ext}`;
  const filePath = join(uploadDir, storageKey);
  await writeFile(filePath, buffer);
  try {
    const result = withTransaction(db, () => {
      const freshOrder = db.prepare('SELECT status FROM orders WHERE id = ?').get(order.id);
      if (!freshOrder || freshOrder.status !== 'IN_DELIVERY') {
        throw stateConflict('订单状态已变化，不能上传交易图片。');
      }
      const info = db
        .prepare(
          `
        INSERT INTO attachments (
          order_id, trip_id, purpose, mime, size_bytes, storage_key, uploaded_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `,
        )
        .run(order.id, trip.id, purpose, type.mime, buffer.length, storageKey, identity.id, nowIso);
      const id = Number(info.lastInsertRowid);
      return {
        id,
        purpose,
        mime: type.mime,
        sizeBytes: buffer.length,
        url: '/api/attachments/' + id,
      };
    });
    return { status: 201, body: result };
  } catch (error) {
    await unlink(filePath).catch(() => {});
    throw error;
  }
}

export async function downloadAttachment(ctx) {
  const { db, identity, params, settings } = ctx;
  if (!['buyer', 'seller'].includes(identity.role)) throw notFound('附件不存在。');
  let attachmentId;
  try {
    attachmentId = parseId(params.id, '附件');
  } catch {
    throw notFound('附件不存在。');
  }
  const row = db.prepare('SELECT * FROM attachments WHERE id = ?').get(attachmentId);
  if (!row) throw notFound('附件不存在。');
  const order = db
    .prepare('SELECT id, buyer_id, seller_id FROM orders WHERE id = ?')
    .get(row.order_id);
  if (!order) throw notFound('附件不存在。');
  const allowed =
    identity.role === 'buyer'
      ? order.buyer_id === identity.subjectId
      : order.seller_id === identity.subjectId;
  if (!allowed) throw notFound('附件不存在。');
  const filePath = join(resolve(settings.uploadDir), row.storage_key);
  let buffer;
  try {
    buffer = await readFile(filePath);
  } catch (error) {
    if (error.code === 'ENOENT') throw notFound('附件文件不存在。');
    throw error;
  }
  return {
    status: 200,
    binary: buffer,
    type: row.mime,
    headers: { 'X-Content-Type-Options': 'nosniff' },
  };
}

export { HttpError };
