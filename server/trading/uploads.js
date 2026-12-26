// 真实图片上传（add-ops-console-trading / 履约凭证 UX）：
// POST /api/uploads 接收 { name, type, dataBase64 }，校验类型/体积后落盘 data/uploads/，
// 返回 ref（/uploads/<id>.<ext>）供凭证字段引用；GET /uploads/<file> 由服务入口静态放行。
// 金额无关；仅课堂身份可上传（router 统一 401/READ_ONLY）。
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { fields } from '../catalog.js';
import { TradingError } from './helpers.js';

const uploadDir = fileURLToPath(new URL('../../data/uploads/', import.meta.url));
const allowedTypes = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const MAX_BYTES = 5 * 1024 * 1024;
const BODY_LIMIT = 8 * 1024 * 1024;

async function readImageBody(request) {
  if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json')
    throw new TradingError(415, 'UNSUPPORTED_MEDIA_TYPE', '请提交 JSON 格式的图片数据。');
  let size = 0;
  const chunks = [];
  for await (const part of request) {
    size += part.length;
    if (size > BODY_LIMIT) throw new TradingError(413, 'TOO_LARGE', '图片数据过大。');
    chunks.push(part);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString());
  } catch {
    throw new TradingError(400, 'INVALID_INPUT', '无法读取图片数据。');
  }
}

export function owns(path, method) {
  return path === '/api/uploads' && method === 'POST';
}

export async function handle({ request, sendJson }) {
  const data = await readImageBody(request);
  fields(data, ['name', 'type', 'dataBase64']);
  const ext = allowedTypes[data.type];
  if (!ext) throw new TradingError(422, 'VALIDATION_FAILED', '仅支持 JPG / PNG / WebP 图片。');
  if (typeof data.dataBase64 !== 'string' || !data.dataBase64.trim())
    throw new TradingError(422, 'VALIDATION_FAILED', '缺少图片数据。');
  const buf = Buffer.from(data.dataBase64, 'base64');
  if (buf.length === 0) throw new TradingError(422, 'VALIDATION_FAILED', '图片为空。');
  if (buf.length > MAX_BYTES)
    throw new TradingError(422, 'VALIDATION_FAILED', '图片不能超过 5MB。');
  const file = randomUUID() + '.' + ext;
  mkdirSync(uploadDir, { recursive: true });
  writeFileSync(uploadDir + file, buf);
  const ref = '/uploads/' + file;
  sendJson(201, {
    ref,
    url: ref,
    name: typeof data.name === 'string' && data.name.trim() ? data.name.trim().slice(0, 120) : file,
    size: buf.length,
    type: data.type,
  });
  return true;
}
