import { routes as quotes } from './quotes.js';
import { routes as funds } from './funds.js';
import { routes as orders } from './orders.js';
import { routes as ledger } from './ledger.js';
import { routes as reviews } from './reviews.js';
import { routes as evidence } from './evidence.js';
import { routes as coordination, scan } from './deadlines.js';
import { ensure, fail, TradeError } from './core.js';
import { authorize, execute, transaction } from './commands.js';

const routes = [
  ...quotes,
  ...funds,
  ...evidence,
  ...orders,
  ...reviews,
  ...coordination,
  ...ledger,
];

async function payload(request, limit) {
  const parts = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    ensure(size <= limit, 400, 'TOO_LARGE', '提交内容过大，请压缩后再试。');
    parts.push(chunk);
  }
  let value;
  try {
    value = JSON.parse(Buffer.concat(parts).toString('utf8'));
  } catch {
    fail(400, 'INVALID_JSON', '请提交有效的表单数据。');
  }
  ensure(
    value && typeof value === 'object' && !Array.isArray(value),
    400,
    'INVALID_INPUT',
    '表单数据不完整。',
  );
  return value;
}
export async function tradeRequest(db, request, settings, url) {
  const path = url.slice(4);
  const candidates = routes.filter((r) => r.pattern.test(path));
  if (!candidates.length) return null;
  const auth = request.headers.authorization;
  try {
    const route = candidates.find((r) => r.method === request.method);
    ensure(route, 405, 'METHOD_NOT_ALLOWED', '该地址不支持当前请求方式。');
    authorize(db, auth, route);
    const write = route.method !== 'GET';
    ensure(!write || !settings.readOnly, 403, 'READ_ONLY', '当前实例仅供查看。');
    const params = path.match(route.pattern).slice(1);
    const query = new URLSearchParams(request.url.slice(url.length));
    const body = write
      ? await payload(request, path.endsWith('/evidence') ? 3 * 1024 * 1024 : 65536)
      : null;
    // A late attempt must not roll back an already due close.
    const now = settings.now();
    if (write) scan(db, { ...settings, now: () => now });
    const data = transaction(
      db,
      () => {
        const identity = authorize(db, auth, route);
        return execute(
          {
            ...settings,
            db,
            identity,
            now: new Date(now).toISOString(),
            path,
            params,
            query,
            body,
          },
          route,
        );
      },
      write,
    );
    return { status: 200, data };
  } catch (error) {
    if (!(error instanceof TradeError)) throw error;
    return {
      status: error.status,
      data: { error: { code: error.code, message: error.message } },
      headers: error.status === 405 ? { Allow: candidates.map((r) => r.method).join(', ') } : {},
    };
  }
}
