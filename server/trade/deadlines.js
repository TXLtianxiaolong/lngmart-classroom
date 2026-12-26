import { ensure, newId, requiredText, notFound } from './core.js';
import { release } from './funds.js';
import { getOrder, saveOrder } from './store.js';
import { transaction } from './commands.js';

export const terminal = ['EXPIRED', 'REJECTED', 'CANCELLED', 'COMPLETED', 'TERMINATED'];
export function after(iso, minutes) {
  return new Date(Date.parse(iso) + minutes * 60000).toISOString();
}
const opposite = (role) => (role === 'seller' ? 'buyer' : 'seller');

export function stage(order) {
  const adj = order.adjustments?.find((a) => a.status !== 'DONE');
  if (adj) {
    const role =
      adj.status === 'RETURNED'
        ? adj.role
        : adj.approvals.length
          ? opposite(adj.approvals[0])
          : 'both';
    return [role, '调整单确认'];
  }
  switch (order.status) {
    case 'PENDING':
      return ['seller', '接单'];
    case 'ACCEPTED':
      return ['seller'];
    case 'CANCELLING':
      return [opposite(order.cancellation.role), '答复取消申请'];
    case 'FULFILLING':
      return order.progress === 'EXTRA' ? ['buyer', '确认多装'] : ['seller'];
    case 'CORRECTING':
      return ['seller', '更正交货资料'];
    case 'BUYER_CONFIRM':
      return ['buyer', '确认收货'];
    case 'SELLER_CONFIRM':
      return ['seller', '确认交割'];
    case 'TERMINATION_CONFIRM':
      return ['seller', '确认终止结算'];
    case 'ISSUE': {
      const last = order.events.findLast((e) => e.action !== 'request-help')?.action;
      if (last === 'verify-funds') return ['buyer', '核对本单应付'];
      if (last === 'approve-reviewed-amount') return ['seller', '确认本单结清'];
      if (
        order.termination &&
        !order.termination.returnedAt &&
        !(
          order.previousStatus === 'TERMINATION_CONFIRM' &&
          order.buyerConfirmation?.kind === 'termination'
        )
      )
        return ['buyer', '核对异常方案'];
      return [
        order.resumeApprovals?.length ? opposite(order.resumeApprovals[0]) : 'both',
        '协商异常处理',
      ];
    }
    default:
      return [null];
  }
}
function waitStart(order) {
  return order.events.findLast((e) => e.action !== 'request-help')?.at ?? order.createdAt;
}
export function schedule(ctx, order) {
  const [nextRole, task] = stage(order);
  const waitDueAt =
    order.status === 'PENDING'
      ? order.acceptDueAt
      : task
        ? after(waitStart(order), ctx.remindMinutes)
        : null;
  return { nextRole, waitDueAt };
}
export function expire(ctx, order) {
  if (order.status !== 'PENDING' || order.acceptDueAt > ctx.now) return false;
  order.status = 'EXPIRED';
  order.reason = '已到接单截止时间';
  release(ctx, order);
  saveOrder(ctx, order, 'expire', order.reason);
  return true;
}
function notify(ctx, order, task) {
  const { db, now, remindMinutes, escalateMinutes } = ctx;
  const insert = (key, kind, text) =>
    db
      .prepare('INSERT OR IGNORE INTO notices VALUES(?,?,?,?,?)')
      .run(order.id, key, kind, now, text);
  if (order.arrivalDueAt <= now && !terminal.includes(order.status) && !order.delivery) {
    insert('arrival', 'late', '已超过要求到站时间，请联系运营协调。');
  }
  if (!task) return;
  const start = waitStart(order);
  const round = order.events.filter((e) => e.action !== 'request-help').length;
  const key = task + '-' + round;
  if (after(start, remindMinutes) <= now)
    insert(key, 'remind', task + '已等待 ' + remindMinutes + ' 分钟，请及时处理。');
  if (after(start, escalateMinutes) <= now)
    insert(key, 'escalate', task + '已超时，已通知运营协调。');
}
export function scan(db, settings) {
  if (settings.readOnly) return;
  const now = new Date(settings.now()).toISOString();
  const ctx = { ...settings, db, identity: { id: 'scheduler', role: 'system' }, now };
  transaction(db, () => {
    const rows = db
      .prepare(
        `SELECT document FROM orders WHERE status NOT IN ('EXPIRED','CANCELLED','REJECTED','COMPLETED','TERMINATED')
 OR EXISTS(SELECT 1 FROM adjustments WHERE order_id=orders.id AND status<>'DONE')`,
      )
      .all();
    for (const row of rows) {
      const order = JSON.parse(row.document);
      if (expire(ctx, order) || order.status === 'PENDING') continue;
      notify(ctx, order, stage(order)[1]);
    }
  });
}
export function requestHelp(ctx, order) {
  const reason = requiredText(ctx.body.reason, '需要协调的事项', 500);
  const ids =
    order.issues
      ?.filter((issue) => !issue.resolvedAt && issue.evidenceId)
      .map((issue) => issue.evidenceId) ?? [];
  order.sharedEvidenceIds = [...new Set([...(order.sharedEvidenceIds ?? []), ...ids])];
  ctx.db
    .prepare('INSERT INTO coordination VALUES(?,?,?,?,?)')
    .run(newId('C'), order.id, ctx.now, ctx.identity.role, reason);
}
export function communications(db, id) {
  return {
    notices: db
      .prepare('SELECT at,message FROM notices WHERE order_id=? ORDER BY rowid DESC')
      .all(id),
    notes: db
      .prepare('SELECT at,role,message FROM coordination WHERE order_id=? ORDER BY rowid DESC')
      .all(id),
  };
}
function visible(db, id) {
  return db
    .prepare(
      `SELECT 1 FROM notices WHERE order_id=? AND kind IN ('late','escalate')
 UNION SELECT 1 FROM coordination WHERE order_id=?`,
    )
    .get(id, id);
}
function list({ db }) {
  const rows = db
    .prepare(
      `SELECT order_id FROM coordination UNION SELECT order_id FROM notices WHERE kind IN ('late','escalate')`,
    )
    .all();
  return {
    items: rows.map(({ order_id: id }) => {
      const order = getOrder(db, id);
      return {
        id,
        status: order.status,
        buyerName: order.buyerName,
        sellerName: order.sellerName,
        nextRole: stage(order)[0],
        evidenceIds: order.sharedEvidenceIds ?? [],
        ...communications(db, id),
      };
    }),
  };
}
function note({ db, params: [id], body, now }) {
  if (!visible(db, id)) notFound();
  const message = requiredText(body.message, '协调意见', 500);
  ensure(!body.status && !body.amountFen, 400, 'INVALID_INPUT', '协调意见不能改变订单或金额。');
  db.prepare('INSERT INTO coordination VALUES(?,?,?,?,?)').run(newId('N'), id, now, 'ops', message);
  return { id, message, at: now };
}
export const routes = [
  { method: 'GET', pattern: /^\/coordination$/, roles: ['ops'], handle: list },
  { method: 'POST', pattern: /^\/coordination\/([\w-]+)\/notes$/, roles: ['ops'], handle: note },
];
