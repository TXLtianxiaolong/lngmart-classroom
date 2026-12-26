import { crc32 } from 'node:zlib';
import { CatalogError, fields } from './catalog.js';
import { required } from './funds.js';
import { amount } from './pricing.js';

// Check container boundaries without decompressing untrusted image data.
function validPng(bytes) {
  if (
    bytes.length < 45 ||
    bytes.subarray(0, 16).toString('hex') !== '89504e470d0a1a0a0000000d49484452' ||
    !bytes.readUInt32BE(16) ||
    !bytes.readUInt32BE(20)
  )
    return false;
  let data = false;
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(offset);
    const end = offset + 8 + length;
    if (
      end + 4 > bytes.length ||
      crc32(bytes.subarray(offset + 4, end)) !== bytes.readUInt32BE(end)
    )
      return false;
    const kind = bytes.toString('latin1', offset + 4, offset + 8);
    if (kind === 'IDAT' && length) data = true;
    if (kind === 'IEND') return data && length === 0 && end + 4 === bytes.length;
    offset = end + 4;
  }
  return false;
}
function validJpeg(bytes) {
  if (
    bytes.length < 20 ||
    bytes.readUInt16BE(0) !== 0xffd8 ||
    bytes.readUInt16BE(bytes.length - 2) !== 0xffd9
  )
    return false;
  let frame = false;
  for (let offset = 2; offset + 4 <= bytes.length;) {
    if (bytes[offset++] !== 255) return false;
    while (bytes[offset] === 255) offset++;
    if (offset + 3 > bytes.length) return false;
    const marker = bytes[offset++];
    const size = bytes.readUInt16BE(offset);
    if (size < 2 || offset + size > bytes.length - 2) return false;
    if ([192, 193, 194, 195, 197, 198, 199, 201, 202, 203, 205, 206, 207].includes(marker)) {
      frame =
        size >= 11 && bytes.readUInt16BE(offset + 3) > 0 && bytes.readUInt16BE(offset + 5) > 0;
    }
    if (marker === 218) return frame && size >= 8 && offset + size < bytes.length - 2;
    offset += size;
  }
  return false;
}
function image(value, label) {
  const match = typeof value === 'string' && /^data:image\/(jpeg|png);base64,/.exec(value);
  if (!match)
    throw new CatalogError(400, 'INVALID_IMAGE', '请上传' + label + '磅单 JPG 或 PNG 图片。');
  const encoded = value.slice(match[0].length);
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.length > 5 * 1024 * 1024)
    throw new CatalogError(413, 'TOO_LARGE', label + '磅单图片不能超过 5 MB。');
  const valid = match[1] === 'png' ? validPng(bytes) : validJpeg(bytes);
  if (!valid || bytes.toString('base64') !== encoded)
    throw new CatalogError(400, 'INVALID_IMAGE', label + '磅单图片内容无效。');
  return bytes;
}
export function readImage(db, order, kind, version) {
  const n = version === null ? order.evidence?.version : Number(version);
  if (!Number.isSafeInteger(n) || n < 1)
    throw new CatalogError(400, 'INVALID_VERSION', '请选择有效的磅单版本。');
  const column = kind === 'loaded' ? 'loaded_image' : 'unloaded_image';
  const row = db
    .prepare('SELECT ' + column + ' AS image FROM evidence WHERE order_id=? AND version=?')
    .get(order.id, n);
  if (!row) throw new CatalogError(404, 'NOT_FOUND', '找不到该版本磅单。');
  return { image: row.image, mime: row.image[0] === 255 ? 'image/jpeg' : 'image/png' };
}
export function history(db, id) {
  return db
    .prepare(
      `SELECT version,loaded_no AS loadedNo,unloaded_no AS unloadedNo,
 loaded_kg AS loadedKg,unloaded_kg AS unloadedKg,seal_no AS sealNo,note,
 settlement_kg AS settlementKg,settlement_fen AS settlementFen,
 created_at AS createdAt,created_by AS createdBy,returned_at AS returnedAt,returned_by AS returnedBy,return_reason AS returnReason
 FROM evidence WHERE order_id=? ORDER BY version`,
    )
    .all(id)
    .map((row) => {
      const differenceKg = Math.abs(row.loadedKg - row.unloadedKg);
      return { ...row, differenceKg, differencePercent: (differenceKg * 100) / row.loadedKg };
    });
}
export function optional(value, label) {
  return value == null || value === '' ? null : required(value, label, 500);
}
export function fulfill(db, identity, order, data) {
  fields(data, [
    'version',
    'loadedNo',
    'unloadedNo',
    'loadedKg',
    'unloadedKg',
    'loadedImage',
    'unloadedImage',
    'sealNo',
    'note',
  ]);
  if (order.version !== data.version)
    throw new CatalogError(409, 'STALE', '交货资料版本已变化，请刷新。');
  const loadedNo = required(data.loadedNo, '装货磅单编号'),
    unloadedNo = required(data.unloadedNo, '卸货磅单编号');
  const { loadedKg, unloadedKg } = data;
  for (const [value, label] of [
    [loadedKg, '装货'],
    [unloadedKg, '卸货'],
  ])
    if (!Number.isSafeInteger(value) || value <= 0)
      throw new CatalogError(400, 'INVALID_INPUT', label + '重量须为正整数千克。');
  const kg = order.settlementBasis === 'LOADED_WEIGHT' ? loadedKg : unloadedKg;
  db.prepare(
    `INSERT INTO evidence(order_id,version,loaded_no,unloaded_no,loaded_kg,unloaded_kg,loaded_image,unloaded_image,seal_no,note,settlement_kg,settlement_fen,created_at,created_by)
 VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    order.id,
    order.version + 1,
    loadedNo,
    unloadedNo,
    loadedKg,
    unloadedKg,
    image(data.loadedImage, '装货'),
    image(data.unloadedImage, '卸货'),
    optional(data.sealNo, '铅封号'),
    optional(data.note, '备注'),
    kg,
    amount(order.deliveredFenPerTon, kg),
    Date.now(),
    identity.id,
  );
}
