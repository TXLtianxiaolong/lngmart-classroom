import { randomUUID } from 'node:crypto';

// 交易模块共用底座助手（add-trading-foundation）。
// 金额一律整数分、重量一律整数千克；U3/U4 全部整数运算，杜绝浮点分歧。

export class TradingError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function safeKg(value, label) {
  if (!Number.isSafeInteger(value) || value < 0)
    throw new TradingError(422, 'INVALID_INPUT', label + '必须为非负安全整数千克。');
  return value;
}

function safeFen(value, label) {
  if (!Number.isSafeInteger(value) || value < 0)
    throw new TradingError(422, 'INVALID_INPUT', label + '必须为非负安全整数分。');
  return value;
}

function safeBp(value) {
  if (!Number.isSafeInteger(value) || value < 0)
    throw new TradingError(422, 'INVALID_INPUT', '允差必须为非负整数基点（1bp = 0.01%）。');
  return value;
}

function safeProduct(value, label) {
  if (!Number.isSafeInteger(value))
    throw new TradingError(422, 'INVALID_INPUT', label + '超出安全整数范围。');
  return value;
}

// U3：金额（分）= round(单价分/吨 × 数量 kg ÷ 1000)，四舍五入到分。
// 下单冻结与结算扣款必须同式；用整数商与余数实现，避免浮点。
export function moneyFen(unitPriceFenPerTon, quantityKg) {
  safeFen(unitPriceFenPerTon, '单价');
  safeKg(quantityKg, '数量');
  const product = safeProduct(unitPriceFenPerTon * quantityKg, '金额乘积');
  const remainder = product % 1000;
  return (product - remainder) / 1000 + (remainder >= 500 ? 1 : 0);
}

// U4 偏差判定：abs(实装−实收) × 10000 > tolerance_bp × 结算基准量 kg 即超差。
// 等于阈值视为偏差内。basisKg 按合同口径取实装或实收。
export function overTolerance(loadedKg, unloadedKg, basisKg, toleranceBp) {
  safeKg(loadedKg, '实装量');
  safeKg(unloadedKg, '实收量');
  safeKg(basisKg, '结算基准量');
  safeBp(toleranceBp);
  const difference = safeProduct(Math.abs(loadedKg - unloadedKg) * 10000, '偏差乘积');
  return difference > safeProduct(toleranceBp * basisKg, '允差乘积');
}

// U4 装货上限：实装 × 10000 ≤ 采购量 × (10000 + tolerance_bp)，恰好等于上限放行。
export function withinLoadCap(loadedKg, quantityKg, toleranceBp) {
  safeKg(loadedKg, '实装量');
  safeKg(quantityKg, '采购量');
  safeBp(toleranceBp);
  return (
    safeProduct(loadedKg * 10000, '实装乘积') <=
    safeProduct(quantityKg * (10000 + toleranceBp), '上限乘积')
  );
}

// §6.3 动作 × 角色 × 状态表。from === to 表示只记录数据/事件、不改状态。
// roles: 'vehicleParty' 表示配送=卖家、自提=买家。
const transitions = {
  create: { roles: ['buyer'], from: null, to: 'PENDING_ACCEPT', event: 'CREATE' },
  accept: { roles: ['seller'], from: 'PENDING_ACCEPT', to: 'ACCEPTED', event: 'ACCEPT' },
  reject: { roles: ['seller'], from: 'PENDING_ACCEPT', to: 'REJECTED', event: 'REJECT' },
  cancel: { roles: ['buyer'], from: 'PENDING_ACCEPT', to: 'CANCELLED', event: 'CANCEL' },
  'register-vehicle': {
    roles: 'vehicleParty',
    from: 'ACCEPTED',
    to: 'ACCEPTED',
    event: 'VEHICLE_REGISTERED',
  },
  'modify-vehicle': {
    roles: 'vehicleParty',
    from: 'ACCEPTED',
    to: 'ACCEPTED',
    event: 'VEHICLE_CHANGED',
  },
  dispatch: { roles: ['seller'], from: 'ACCEPTED', to: 'FULFILLING', event: 'DISPATCH' },
  load: { roles: ['seller'], from: 'FULFILLING', to: 'FULFILLING', event: 'LOAD' },
  unload: {
    roles: ['buyer'],
    from: 'FULFILLING',
    to: 'FULFILLING',
    event: 'UNLOAD',
    deliveryOnly: true,
  },
  'submit-fulfillment': {
    roles: ['seller'],
    from: 'FULFILLING',
    to: 'PENDING_BUYER_CONFIRM',
    event: 'FULFILLMENT_SUBMIT',
  },
  resubmit: {
    roles: ['seller'],
    from: 'PENDING_BUYER_CONFIRM',
    to: 'PENDING_BUYER_CONFIRM',
    event: 'FULFILLMENT_RESUBMIT',
  },
  'confirm-receipt': {
    roles: ['buyer'],
    from: 'PENDING_BUYER_CONFIRM',
    to: 'PENDING_SELLER_CONFIRM',
    event: 'CONFIRM_RECEIPT',
  },
  'proxy-confirm': {
    roles: ['ops'],
    from: 'PENDING_BUYER_CONFIRM',
    to: 'PENDING_SELLER_CONFIRM',
    event: 'PROXY_CONFIRM',
  },
  dispute: { roles: ['buyer'], from: 'PENDING_BUYER_CONFIRM', to: 'DISPUTED', event: 'DISPUTE' },
  'add-evidence': {
    roles: ['buyer', 'seller'],
    from: 'DISPUTED',
    to: 'DISPUTED',
    event: 'ADD_EVIDENCE',
  },
  resolve: { roles: ['ops'], from: 'DISPUTED', to: 'PENDING_BUYER_CONFIRM', event: 'RESOLVE' },
  'confirm-settlement': {
    roles: ['seller'],
    from: 'PENDING_SELLER_CONFIRM',
    to: 'COMPLETED',
    event: 'CONFIRM_SETTLEMENT',
  },
  'force-settle': {
    roles: ['ops'],
    from: 'PENDING_SELLER_CONFIRM',
    to: 'COMPLETED',
    event: 'FORCE_SETTLE',
  },
};

function pickupMode(order) {
  return order?.pickup_mode ?? order?.pickupMode;
}

function rolesFor(transition, order) {
  if (transition.roles !== 'vehicleParty') return transition.roles;
  return pickupMode(order) === 'SELF_PICKUP' ? ['buyer'] : ['seller'];
}

function invalidState(action) {
  return new TradingError(
    409,
    'INVALID_STATE',
    '当前状态不允许执行「' + action + '」。请刷新订单后重试。',
  );
}

// 仅放行 §6.3 表内迁移；表外动作/角色/状态一律 409 INVALID_STATE。
// 终态 COMPLETED / REJECTED / CANCELLED 没有任何出边，天然拒绝一切后续动作。
// order 传数据库行（含 status、pickup_mode）；create 时 order 可为 null。
// 返回 { action, event, fromStatus, toStatus }，event 为 order_events.action 大写名。
export function assertTransition(order, action, actorRole) {
  const transition = transitions[action];
  if (!transition) throw invalidState(action);
  if (!rolesFor(transition, order).includes(actorRole)) throw invalidState(action);
  if (transition.deliveryOnly && pickupMode(order) === 'SELF_PICKUP') throw invalidState(action);
  if ((order?.status ?? null) !== transition.from) throw invalidState(action);
  return { action, event: transition.event, fromStatus: transition.from, toStatus: transition.to };
}

// 状态类动作重放：已处于目标状态返回 replay=true（调用方回 200 当前订单），
// 否则按 assertTransition 正常校验或抛 409。仅对改变状态的动作生效；
// load/unload 等不改状态的动作不适用重放（版本化追加）。
export function transitionOrReplay(order, action, actorRole) {
  try {
    return { ...assertTransition(order, action, actorRole), replay: false };
  } catch (error) {
    const transition = transitions[action];
    if (
      error instanceof TradingError &&
      error.code === 'INVALID_STATE' &&
      transition &&
      transition.from !== transition.to &&
      order &&
      order.status === transition.to &&
      rolesFor(transition, order).includes(actorRole)
    )
      return {
        action,
        event: transition.event,
        fromStatus: transition.from,
        toStatus: transition.to,
        replay: true,
      };
    throw error;
  }
}

// 每次迁移与关键数据提交统一写 order_events。detail 可含 fulfillmentVersion 等数据版本引用。
// 必须在调用方的 BEGIN IMMEDIATE 事务内执行。返回事件 id。
export function appendOrderEvent(
  db,
  { orderId, actorId, actorRole, action, fromStatus = null, toStatus = null, detail = null },
) {
  const id = randomUUID();
  db.prepare(
    `
    INSERT INTO order_events
      (id, order_id, actor_id, actor_role, action, from_status, to_status, detail_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `,
  ).run(
    id,
    orderId,
    actorId,
    actorRole,
    action,
    fromStatus,
    toStatus,
    detail == null ? null : JSON.stringify(detail),
    new Date().toISOString(),
  );
  return id;
}

// 载荷规范化比较：键排序后序列化，undefined 与 null 等价。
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
  return JSON.stringify(value) ?? 'null';
}

// 幂等语义（键命中时）：先校验归属（非本主体 404）→ 载荷不一致 409 IDEMPOTENCY_CONFLICT
// → 一致返回首次结果 200。existing 为 null/undefined 表示键未命中，返回 null 由调用方首次创建。
// existing 形如 { payload: 首次关键载荷, result: 首次响应体 }；
// 命中且一致时返回 { status: 200, body: existing.result }。
export function idempotentReply(existing, payload, ownerMatch) {
  if (existing == null) return null;
  if (!ownerMatch)
    throw new TradingError(404, 'NOT_FOUND', '记录不存在或当前身份无权访问。请刷新后重试。');
  if (canonical(existing.payload) !== canonical(payload))
    throw new TradingError(
      409,
      'IDEMPOTENCY_CONFLICT',
      '该幂等键已提交过不同内容，请核对首次提交结果。',
    );
  return { status: 200, body: existing.result };
}

// 关联写入统一事务：BEGIN IMMEDIATE 拿写锁，异常整体回滚。
// fn 内完成校验 + 写入 + 事件；返回值原样透出（如 { status, body }）。
export function writeTransaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
