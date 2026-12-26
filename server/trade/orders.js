import {
  check,
  roleOnly,
  required,
  future,
  amount,
  loadOrder,
  saveOrder,
  number,
} from './common.js';
import { reserve, gap, release } from './funds.js';
import { quotes } from './quotes.js';
import { submit, upload } from './evidence.js';
const transitions = {
  PENDING_ACCEPTANCE: { seller: ['accept', 'reject'] },
  ACCEPTED: { seller: ['dispatch'] },
  IN_TRANSIT: { buyer: ['unloading'], seller: ['loading', 'submit'] },
  CORRECTION_REQUIRED: { buyer: ['unloading'], seller: ['loading', 'submit'] },
  PENDING_BUYER: { buyer: ['return', 'confirm-receipt'] },
  PENDING_SELLER: { seller: ['settle'] },
  AWAITING_FUNDS: { seller: ['settle'] },
};
function allowed(o, user) {
  return transitions[o.status]?.[user.role] ?? [];
}
export function view(db, o, user) {
  return {
    ...o,
    allowedActions: allowed(o, user),
    shortfallFen: o.status === 'AWAITING_FUNDS' ? gap(db, o) : 0,
  };
}
export function listOrders(db, user, q) {
  const buyer = user.role === 'buyer' ? user.subjectId : q.get('buyerId') || null;
  const seller = user.role === 'seller' ? user.subjectId : null;
  return db
    .prepare(
      'SELECT snapshot FROM trade_orders WHERE (? IS NULL OR buyer=?) AND (? IS NULL OR seller=?) ORDER BY rowid DESC',
    )
    .all(buyer, buyer, seller, seller)
    .map((row) => view(db, JSON.parse(row.snapshot), user));
}
export function createOrder(db, user, b) {
  roleOnly(user, 'buyer');
  const quote = quotes(db, user, b.deliveryAddressId).find((x) => x.quoteId === b.quoteId);
  check(
    quote && quote.deliveredFenPerTon === b.deliveredFenPerTon,
    '报价、线路或价格有变化，请重新查价。',
    409,
  );
  const estimatedFen = amount(quote.deliveredFenPerTon, b.plannedKg);
  const o = {
    ...quote,
    orderNo: number('LNG'),
    buyerId: user.subjectId,
    deliveryAddressId: b.deliveryAddressId,
    plannedKg: b.plannedKg,
    requiredArrivalAt: future(b.requiredArrivalAt),
    createdAt: new Date().toISOString(),
    status: 'PENDING_ACCEPTANCE',
    version: 1,
    revision: 0,
    evidence: [],
    history: [],
    events: [],
    reason: '',
    estimatedFen,
    reservedFen: estimatedFen,
    settlementFen: null,
    settlementKg: null,
    returnedEvidenceCount: null,
    loadedKg: null,
    unloadedKg: null,
  };
  delete o.active;
  db.prepare('INSERT INTO trade_orders VALUES (?,?,?,?)').run(
    o.orderNo,
    o.buyerId,
    o.sellerId,
    JSON.stringify(o),
  );
  reserve(db, o);
  return view(db, o, user);
}
export function act(db, user, id, verb, b) {
  const o = loadOrder(db, id, user);
  check(user.role !== 'ops', '运营只读。', 403);
  check(o.version === b.version && o.revision === b.revision, '订单已更新，请刷新后重试。', 409);
  check(allowed(o, user).includes(verb), '当前角色或订单状态不允许此操作。', 403);
  switch (verb) {
    case 'accept':
      o.status = 'ACCEPTED';
      break;
    case 'reject':
      o.reason = required(b.reason, 500);
      release(db, o, false);
      break;
    case 'dispatch':
      o.status = 'IN_TRANSIT';
      break;
    case 'unloading':
    case 'loading':
      upload(db, user, o, b, verb);
      break;
    case 'submit':
      submit(o, user);
      break;
    case 'return':
      o.status = 'CORRECTION_REQUIRED';
      o.reason = required(b.reason, 500);
      o.history.at(-1).reason = o.reason;
      o.history.at(-1).returnedAt = new Date().toISOString();
      o.returnedEvidenceCount = o.evidence.length;
      o.settlementKg = null;
      o.settlementFen = null;
      break;
    case 'confirm-receipt':
      o.status = 'PENDING_SELLER';
      o.history.at(-1).confirmedAt = new Date().toISOString();
      break;
    case 'settle':
      release(db, o, true);
      break;
  }
  o.events.push({
    verb,
    actor: user.displayName,
    revision: o.revision,
    status: o.status,
    createdAt: new Date().toISOString(),
  });
  saveOrder(db, o);
  return view(db, o, user);
}
