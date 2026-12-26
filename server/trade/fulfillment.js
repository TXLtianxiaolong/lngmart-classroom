import { adjustmentActions, applyAdjustment } from './adjustments.js';
import { amount, ensure, positive, requiredText } from './core.js';
import { bindEvidence } from './evidence.js';
import { freeze, held, restricted } from './finance-book.js';
import {
  confirmDelivery,
  confirmTermination,
  nonnegative,
  proposeTermination,
  returnTermination,
  validLoad,
} from './settlement.js';

const inProgress = [
  'FULFILLING',
  'BUYER_CONFIRM',
  'CORRECTING',
  'SELLER_CONFIRM',
  'ISSUE',
  'TERMINATION_CONFIRM',
];

function outstanding(order) {
  return order.issues?.filter((item) => !item.resolvedAt) ?? [];
}

function onlyReview(order) {
  return outstanding(order).every((item) => item.kind === 'review');
}

// 协商终止的原异常仍在历史中。仅核实错款时应保留已确认方案，不重走买家补冻。
function signedTermination(order) {
  return (
    order.previousStatus === 'TERMINATION_CONFIRM' &&
    order.termination &&
    !order.termination.returnedAt &&
    order.buyerConfirmation?.kind === 'termination' &&
    order.buyerConfirmation.version === order.termination.version
  );
}

function issueActions(order, role, paused) {
  const waiting = order.termination && !order.termination.returnedAt;
  const locked = signedTermination(order);
  const actions = [];
  if (waiting && !locked) {
    if (role === 'buyer') {
      if (!paused && !order.termination.duplicateFreight) actions.push('approve-termination');
      actions.push('return-termination');
    }
  } else {
    if (!paused && !order.resumeApprovals?.includes(role)) actions.push('agree-resume');
    if (role === 'seller' && !waiting) {
      // 争议中的磅单可先更正，不能迫使买家先接受错误重量才能继续协商。
      if (!paused && order.load && !onlyReview(order)) actions.push('load');
      actions.push('propose-termination');
    }
  }
  actions.push('report-issue');
  return actions;
}

export function workflowActions(ctx, order) {
  const { role, subjectId } = ctx.identity;
  if (!['buyer', 'seller'].includes(role) || order[role + 'Id'] !== subjectId) return [];
  if (['COMPLETED', 'TERMINATED'].includes(order.status)) return adjustmentActions(order, role);
  if (!inProgress.includes(order.status)) return [];
  const paused = restricted(ctx.db, order.buyerId);
  if (order.status === 'ISSUE') return issueActions(order, role, paused);
  if (paused) return ['report-issue'];
  const actions = [];
  if (role === 'seller') {
    if (order.status === 'FULFILLING') {
      if (order.progress === 'READY') actions.push('dispatch');
      if (order.progress === 'DISPATCHED') actions.push('fulfill');
      actions.push('load');
    }
    if (order.status === 'CORRECTING') actions.push('fulfill', 'load');
    if (order.status === 'SELLER_CONFIRM') actions.push('confirm');
    if (order.status === 'TERMINATION_CONFIRM') actions.push('confirm-termination');
  } else {
    if (order.status === 'FULFILLING' && order.progress === 'EXTRA') actions.push('approve-extra');
    if (order.status === 'BUYER_CONFIRM') actions.push('buyer-confirm', 'return-delivery');
  }
  actions.push('report-issue');
  return actions;
}

function enterIssue(ctx, order, details) {
  if (order.status !== 'ISSUE') order.previousStatus = order.status;
  order.status = 'ISSUE';
  order.resumeApprovals = [];
  // 新争议使正在核对的方案失效。单纯的到账核实保留交付、费用和签字版本。
  if (details.kind !== 'review') {
    if (order.termination && !order.termination.returnedAt) {
      order.termination.returnedAt = ctx.now;
      order.termination.returnReason = '出现新的异常，请重新协商费用。';
    }
    if (order.buyerConfirmation) {
      (order.confirmations ??= []).push(order.buyerConfirmation);
      delete order.buyerConfirmedAt;
      delete order.buyerConfirmation;
    }
  }
  (order.issues ??= []).push({ at: ctx.now, role: ctx.identity.role, ...details });
}

export function pauseForReview(ctx, order) {
  if (inProgress.includes(order.status)) {
    enterIssue(ctx, order, { kind: 'review', reason: '本单正在核实，请暂停履约。' });
  }
}

function reportIssue(ctx, order) {
  const { body } = ctx;
  const details = { kind: 'delivery', reason: requiredText(body.reason, '异常原因', 500) };
  if (body.deliveredKg !== undefined)
    details.deliveredKg = nonnegative(body.deliveredKg, '实交量（千克）');
  if (body.evidenceId) details.evidenceId = bindEvidence(ctx, order, 'issue');
  enterIssue(ctx, order, details);
}

function submitLoad(ctx, order) {
  const { body } = ctx;
  const loadedKg = positive(body.loadedKg, '装货净重（千克）');
  const settlementKg = positive(body.settlementKg, '结算量（千克）');
  ensure(
    loadedKg === settlementKg,
    400,
    'WEIGHT_MISMATCH',
    '按装结算，结算量须与装货磅单净重一致。',
  );
  const vehicleNo = requiredText(body.vehicleNo, '车牌号', 32);
  const tripNo = requiredText(body.tripNo, '车次', 50);
  const evidenceId = bindEvidence(ctx, order, 'load');
  if (order.load) (order.loads ??= []).push(order.load);
  order.load = {
    version: (order.load?.version ?? 0) + 1,
    vehicleNo,
    tripNo,
    evidenceId,
    at: ctx.now,
    loadedKg,
    settlementKg,
    payableFen: amount(order.priceFenPerTon, loadedKg),
  };
  if (order.dispatchedAt) {
    enterIssue(ctx, order, { kind: 'load', reason: '发车后装货依据发生变化，请双方复核。' });
  } else {
    if (order.status === 'ISSUE') order.resumeApprovals = [];
    order.progress = loadedKg > order.orderedKg ? 'EXTRA' : 'READY';
  }
}

function topUp(ctx, order) {
  const delta = Math.max(0, order.load.payableFen - held(ctx.db, order.id));
  freeze(ctx, order, delta, 'EXTRA_FREEZE');
  return delta;
}

function approveExtra(ctx, order) {
  const load = order.load;
  ensure(
    !order.dispatchedAt && load?.loadedKg > order.orderedKg && !load.approvedAt,
    409,
    'INVALID_STATE',
    '请重新核对本次装货磅单。',
  );
  load.extraFrozenFen = topUp(ctx, order);
  load.approvedAt = ctx.now;
  load.approvedVersion = load.version;
  load.approvedBy = ctx.identity.id;
  order.progress = 'READY';
}

function dispatch(ctx, order) {
  ensure(
    !order.dispatchedAt && validLoad(order) && held(ctx.db, order.id) >= order.load.payableFen,
    409,
    'DISPATCH_BLOCKED',
    '请先核对有效磅单、本单授权和冻结记录。',
  );
  order.progress = 'DISPATCHED';
  order.dispatchedAt = ctx.now;
  order.dispatchLoadVersion = order.load.version;
}

function submitDelivery(ctx, order) {
  const { body } = ctx;
  ensure(
    order.dispatchedAt && validLoad(order),
    409,
    'INVALID_STATE',
    '请核对发车记录和装货依据。',
  );
  const unloadedKg = positive(body.unloadedKg, '卸货净重（千克）');
  ensure(
    (body.settlementKg === undefined || body.settlementKg === order.load.loadedKg) &&
      (body.loadedKg === undefined || body.loadedKg === order.load.loadedKg),
    400,
    'WEIGHT_MISMATCH',
    '装货量与结算量须和本次装货磅单一致。',
  );
  const evidenceId = bindEvidence(ctx, order, 'unload');
  if (order.delivery) (order.deliveries ??= []).push(order.delivery);
  order.delivery = {
    version: (order.delivery?.version ?? 0) + 1,
    loadVersion: order.load.version,
    at: ctx.now,
    evidenceId,
    unloadedKg,
  };
  order.status = 'BUYER_CONFIRM';
}

function returnDelivery(ctx, order) {
  order.delivery.returnReason = requiredText(ctx.body.reason, '退回原因');
  order.delivery.returnedAt = ctx.now;
  order.status = 'CORRECTING';
}

function resume(ctx, order) {
  order.resumeApprovals.push(ctx.identity.role);
  const restoreTermination = signedTermination(order);
  const financialOnly = restoreTermination || onlyReview(order);
  // 已发车后按本版资料重新核实。买家的新增冻结与本次同意一起生效，不能倒填事前授权。
  if (ctx.identity.role === 'buyer' && order.dispatchedAt && !financialOnly) {
    if (!validLoad(order) || order.load.payableFen > held(ctx.db, order.id)) {
      order.load.resumedFrozenFen = topUp(ctx, order);
      order.load.reconfirmedAt = ctx.now;
      order.load.reconfirmedBy = ctx.identity.id;
    }
  }
  if (order.resumeApprovals.length < 2) return;
  if (order.dispatchedAt && !restoreTermination) {
    ensure(
      validLoad(order) && held(ctx.db, order.id) >= order.load.payableFen,
      409,
      'INVALID_BASIS',
      '请重新核实装货资料和本单授权。',
    );
  }
  for (const issue of outstanding(order)) issue.resolvedAt = ctx.now;
  if (financialOnly) {
    order.status = order.previousStatus;
  } else if (order.dispatchedAt && order.delivery?.loadVersion === order.load.version) {
    order.status = order.delivery.returnedAt ? 'CORRECTING' : 'BUYER_CONFIRM';
  } else {
    order.status = 'FULFILLING';
  }
  delete order.previousStatus;
}

export function applyWorkflow(ctx, order) {
  ensure(
    workflowActions(ctx, order).includes(ctx.action),
    409,
    'INVALID_STATE',
    '当前不能进行此操作，请刷新订单。',
  );
  switch (ctx.action) {
    case 'load':
      return submitLoad(ctx, order);
    case 'approve-extra':
      return approveExtra(ctx, order);
    case 'dispatch':
      return dispatch(ctx, order);
    case 'fulfill':
      return submitDelivery(ctx, order);
    case 'return-delivery':
      return returnDelivery(ctx, order);
    case 'report-issue':
      return reportIssue(ctx, order);
    case 'agree-resume':
      return resume(ctx, order);
    case 'buyer-confirm':
    case 'confirm':
      if (!confirmDelivery(ctx, order)) {
        enterIssue(ctx, order, {
          kind: 'coverage',
          reason: '装货授权或本单冻结不匹配，请重新核实后交割。',
        });
      }
      return;
    case 'propose-termination':
      return proposeTermination(ctx, order);
    case 'return-termination':
      return returnTermination(ctx, order);
    case 'approve-termination':
    case 'confirm-termination':
      return confirmTermination(ctx, order);
    default:
      return applyAdjustment(ctx, order);
  }
}
