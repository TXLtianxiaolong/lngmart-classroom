import { findIdentity } from '../bootstrap.js';
import { HttpError, invalid, payloadTooLarge, unsupportedMediaType } from '../errors.js';
import { beijingDate } from '../validation.js';
import * as attachments from './attachments.js';
import { withTransaction } from './db.js';
import * as deposits from './deposits.js';
import * as ledger from './ledger.js';
import * as orders from './orders.js';
import * as quotes from './quotes.js';
import * as settlement from './settlement.js';
import * as trips from './trips.js';

const JSON_LIMIT = 128 * 1024;

const routes = [
  { method: 'GET', regex: /^\/api\/quotes$/, handler: quotes.listQuotes },
  { method: 'POST', regex: /^\/api\/quotes$/, handler: quotes.createQuote },
  { method: 'PATCH', regex: /^\/api\/quotes\/([^/]+)$/, keys: ['id'], handler: quotes.updateQuote },
  { method: 'GET', regex: /^\/api\/deposits$/, handler: deposits.listDeposits },
  { method: 'POST', regex: /^\/api\/deposits$/, handler: deposits.registerDeposit },
  {
    method: 'POST',
    regex: /^\/api\/deposits\/([^/]+)\/reverse$/,
    keys: ['id'],
    handler: deposits.reverseDeposit,
  },
  { method: 'GET', regex: /^\/api\/ledger$/, handler: ledger.listLedger },
  { method: 'GET', regex: /^\/api\/orders$/, handler: orders.listOrders },
  { method: 'POST', regex: /^\/api\/orders$/, handler: orders.createOrder },
  {
    method: 'GET',
    regex: /^\/api\/orders\/by-request\/([^/]+)$/,
    keys: ['requestKey'],
    handler: orders.orderByRequest,
  },
  {
    method: 'GET',
    regex: /^\/api\/orders\/([^/]+)$/,
    keys: ['orderNo'],
    handler: orders.getOrderDetail,
  },
  {
    method: 'POST',
    regex: /^\/api\/orders\/([^/]+)\/accept$/,
    keys: ['orderNo'],
    handler: orders.acceptOrder,
  },
  {
    method: 'POST',
    regex: /^\/api\/orders\/([^/]+)\/start$/,
    keys: ['orderNo'],
    handler: orders.startOrder,
  },
  {
    method: 'POST',
    regex: /^\/api\/orders\/([^/]+)\/trips$/,
    keys: ['orderNo'],
    handler: trips.createTrip,
  },
  {
    method: 'PATCH',
    regex: /^\/api\/orders\/([^/]+)\/trips\/([^/]+)$/,
    keys: ['orderNo', 'tripId'],
    handler: trips.updateTrip,
  },
  {
    method: 'DELETE',
    regex: /^\/api\/orders\/([^/]+)\/trips\/([^/]+)$/,
    keys: ['orderNo', 'tripId'],
    handler: trips.deleteTrip,
  },
  {
    method: 'POST',
    regex: /^\/api\/orders\/([^/]+)\/trips\/([^/]+)\/verify$/,
    keys: ['orderNo', 'tripId'],
    handler: trips.verifyTrip,
  },
  {
    method: 'PUT',
    regex: /^\/api\/orders\/([^/]+)\/trips\/([^/]+)\/load$/,
    keys: ['orderNo', 'tripId'],
    handler: trips.loadTripHandler,
  },
  {
    method: 'PUT',
    regex: /^\/api\/orders\/([^/]+)\/trips\/([^/]+)\/seal$/,
    keys: ['orderNo', 'tripId'],
    handler: trips.sealTrip,
  },
  {
    method: 'POST',
    regex: /^\/api\/orders\/([^/]+)\/trips\/([^/]+)\/transit$/,
    keys: ['orderNo', 'tripId'],
    handler: trips.transitTrip,
  },
  {
    method: 'PUT',
    regex: /^\/api\/orders\/([^/]+)\/trips\/([^/]+)\/seal-check$/,
    keys: ['orderNo', 'tripId'],
    handler: trips.sealCheckTrip,
  },
  {
    method: 'PUT',
    regex: /^\/api\/orders\/([^/]+)\/trips\/([^/]+)\/unload$/,
    keys: ['orderNo', 'tripId'],
    handler: trips.unloadTrip,
  },
  {
    method: 'POST',
    regex: /^\/api\/orders\/([^/]+)\/submit$/,
    keys: ['orderNo'],
    handler: settlement.submitDelivery,
  },
  {
    method: 'POST',
    regex: /^\/api\/orders\/([^/]+)\/buyer-confirm$/,
    keys: ['orderNo'],
    handler: settlement.buyerConfirm,
  },
  {
    method: 'POST',
    regex: /^\/api\/orders\/([^/]+)\/buyer-return$/,
    keys: ['orderNo'],
    handler: settlement.buyerReturn,
  },
  {
    method: 'POST',
    regex: /^\/api\/orders\/([^/]+)\/final-confirm$/,
    keys: ['orderNo'],
    handler: settlement.finalConfirm,
  },
  {
    method: 'POST',
    regex: /^\/api\/orders\/([^/]+)\/attachments$/,
    keys: ['orderNo'],
    handler: attachments.uploadAttachment,
    binary: true,
  },
  {
    method: 'GET',
    regex: /^\/api\/attachments\/([^/]+)$/,
    keys: ['id'],
    handler: attachments.downloadAttachment,
  },
  { method: 'GET', regex: /^\/api\/ops\/orders$/, handler: ledger.opsOrders },
  {
    method: 'GET',
    regex: /^\/api\/ops\/orders\/([^/]+)$/,
    keys: ['orderNo'],
    handler: ledger.opsOrderDetail,
  },
  {
    method: 'POST',
    regex: /^\/api\/ops\/orders\/([^/]+)\/close$/,
    keys: ['orderNo'],
    handler: ledger.opsCloseOrder,
  },
  {
    method: 'POST',
    regex: /^\/api\/ops\/orders\/([^/]+)\/proxy-confirm$/,
    keys: ['orderNo'],
    handler: ledger.opsProxyConfirm,
  },
];

function sendJson(response, status, payload, headers = {}) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  response.end(JSON.stringify(payload));
}

function sendResult(response, result) {
  if (result && result.binary) {
    response.writeHead(result.status ?? 200, {
      'Content-Type': result.type,
      'Content-Length': result.binary.length,
      'Cache-Control': 'no-store',
      ...(result.headers ?? {}),
    });
    response.end(result.binary);
    return;
  }
  const status = result?.status ?? 200;
  const body = result && Object.hasOwn(result, 'body') ? result.body : result;
  sendJson(response, status, body);
}

function resolveNow(settings) {
  const source = typeof settings.now === 'function' ? settings.now() : new Date();
  const date = source instanceof Date ? source : new Date(source);
  if (Number.isNaN(date.getTime())) throw new Error('注入的服务端时间无效。');
  return date;
}

async function readBodyWithLimit(request, limit) {
  let size = 0;
  let tooLarge = false;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) tooLarge = true;
    if (!tooLarge) chunks.push(chunk);
  }
  return { tooLarge, buffer: tooLarge ? null : Buffer.concat(chunks) };
}

async function readJsonBody(request) {
  const { tooLarge, buffer } = await readBodyWithLimit(request, JSON_LIMIT);
  if (tooLarge) throw payloadTooLarge('提交的内容过长。');
  if (buffer.length === 0) return {};
  const contentType = String(request.headers['content-type'] ?? '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  if (contentType !== 'application/json') {
    throw unsupportedMediaType('请提交 JSON 格式的数据。');
  }
  let data;
  try {
    data = JSON.parse(buffer.toString('utf8'));
  } catch {
    throw invalid('无法读取提交的 JSON。');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw invalid('提交的数据格式不正确。');
  }
  return data;
}

async function readBinaryBody(request, limit) {
  const { tooLarge, buffer } = await readBodyWithLimit(request, limit);
  if (tooLarge) throw payloadTooLarge('单张图片不能超过 5 MB。');
  return buffer;
}

export async function handleTradingRequest(db, settings, request, response) {
  const method = request.method ?? 'GET';
  let url;
  try {
    url = new URL(request.url, 'http://localhost');
  } catch {
    return false;
  }
  const path = url.pathname;
  if (!path.startsWith('/api/')) return false;
  const matched = [];
  for (const route of routes) {
    const exec = route.regex.exec(path);
    if (exec) matched.push({ route, values: exec.slice(1) });
  }
  if (matched.length === 0) return false;
  const candidate = matched.find((item) => item.route.method === method);
  if (!candidate) {
    const allow = [...new Set(matched.map((item) => item.route.method))].join(', ');
    sendJson(
      response,
      405,
      { error: { code: 'METHOD_NOT_ALLOWED', message: `此地址不支持 ${method}。` } },
      { Allow: allow },
    );
    return true;
  }
  if (method !== 'GET' && settings.readOnly) {
    sendJson(response, 403, {
      error: { code: 'READ_ONLY', message: '当前实例仅供查看，不能写入交易数据。' },
    });
    return true;
  }
  try {
    const identity = findIdentity(db, request.headers.authorization);
    if (!identity) {
      sendJson(
        response,
        401,
        { error: { code: 'UNAUTHORIZED', message: '请选择有效的课堂身份。' } },
        { 'WWW-Authenticate': 'Bearer' },
      );
      return true;
    }
    const nowDate = resolveNow(settings);
    const nowMs = nowDate.getTime();
    const params = {};
    candidate.route.keys?.forEach((key, index) => {
      let value = candidate.values[index];
      try {
        value = decodeURIComponent(value);
      } catch {
        throw invalid('请求地址中的参数格式不正确。');
      }
      params[key] = value;
    });
    const ctx = {
      db,
      settings,
      readOnly: settings.readOnly,
      identity,
      request,
      query: url.searchParams,
      params,
      body: {},
      nowMs,
      nowIso: new Date(nowMs).toISOString(),
      today: beijingDate(nowMs),
    };
    let result;
    if (candidate.route.binary) {
      const buffer = await readBinaryBody(request, attachments.MAX_ATTACHMENT_BYTES);
      result = await candidate.route.handler(ctx, buffer);
    } else if (method === 'GET') {
      if (!settings.readOnly && orders.expiredPendingExists(db, ctx.nowIso)) {
        withTransaction(db, () => orders.closeExpiredOrders(db, ctx));
      }
      result = await candidate.route.handler(ctx);
    } else {
      ctx.body = await readJsonBody(request);
      result = withTransaction(db, () => {
        orders.closeExpiredOrders(db, ctx);
        return candidate.route.handler(ctx);
      });
    }
    sendResult(response, result);
    return true;
  } catch (error) {
    if (!(error instanceof HttpError)) throw error;
    const payload = { error: { code: error.code, message: error.message } };
    if (error.details !== undefined) payload.error.details = error.details;
    sendJson(
      response,
      error.status,
      payload,
      error.code === 'UNAUTHORIZED' ? { 'WWW-Authenticate': 'Bearer' } : {},
    );
    return true;
  }
}
