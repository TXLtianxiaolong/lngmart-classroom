import { TradeError, invalid } from './trade-values.js';
import {
  identity,
  publishQuote,
  listQuotes,
  deposit,
  listOrders,
  lookupOrder,
  createOrder,
  readOrder,
  orderAction,
  saveFulfillment,
  uploadAttachment,
  readAttachment,
  deleteAttachment,
  ledger,
  maxFileBytes,
} from './trade.js';

async function body(request, limit) {
  let length = 0;
  const chunks = [];
  for await (const part of request) {
    length += part.length;
    if (length <= limit) chunks.push(part);
  }
  if (length > limit) throw new TradeError(413, 'TOO_LARGE', '提交内容超过容量限制。');
  return Buffer.concat(chunks);
}
async function json(request) {
  if (request.headers['content-type']?.split(';')[0] !== 'application/json')
    throw new TradeError(415, 'UNSUPPORTED_MEDIA_TYPE', '请使用 JSON 提交业务数据。');
  const raw = await body(request, 65536);
  try {
    return JSON.parse(raw.toString());
  } catch {
    invalid('无法读取提交的 JSON。');
  }
}
function send(response, status, payload, headers = {}) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  response.end(JSON.stringify(payload));
}
export async function handleTrade(db, request, response, settings) {
  const url = new URL(request.url, 'http://classroom.local'),
    path = url.pathname;
  const root = new RegExp('^/api/(quotes|deposits|orders|ledger)$').exec(path);
  const order = new RegExp(
    '^/api/orders/([a-zA-Z0-9_-]+)(?:/(accept|start-delivery|fulfillment|submit-fulfillment|buyer-confirm|seller-confirm|attachments)(?:/([a-zA-Z0-9_-]+))?)?$',
  ).exec(path);
  if (!root && !order) return false;
  try {
    let allowed = root
      ? { quotes: ['GET', 'POST'], deposits: ['POST'], orders: ['GET', 'POST'], ledger: ['GET'] }[
          root[1]
        ]
      : !order[2]
        ? ['GET']
        : order[2] === 'attachments'
          ? order[3]
            ? ['GET', 'DELETE']
            : ['POST']
          : order[2] === 'fulfillment'
            ? ['PUT']
            : ['POST'];
    if (order?.[3] && order[2] !== 'attachments') allowed = [];
    if (!allowed.includes(request.method)) {
      send(
        response,
        405,
        { error: { code: 'METHOD_NOT_ALLOWED', message: '此地址不支持当前方法。' } },
        { Allow: allowed.join(', ') },
      );
      return true;
    }
    const actor = identity(db, request.headers.authorization);
    if (request.method !== 'GET' && settings.readOnly)
      throw new TradeError(403, 'READ_ONLY', '当前实例仅供查看。');
    let result;
    if (root) {
      switch (root[1]) {
        case 'quotes':
          result =
            request.method === 'GET'
              ? listQuotes(db, actor, url.searchParams)
              : publishQuote(db, actor, await json(request));
          break;
        case 'deposits':
          result = deposit(db, actor, await json(request));
          break;
        case 'orders':
          result =
            request.method === 'GET'
              ? url.searchParams.has('requestId')
                ? lookupOrder(db, actor, url.searchParams.get('requestId'))
                : listOrders(db, actor)
              : createOrder(db, actor, await json(request));
          break;
        case 'ledger':
          result = ledger(db, actor, url.searchParams);
          break;
      }
    } else {
      const [, id, action, fileId] = order;
      if (!action) result = readOrder(db, actor, id);
      else if (action === 'attachments') {
        if (request.method === 'GET') {
          const file = readAttachment(db, actor, id, fileId);
          response.writeHead(200, {
            'Content-Type': file.contentType,
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
            'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file.originalName)}`,
          });
          response.end(file.content);
          return true;
        }
        if (request.method === 'DELETE')
          result = deleteAttachment(db, actor, id, fileId, request.headers['x-draft-version']);
        else {
          let name;
          try {
            name = decodeURIComponent(request.headers['x-file-name'] ?? '');
          } catch {
            invalid('文件名编码不正确。');
          }
          result = uploadAttachment(
            db,
            actor,
            id,
            url.searchParams.get('kind'),
            name,
            request.headers['content-type']?.split(';')[0],
            await body(request, maxFileBytes),
          );
        }
      } else if (action === 'fulfillment')
        result = saveFulfillment(db, actor, id, await json(request));
      else {
        const data =
          request.headers['transfer-encoding'] || Number(request.headers['content-length']) > 0
            ? await json(request)
            : {};
        result = orderAction(db, actor, id, action, data);
      }
    }
    send(response, request.method === 'POST' && root && !result.repeated ? 201 : 200, result);
  } catch (error) {
    if (!(error instanceof TradeError)) throw error;
    send(response, error.status, {
      error: {
        code: error.code,
        message: error.message,
        checkedAt: error.checkedAt,
        ...(error.shortfallFen !== undefined ? { shortfallFen: error.shortfallFen } : {}),
      },
    });
  }
  return true;
}
