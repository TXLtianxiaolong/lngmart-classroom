import { findIdentity } from './bootstrap.js';
import { CatalogError, readBody } from './catalog.js';
import { deposit } from './funds.js';
import { orders, createOrder, advance } from './orders.js';
import { readImage } from './evidence.js';
import { readLedger } from './ledger.js';

export const tradeRoute =
  /^\/api\/(deposits|ledger|orders(?:\/([\w-]+)(?:\/(?:(accept|start|fulfill|buyer-confirm|confirm|pause|resume|return-evidence|cancel|reject)|evidence\/(loaded|unloaded)))?)?)$/;
function authorize(identity, ...roles) {
  if (!roles.includes(identity.role))
    throw new CatalogError(403, 'FORBIDDEN', '当前身份无权操作。');
}

export async function handleTrade(db, request, readOnly, route) {
  const [, resource, id, action, kind] = route;
  const identity = findIdentity(db, request.headers.authorization);
  if (!identity) throw new CatalogError(401, 'UNAUTHORIZED', '请选择有效的课堂身份。');
  const write = request.method === 'POST';
  const canWrite = resource === 'deposits' || resource === 'orders' || action;
  const canRead = resource !== 'deposits' && !action;
  if (write ? !canWrite : request.method !== 'GET' || !canRead)
    throw new CatalogError(405, 'METHOD_NOT_ALLOWED', '请求方式不支持。');
  if (write && readOnly) throw new CatalogError(403, 'READ_ONLY', '当前实例仅供查看。');
  if (resource === 'deposits' || resource === 'ledger') authorize(identity, 'ops');
  else if (!write || ['pause', 'resume'].includes(action)) authorize(identity, 'buyer', 'seller');
  else
    authorize(
      identity,
      ['accept', 'start', 'fulfill', 'confirm', 'reject'].includes(action) ? 'seller' : 'buyer',
    );
  const data = write
    ? await readBody(request, action === 'fulfill' ? 14 * 1024 * 1024 : 16384)
    : null;
  const query = new URLSearchParams(request.url.split('?')[1]);
  // No await between transaction boundaries on this shared SQLite connection.
  db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN');
  try {
    let result;
    if (resource === 'deposits') result = deposit(db, identity, data);
    else if (resource === 'ledger') result = readLedger(db, query);
    else if (kind) result = readImage(db, orders(db, identity, id)[0], kind, query.get('version'));
    else if (!write && !id) result = { orders: orders(db, identity) };
    else {
      if (action) advance(db, identity, orders(db, identity, id)[0], action, data);
      const target = id ?? createOrder(db, identity, data);
      result = { order: orders(db, identity, target)[0] };
    }
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
