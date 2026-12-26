import { amount, ensure, positive, newId, requiredText, future } from './core.js';
import { confirmedQuote, contacts } from './quotes.js';
import { account, held, restricted, freeze, release } from './funds.js';
import { ownedOrder, saveOrder } from './store.js';
import { communications, schedule, terminal, requestHelp, after } from './deadlines.js';
import { workflowActions, applyWorkflow } from './fulfillment.js';
import { paidToDate } from './adjustments.js';
import { reviewView, reviewActions, applyReview } from './reviews.js';

function basic(ctx, order) {
  const role = ctx.identity.role;
  switch (order.status) {
    case 'PENDING':
      return role === 'seller' ? ['accept', 'reject'] : ['cancel'];
    case 'ACCEPTED':
      return role === 'seller' && !restricted(ctx.db, order.buyerId)
        ? ['start', 'request-cancellation']
        : ['request-cancellation'];
    case 'CANCELLING':
      return order.cancellation.role !== role ? ['answer-cancellation'] : [];
    default:
      return [];
  }
}
function actions(ctx, order) {
  if (ctx.readOnly) return [];
  const choices = [
    ...basic(ctx, order),
    ...workflowActions(ctx, order),
    ...reviewActions(ctx, order),
  ];
  if (
    order.status !== 'PENDING' &&
    (!terminal.includes(order.status) || order.adjustments?.some((a) => a.status !== 'DONE'))
  )
    choices.push('request-help');
  return choices;
}
function render(ctx, order) {
  const buyer = ctx.identity.role === 'buyer';
  const { buyerId, deliveryAddressId, contactName, contactPhone, ...visible } = order;
  const showContact = buyer || (!terminal.includes(order.status) && order.status !== 'PENDING');
  const paused = restricted(ctx.db, buyerId) && !terminal.includes(order.status);
  return {
    ...visible,
    ...(order.settlement ? { paidFen: paidToDate(ctx.db, order) } : {}),
    ...(showContact ? { contactName, contactPhone } : {}),
    ...(buyer
      ? {
          buyerId,
          deliveryAddressId,
          account: account(ctx.db, buyerId),
          restricted: restricted(ctx.db, buyerId),
        }
      : {}),
    actions: actions(ctx, order),
    readOnly: ctx.readOnly,
    heldFen: held(ctx.db, order.id),
    review: reviewView(ctx, order),
    ...schedule(ctx, order),
    paused,
    ...(paused && order.status === 'ACCEPTED' ? { nextRole: 'ops' } : {}),
    ...communications(ctx.db, order.id),
  };
}
function create(ctx) {
  const { now, identity, body } = ctx;
  const quote = confirmedQuote(ctx);
  const orderedKg = positive(body.orderedKg, '采购量（千克）');
  const arrivalDueAt = future(body.arrivalDueAt, now, '要求到站时间');
  const estimatedFen = positive(amount(quote.priceFenPerTon, orderedKg), '预计金额（分）');
  ensure(
    (body.estimatedFen === undefined || body.estimatedFen === estimatedFen) &&
      body.amountFen === undefined,
    400,
    'WRONG_AMOUNT',
    '金额不符，请重新试算。',
  );
  ensure(
    account(ctx.db, identity.subjectId).status === 'ACTIVE',
    409,
    'ACCOUNT_INACTIVE',
    '账户尚未启用，请联系运营。',
  );
  const order = {
    ...quote,
    ...contacts(body),
    id: newId('D'),
    buyerId: identity.subjectId,
    buyerName: identity.subjectName,
    orderedKg,
    estimatedFen,
    arrivalDueAt,
    acceptDueAt: [after(now, ctx.acceptMinutes), arrivalDueAt].sort()[0],
    status: 'PENDING',
    progress: null,
    version: 0,
    createdAt: now,
    events: [],
  };
  saveOrder(ctx, order, 'create');
  freeze(ctx, order, estimatedFen, 'FREEZE');
  return render(ctx, order);
}
function list(ctx) {
  const field = ctx.identity.role === 'buyer' ? 'buyer_id' : 'seller_id';
  const rows = ctx.db
    .prepare('SELECT document FROM orders WHERE ' + field + '=? ORDER BY rowid DESC')
    .all(ctx.identity.subjectId);
  return { orders: rows.map((row) => render(ctx, JSON.parse(row.document))) };
}
function applyBasic(ctx, order) {
  const { body, action, identity, now } = ctx;
  const reason = body.reason ? requiredText(body.reason, '原因', 500) : '';
  switch (action) {
    case 'accept':
      order.status = 'ACCEPTED';
      order.acceptedAt = now;
      break;
    case 'cancel':
    case 'reject':
      order.reason =
        action === 'reject' ? requiredText(reason, '拒单原因', 500) : reason || '买家取消';
      order.status = action === 'reject' ? 'REJECTED' : 'CANCELLED';
      release(ctx, order);
      break;
    case 'start':
      order.status = 'FULFILLING';
      order.progress = 'LOADING';
      order.startedAt = now;
      break;
    case 'request-cancellation':
      if (identity.role === 'seller') requiredText(reason, '取消原因', 500);
      order.status = 'CANCELLING';
      order.cancellation = { id: newId('C'), role: identity.role, reason, at: now };
      break;
    case 'answer-cancellation': {
      ensure(body.cancellationId === order.cancellation.id, 409, 'STALE', '取消申请已更新。');
      ensure(typeof body.agree === 'boolean', 400, 'INVALID_INPUT', '请确认是否同意取消。');
      order.status = body.agree ? 'CANCELLED' : 'ACCEPTED';
      (order.cancellations ??= []).push({
        ...order.cancellation,
        agree: body.agree,
        answeredAt: now,
        answerReason: reason,
      });
      if (body.agree) {
        order.reason = order.cancellation.reason || '双方同意取消';
        release(ctx, order);
      }
      delete order.cancellation;
      break;
    }
  }
}
function update(ctx) {
  const order = ownedOrder(ctx, ctx.params[0]);
  ctx.action = ctx.params[1];
  ensure(
    order.version === ctx.body.expectedVersion,
    409,
    'STALE',
    '订单有新进展，请刷新后核对当前版本。',
  );
  ensure(
    actions(ctx, order).includes(ctx.action),
    409,
    'INVALID_STATE',
    '当前状态或身份不允许该操作，请刷新订单。',
  );
  if (basic(ctx, order).includes(ctx.action)) applyBasic(ctx, order);
  else if (ctx.action === 'request-help') requestHelp(ctx, order);
  else if (reviewActions(ctx, order).includes(ctx.action)) applyReview(ctx, order);
  else applyWorkflow(ctx, order);
  saveOrder(ctx, order, ctx.action, ctx.body.reason);
  return render(ctx, order);
}
const roles = ['buyer', 'seller'];
const replay = (ctx, result) => render(ctx, ownedOrder(ctx, result.id));
const seller =
  'accept|reject|start|load|dispatch|fulfill|confirm|propose-termination|confirm-termination|confirm-reviewed-settlement';
const buyer =
  'cancel|approve-extra|return-delivery|buyer-confirm|return-termination|approve-termination|approve-reviewed-amount';
const both =
  'request-cancellation|answer-cancellation|request-help|agree-resume|report-issue|adjustments|approve-adjustment|return-adjustment|resubmit-adjustment';
export const routes = [
  { method: 'POST', pattern: /^\/orders$/, roles: ['buyer'], handle: create, replay },
  { method: 'GET', pattern: /^\/orders$/, roles, handle: list },
  {
    method: 'GET',
    pattern: /^\/orders\/([\w-]+)$/,
    roles,
    handle: (ctx) => render(ctx, ownedOrder(ctx, ctx.params[0])),
  },
  ...[
    [seller, ['seller']],
    [buyer, ['buyer']],
    [both, roles],
  ].map(([names, allowed]) => ({
    method: 'POST',
    pattern: new RegExp('^/orders/([a-zA-Z0-9_-]+)/(' + names + ')$'),
    roles: allowed,
    handle: update,
    replay,
  })),
];
