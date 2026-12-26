import { createHash } from 'node:crypto';
import { findIdentity } from '../bootstrap.js';
import { check, required, roleOnly, loadOrder } from './common.js';
import { publish, quotes } from './quotes.js';
import { deposit, ledger } from './funds.js';
import { createOrder, act, listOrders, view } from './orders.js';
import { evidence } from './evidence.js';

export const tradeRoute =
  /^\/api\/(quotes|deposits|ledger|settlements|orders)(?:\/([\w-]+)(?:\/(accept|reject|dispatch|loading|unloading|submit|return|confirm-receipt|settle|evidence\/([\w-]+)))?)?$/;

function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object')
    return (
      '{' +
      Object.keys(value)
        .sort()
        .map((key) => JSON.stringify(key) + ':' + canonical(value[key]))
        .join(',') +
      '}'
    );
  return JSON.stringify(value);
}

async function parse(req) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    check(size < 4300000, '请求过大，请检查附件大小。', 413);
    chunks.push(c);
  }
  let b;
  try {
    b = JSON.parse(Buffer.concat(chunks).toString());
  } catch {
    check(false, '请提交有效的交易数据。');
  }
  required(b?.requestId);
  return b;
}
function read(db, user, route, q) {
  const [, resource, id, verb, file] = route;
  if (resource === 'quotes' && !id) return quotes(db, user, q.get('deliveryAddressId'));
  if (resource === 'ledger' && !id) return ledger(db, user, q);
  if (resource === 'orders' && !id) return listOrders(db, user, q);
  if (resource === 'settlements') roleOnly(user, 'ops');
  if (['orders', 'settlements'].includes(resource) && id && (!verb || file)) {
    const o = loadOrder(db, id, user);
    return file ? evidence(db, o, file) : view(db, o, user);
  }
  check(false, '请求方法不适用。', 405);
}
function write(db, user, route, b) {
  const [path, resource, id, verb] = route;
  const fp = createHash('sha256')
    .update(path + '\n' + canonical(b))
    .digest('hex');
  const prev = db
    .prepare('SELECT * FROM trade_requests WHERE actor=? AND request=?')
    .get(user.id, b.requestId);
  if (prev) {
    check(prev.fingerprint === fp, '重复请求的数据不一致。', 409);
    return JSON.parse(prev.result);
  }
  let result;
  if (resource === 'quotes' && !id) result = publish(db, user, b);
  else if (resource === 'orders' && !id) result = createOrder(db, user, b);
  else if (resource === 'deposits' && !id) result = deposit(db, user, b);
  else if (resource === 'orders' && verb && !route[4]) result = act(db, user, id, verb, b);
  else check(false, '请求方法不适用。', 405);
  db.prepare('INSERT INTO trade_requests VALUES (?,?,?,?)').run(
    user.id,
    b.requestId,
    fp,
    JSON.stringify(result),
  );
  return result;
}
export async function transaction(db, req, route, readOnly) {
  const user = findIdentity(db, req.headers.authorization);
  check(user, '请选择有效的课堂身份。', 401);
  const post = req.method === 'POST';
  check(post || req.method === 'GET', '仅支持查询和提交。', 405);
  if (post && readOnly)
    throw Object.assign(new Error('当前实例仅供查看。'), { status: 403, code: 'READ_ONLY' });
  const body = post ? await parse(req) : null;
  // No asynchronous operations while the shared SQLite connection holds a transaction.
  db.exec(post ? 'BEGIN IMMEDIATE' : 'BEGIN');
  try {
    const result = post
      ? write(db, user, route, body)
      : read(db, user, route, new URLSearchParams(req.url.slice(route[0].length)));
    db.exec('COMMIT');
    return result;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
