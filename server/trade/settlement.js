import { amount, ensure, requiredText } from './core.js';
import { bindEvidence } from './evidence.js';
import { freeze, held, settle } from './finance-book.js';

export function nonnegative(value, label) {
  ensure(Number.isSafeInteger(value) && value >= 0, 400, 'INVALID_INPUT', label + '应为非负整数。');
  return value;
}

// 未发车的多装必须有本版授权。已发车才发现磅单错误时只能核实新资料，不能补写发车授权。
export function validLoad(order) {
  const { load, dispatchedAt, dispatchLoadVersion } = order;
  if (
    !load?.evidenceId ||
    !(load.loadedKg > 0) ||
    load.loadedKg !== load.settlementKg ||
    order.settlementBasis !== 'LOADED_WEIGHT' ||
    load.payableFen !== amount(order.priceFenPerTon, load.loadedKg)
  )
    return false;
  if (dispatchedAt && dispatchLoadVersion !== load.version) {
    return !!load.reconfirmedAt && load.reconfirmedAt >= dispatchedAt;
  }
  return (
    load.loadedKg <= order.orderedKg ||
    (load.approvedVersion === load.version &&
      !!load.approvedAt &&
      (!dispatchedAt || load.approvedAt <= dispatchedAt)) ||
    (!!dispatchedAt && load.reconfirmedAt >= dispatchedAt)
  );
}

function normalBasis(order) {
  const { delivery, load } = order;
  if (
    !order.dispatchedAt ||
    !validLoad(order) ||
    !delivery?.evidenceId ||
    !(delivery.unloadedKg > 0) ||
    delivery.returnedAt ||
    delivery.loadVersion !== load.version
  )
    return null;
  return {
    kind: 'normal',
    version: delivery.version,
    amountFen: amount(order.priceFenPerTon, load.loadedKg),
  };
}

function terminationBasis(order) {
  const plan = order.termination;
  if (!plan?.evidenceId || plan.returnedAt || plan.duplicateFreight) return null;
  const cargoFen = amount(order.priceFenPerTon, plan.billedKg);
  if (
    plan.cargoFen !== cargoFen ||
    plan.buyerFeeFen < 0 ||
    plan.payableFen !== cargoFen + plan.buyerFeeFen
  )
    return null;
  return { kind: 'termination', version: plan.version, amountFen: plan.payableFen };
}

// 运营核实时只能选取未作废的协商方案，或仅因错款暂停、资料完整的当前交货。
export function settlementBasis(order) {
  if (order.settlement) return null;
  if (order.status === 'ISSUE' || order.status === 'TERMINATION_CONFIRM') {
    if (order.termination && !order.termination.returnedAt) return terminationBasis(order);
    if (order.issues?.some((item) => !item.resolvedAt && item.kind !== 'review')) return null;
  }
  const stage = order.status === 'ISSUE' ? order.previousStatus : order.status;
  return ['BUYER_CONFIRM', 'SELLER_CONFIRM'].includes(stage) ? normalBasis(order) : null;
}

export function recordBuyerConfirmation(ctx, order, basis) {
  ensure(
    ctx.identity.role === 'buyer' && order.buyerId === ctx.identity.subjectId,
    403,
    'FORBIDDEN',
    '请由本单买家核实。',
  );
  if (order.buyerConfirmation) (order.confirmations ??= []).push(order.buyerConfirmation);
  order.buyerConfirmedAt = ctx.now;
  order.buyerConfirmation = {
    kind: basis.kind,
    version: basis.version,
    amountFen: basis.amountFen,
    actorId: ctx.identity.id,
    at: ctx.now,
  };
}

// 普通、协商和合并纠错共用同一项结算约束。资金由调用方在同一事务内办理。
export function recordSettlement(ctx, order, basis) {
  ensure(
    ctx.identity.role === 'seller' && order.sellerId === ctx.identity.subjectId,
    403,
    'FORBIDDEN',
    '请由本单卖家核实。',
  );
  const approval = order.buyerConfirmation;
  ensure(
    !order.settlement &&
      approval &&
      approval.kind === basis.kind &&
      approval.amountFen === basis.amountFen &&
      approval.version === basis.version,
    409,
    'STALE',
    '请重新核对买家确认的版本和金额。',
  );
  ctx.db
    .prepare(
      'INSERT INTO settlements(order_id,kind,basis_version,amount_fen,buyer_actor,buyer_confirmed_at,seller_actor,settled_at) VALUES (?,?,?,?,?,?,?,?)',
    )
    .run(
      order.id,
      basis.kind,
      basis.version,
      basis.amountFen,
      approval.actorId,
      approval.at,
      ctx.identity.id,
      ctx.now,
    );
  order.settlement = {
    kind: basis.kind,
    amountFen: basis.amountFen,
    version: basis.version,
    at: ctx.now,
    actorId: ctx.identity.id,
  };
  order.status = basis.kind === 'normal' ? 'COMPLETED' : 'TERMINATED';
}

export function confirmDelivery(ctx, order) {
  const basis = normalBasis(order);
  if (!basis || basis.amountFen > held(ctx.db, order.id)) return false;
  if (ctx.action === 'buyer-confirm') {
    recordBuyerConfirmation(ctx, order, basis);
    order.status = 'SELLER_CONFIRM';
  } else {
    recordSettlement(ctx, order, basis);
    settle(ctx, order, basis.amountFen);
  }
  return true;
}

export function proposeTermination(ctx, order) {
  const { body, now } = ctx;
  const deliveredKg = nonnegative(body.deliveredKg, '实交量（千克）');
  const billedKg = nonnegative(body.billedKg, '计费数量（千克）');
  const basis = requiredText(body.basis, '交付与计费依据', 500);
  const buyerFeeFen = nonnegative(body.buyerFeeFen, '买家另付费用（分）');
  const sellerFeeFen = nonnegative(body.sellerFeeFen, '卖家承担费用（分）');
  const feeReason =
    buyerFeeFen || sellerFeeFen ? requiredText(body.feeReason, '费用项目与归属') : '';
  const cargoFen = amount(order.priceFenPerTon, billedKg);
  const payableFen = nonnegative(cargoFen + buyerFeeFen, '买家应付（分）');
  ensure(
    (body.cargoFen === undefined || body.cargoFen === cargoFen) &&
      (body.payableFen === undefined || body.payableFen === payableFen),
    400,
    'INVALID_INPUT',
    '请按计费数量和订单价核算货款，剔除卖家承担的费用。',
  );
  // 可保留争议方案供退回核对，禁止把已含运费或卖家承担部分计入应付。
  const duplicateFreight =
    buyerFeeFen > 0 &&
    (body.feeType === 'freight' || /运费|运输费|配送费|freight/i.test(feeReason));
  if (order.termination) (order.terminations ??= []).push(order.termination);
  order.termination = {
    version: (order.termination?.version ?? 0) + 1,
    at: now,
    deliveredKg,
    billedKg,
    basis,
    cargoFen,
    buyerFeeFen,
    sellerFeeFen,
    feeReason,
    payableFen,
    duplicateFreight,
    evidenceId: bindEvidence(ctx, order, 'termination'),
  };
  order.resumeApprovals = [];
}

export function returnTermination(ctx, order) {
  order.termination.returnReason = requiredText(ctx.body.reason, '退回原因');
  order.termination.returnedAt = ctx.now;
}

export function confirmTermination(ctx, order) {
  const basis = terminationBasis(order);
  ensure(basis, 409, 'INVALID_PLAN', '请退回重核方案，避免重复收取到站价已含的运费。');
  if (ctx.action === 'approve-termination') {
    const delta = Math.max(0, basis.amountFen - held(ctx.db, order.id));
    freeze(ctx, order, delta, 'TERMINATION_FREEZE');
    order.termination.extraFrozenFen = delta;
    recordBuyerConfirmation(ctx, order, basis);
    order.status = 'TERMINATION_CONFIRM';
  } else {
    recordSettlement(ctx, order, basis);
    settle(ctx, order, basis.amountFen);
  }
}
