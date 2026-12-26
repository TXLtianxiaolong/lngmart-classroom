import { createHash } from 'node:crypto';
import { findIdentity } from '../bootstrap.js';
import { ensure, requiredText } from './core.js';
import { ownedOrder } from './store.js';

export function transaction(db, run, write = true) {
  db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN');
  try {
    const value = run();
    db.exec('COMMIT');
    return value;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function fingerprint(body) {
  // Sorting object keys makes retransmission independent of form property order.
  const data = JSON.stringify(body, (_, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, value[key]]),
        )
      : value,
  );
  return createHash('sha256').update(data).digest('hex');
}
export function authorize(db, authorization, route) {
  const identity = findIdentity(db, authorization);
  ensure(identity, 401, 'UNAUTHORIZED', '请选择有效的课堂身份。');
  ensure(
    route.roles.includes(identity.role) &&
      (identity.role !== 'ops' || identity.subjectId === 'ops-01'),
    403,
    'FORBIDDEN',
    '当前角色无权操作。',
  );
  return identity;
}
export function execute(ctx, route) {
  const { db, identity, body, path, now } = ctx;
  if (!body) return route.handle(ctx);
  const requestId = requiredText(body.requestId, '请求编号', 100);
  const keys = [identity.id, path, requestId];
  const hash = fingerprint(body);
  const saved = db
    .prepare(
      'SELECT fingerprint,result FROM command_results WHERE identity_id=? AND path=? AND request_id=?',
    )
    .get(...keys);
  if (saved) {
    ensure(
      hash === saved.fingerprint,
      409,
      'REQUEST_CONFLICT',
      '该次提交内容有变化，请先核对原结果。',
    );
    const result = JSON.parse(saved.result);
    // Rebuild projections at retry time. A previously accepted order may now be closed.
    if (route.replay) return route.replay(ctx, result);
    if (path.startsWith('/orders/')) ownedOrder(ctx, ctx.params[0]);
    return result;
  }
  const result = route.handle(ctx);
  const receipt = route.replay ? { id: result.id } : result;
  db.prepare('INSERT INTO command_results VALUES(?,?,?,?,?,?)').run(
    ...keys,
    hash,
    JSON.stringify(receipt),
    now,
  );
  return result;
}
