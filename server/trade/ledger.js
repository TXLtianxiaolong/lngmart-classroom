import { amount } from './core.js';
import { entryQuery, held, money, opsRoute } from './finance-book.js';
import { getReview, opsReview } from './finance-review-data.js';
import { getOrder } from './store.js';

function ledger({ db, query }) {
  const buyer = query.get('buyerId')?.trim() || null;
  const payment = query.get('paymentNo')?.trim() || null;
  const order = query.get('orderId')?.trim() || null;
  const adjustment = query.get('adjustmentId')?.trim() || null;
  // 合并办理后，反查原订单时保留原到账。未核实前不猜测资金来源。
  const entries = db
    .prepare(
      entryQuery +
        `
    WHERE (? IS NULL OR e.buyer_id = ?)
      AND (? IS NULL OR e.payment_no = ?)
      AND (? IS NULL OR e.order_id = ? OR (e.type = 'DEPOSIT' AND e.payment_no IN (
        SELECT payment_no FROM ledger_entries WHERE order_id = ? AND type = 'REVERSE'
      )))
      AND (? IS NULL OR e.adjustment_id = ?)
    ORDER BY e.id DESC`,
    )
    .all(buyer, buyer, payment, payment, order, order, order, adjustment, adjustment);
  return { entries };
}

function paymentFacts(db, order) {
  const entries = db
    .prepare(entryQuery + ' WHERE e.order_id=? AND e.buyer_id=? ORDER BY e.id')
    .all(order.id, order.buyerId);
  const sum = (type) =>
    entries.filter((e) => e.type === type).reduce((total, e) => money(total + e.amountFen), 0);
  const debitedFen = 0 - sum('DEBIT');
  // 每次退补都从当时的累计实付扣减，避免先累加历次补扣再抵消退款时超界。
  const paidFen = entries
    .filter((entry) => ['ADJUSTMENT', 'REFUND'].includes(entry.type))
    .reduce((total, entry) => money(total - entry.totalDeltaFen), debitedFen);
  const reviewId = entries.find((e) => e.reviewId)?.reviewId;
  return {
    entries,
    review: reviewId ? opsReview(db, getReview(db, reviewId)) : null,
    initialFen: sum('FREEZE'),
    extraFen: sum('EXTRA_FREEZE'),
    terminationExtraFen: sum('TERMINATION_FREEZE'),
    releasedFen: 0 - sum('RELEASE'),
    heldFen: held(db, order.id),
    debitCount: entries.filter((e) => e.type === 'DEBIT').length,
    debitedFen,
    paidFen,
  };
}

function feeBreakdown(plan) {
  if (!plan || plan.returnedAt) return null;
  const { version, billedKg, deliveredKg, basis, cargoFen, buyerFeeFen, sellerFeeFen, feeReason } =
    plan;
  return { version, billedKg, deliveredKg, basis, cargoFen, buyerFeeFen, sellerFeeFen, feeReason };
}

function dispatchChecks(order, dispatchLoad, entries, differences) {
  if (!order.dispatchedAt) return;
  if (!dispatchLoad) {
    differences.push('无法核对发车时的装货版本');
    return;
  }
  if (dispatchLoad.loadedKg <= order.orderedKg) return;
  if (
    !dispatchLoad.approvedAt ||
    dispatchLoad.approvedAt > order.dispatchedAt ||
    dispatchLoad.approvedVersion !== dispatchLoad.version
  )
    differences.push('多装授权版本或时间不符');
  const before = entries
    .filter((e) => ['FREEZE', 'EXTRA_FREEZE'].includes(e.type) && e.createdAt <= order.dispatchedAt)
    .reduce((total, e) => total + e.amountFen, 0);
  if (before < amount(order.priceFenPerTon, dispatchLoad.loadedKg))
    differences.push('发车前未足额冻结');
}

// 从已确认的计量版本或费用明细独立复算。扣款和调整均不作为应付依据。
function expected(order, plan, differences) {
  const { settlement, delivery, load, priceFenPerTon } = order;
  if (order.status === 'TERMINATED') {
    if (!plan) {
      differences.push('缺少双方确认的终止方案');
      return null;
    }
    const cargo = amount(priceFenPerTon, plan.billedKg);
    if (
      plan.cargoFen !== cargo ||
      plan.version !== settlement?.version ||
      order.termination.duplicateFreight
    ) {
      differences.push('终止费用或确认版本不符');
    }
    return money(cargo + plan.buyerFeeFen);
  }
  if (order.status === 'COMPLETED') {
    if (
      order.settlementBasis !== 'LOADED_WEIGHT' ||
      !load ||
      delivery?.loadVersion !== load?.version ||
      delivery?.version !== settlement?.version ||
      delivery?.returnedAt ||
      !order.dispatchedAt ||
      !(delivery?.at >= order.dispatchedAt && delivery.at <= order.buyerConfirmedAt) ||
      load?.loadedKg !== load?.settlementKg
    )
      differences.push('装卸量、计量依据、交货版本或时间不符');
    return load ? amount(priceFenPerTon, load.loadedKg) : null;
  }
  if (['EXPIRED', 'CANCELLED', 'REJECTED'].includes(order.status)) return 0;
  if (plan) return money(amount(priceFenPerTon, plan.billedKg) + plan.buyerFeeFen);
  return load ? amount(priceFenPerTon, load.loadedKg) : null;
}

function checkSettlement(db, order, expectedFen, differences) {
  const record = db.prepare('SELECT * FROM settlements WHERE order_id = ?').get(order.id);
  const buyer = order.buyerConfirmation;
  const seller = order.settlement;
  const kind = order.status === 'COMPLETED' ? 'normal' : 'termination';
  if (
    !record ||
    !buyer ||
    !seller ||
    record.kind !== kind ||
    buyer.kind !== kind ||
    seller.kind !== kind ||
    buyer.version !== record.basis_version ||
    seller.version !== buyer.version ||
    record.amount_fen !== expectedFen ||
    buyer.amountFen !== expectedFen ||
    seller.amountFen !== expectedFen ||
    record.buyer_actor !== buyer.actorId ||
    record.seller_actor !== seller.actorId ||
    record.buyer_confirmed_at !== buyer.at ||
    record.settled_at !== seller.at ||
    buyer.at > seller.at
  ) {
    differences.push('双方确认记录、版本或应付金额不符');
  }
}

function summary({ db, params }) {
  const order = getOrder(db, params[0]);
  const { entries, ...facts } = paymentFacts(db, order);
  const { load, delivery, settlement } = order;
  const plan = feeBreakdown(order.termination);
  const settled = ['COMPLETED', 'TERMINATED'].includes(order.status);
  const finished = settled || ['EXPIRED', 'CANCELLED', 'REJECTED'].includes(order.status);
  const differences = [];
  const expectedFen = expected(order, plan, differences);
  const differenceFen = finished && expectedFen !== null ? facts.debitedFen - expectedFen : null;
  const initial = amount(order.priceFenPerTon, order.orderedKg);
  if (facts.initialFen !== initial || order.estimatedFen !== initial)
    differences.push('首次冻结与采购量不符');
  if (
    facts.initialFen + facts.extraFen + facts.terminationExtraFen - facts.releasedFen !==
      facts.heldFen ||
    (finished && facts.heldFen !== 0)
  )
    differences.push('本单冻结与解冻记录不符');
  const dispatchLoad = [...(order.loads ?? []), load].find(
    (item) => item?.version === order.dispatchLoadVersion,
  );
  dispatchChecks(order, dispatchLoad, entries, differences);
  if (settled) checkSettlement(db, order, expectedFen, differences);
  if (differenceFen) differences.push(differenceFen > 0 ? '原始扣款多扣' : '原始扣款少扣');
  if (facts.debitCount !== (settled && expectedFen > 0 ? 1 : 0))
    differences.push('原始扣款次数不符');
  const adjustments = (order.adjustments ?? []).map(
    ({ id, status, version, deltaFen, correctFen, settledAt }) => {
      const paid = entries.filter((item) => item.adjustmentId === id);
      if (
        paid.length !== (status === 'DONE' && deltaFen !== 0 ? 1 : 0) ||
        (paid.length && paid[0].totalDeltaFen !== -deltaFen)
      )
        differences.push('调整单 ' + id + ' 的退补流水不符');
      return { id, status, version, deltaFen, correctFen, settledAt };
    },
  );

  return {
    orderId: order.id,
    buyerName: order.buyerName,
    sellerName: order.sellerName,
    status: order.status,
    progress: order.progress,
    settlementBasis: order.settlementBasis,
    priceFenPerTon: order.priceFenPerTon,
    orderedKg: order.orderedKg,
    loadedKg: load?.loadedKg,
    unloadedKg: delivery?.unloadedKg ?? plan?.deliveredKg,
    settlementKg: plan?.billedKg ?? load?.settlementKg,
    loadVersion: load?.version,
    dispatchLoadVersion: order.dispatchLoadVersion,
    approvedAt: dispatchLoad?.approvedAt ?? load?.approvedAt,
    dispatchedAt: order.dispatchedAt,
    deliveredAt: delivery?.at,
    buyerConfirmedAt: order.buyerConfirmedAt,
    sellerConfirmedAt: settlement?.at,
    kind: settlement?.kind ?? null,
    termination: plan,
    adjustments,
    ...facts,
    expectedFen,
    differenceFen,
    differences,
    result: differences.length ? 'MISMATCH' : finished ? 'MATCH' : 'PENDING',
  };
}

export const routes = [
  opsRoute('GET', /^\/ledger$/, ledger),
  opsRoute('GET', /^\/settlements\/([a-zA-Z0-9_-]+)\/summary$/, summary),
];
