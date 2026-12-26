import { HttpError, conflict, invalid, notFound, stateConflict } from '../errors.js';
import {
  amountFenFor,
  formatTons,
  hasControlChars,
  parsePositiveInteger,
  requireBoolean,
  requireObject,
  requireText,
  roundPercent,
} from '../validation.js';
import { insertLedgerEntry, insertOrderEvent, parseJson, requireRole } from './db.js';
import { requireOrderAccess } from './orders.js';
import { buildOrderDetail, buildTripView } from './views.js';

function loadLatestVersion(db, order) {
  if (!order.latest_version) return null;
  return db
    .prepare('SELECT * FROM delivery_versions WHERE order_id = ? AND version = ?')
    .get(order.id, order.latest_version);
}

function assertTripComplete(db, order, trip, loadTickets, unloadTickets) {
  const seq = trip.seq;
  const selfPickup = order.pickup_type === 'SELF_PICKUP';
  const fail = (message, step) => stateConflict(message, { tripSeq: seq, step });

  if (trip.report_status !== 'VERIFIED') {
    throw fail(`车次 ${seq} 报备尚未生效，请先完成报备${selfPickup ? '核验' : ''}。`, 'REPORT');
  }
  if (!trip.loaded_at || !trip.loaded_weight_kg || trip.loaded_weight_kg <= 0) {
    throw fail(`车次 ${seq} 尚未完成装货登记。`, 'LOAD');
  }
  if (loadTickets.length < 1) throw fail(`车次 ${seq} 缺少装货凭证。`, 'LOAD_TICKET');
  if (!trip.seal_at || !trip.seal_no) throw fail(`车次 ${seq} 尚未完成加铅封。`, 'SEAL');
  if (!trip.seal_photo_id) throw fail(`车次 ${seq} 缺少铅封照片。`, 'SEAL_PHOTO');
  const sealPhoto = db
    .prepare('SELECT id, order_id, trip_id, purpose FROM attachments WHERE id = ?')
    .get(trip.seal_photo_id);
  if (
    !sealPhoto ||
    sealPhoto.order_id !== order.id ||
    sealPhoto.trip_id !== trip.id ||
    sealPhoto.purpose !== 'SEAL'
  ) {
    throw fail(`车次 ${seq} 铅封照片无效，请重新上传。`, 'SEAL_PHOTO');
  }
  if (selfPickup) {
    if (
      trip.unloaded_weight_kg !== null ||
      trip.unloaded_at !== null ||
      trip.arrived_at !== null ||
      trip.seal_check_result !== null ||
      unloadTickets.length > 0
    ) {
      throw fail(`车次 ${seq} 为自提车次，不应包含在途、验封或卸货记录。`, 'SELF_PICKUP');
    }
    return;
  }
  const events = db
    .prepare('SELECT type FROM transit_events WHERE trip_id = ? ORDER BY id')
    .all(trip.id);
  if (!events.some((event) => event.type === 'DEPART')) {
    throw fail(`车次 ${seq} 尚未登记发车节点。`, 'TRANSIT_DEPART');
  }
  if (!trip.arrived_at || !events.some((event) => event.type === 'ARRIVE')) {
    throw fail(`车次 ${seq} 尚未登记到达节点。`, 'TRANSIT_ARRIVE');
  }
  if (!trip.seal_check_result || !trip.seal_checked_at) {
    throw fail(`车次 ${seq} 尚未完成验封。`, 'SEAL_CHECK');
  }
  if (trip.seal_check_result === 'ABNORMAL') {
    if (!trip.seal_check_note || !trip.seal_check_note.trim()) {
      throw fail(`车次 ${seq} 铅封异常缺少异常说明。`, 'SEAL_CHECK_NOTE');
    }
    const photos = db
      .prepare(
        `
      SELECT a.id, a.order_id, a.trip_id, a.purpose FROM trip_seal_check_photos p
        JOIN attachments a ON a.id = p.attachment_id
       WHERE p.trip_id = ?
    `,
      )
      .all(trip.id)
      .filter(
        (photo) =>
          photo.order_id === order.id &&
          photo.trip_id === trip.id &&
          photo.purpose === 'UNSEAL_EXCEPTION',
      );
    if (photos.length < 1 || photos.length > 3) {
      throw fail(`车次 ${seq} 铅封异常需上传 1 至 3 张异常照片。`, 'SEAL_CHECK_PHOTOS');
    }
  } else if (trip.seal_check_result === 'NORMAL' && trip.seal_check_note) {
    throw fail(`车次 ${seq} 验封正常时不应填写异常说明。`, 'SEAL_CHECK_NOTE');
  }
  if (!trip.unloaded_at || !trip.unloaded_weight_kg || trip.unloaded_weight_kg <= 0) {
    throw fail(`车次 ${seq} 尚未完成卸货登记。`, 'UNLOAD');
  }
  if (unloadTickets.length < 1) throw fail(`车次 ${seq} 缺少卸货凭证。`, 'UNLOAD_TICKET');
}

function assertNoDuplicateTickets(db, order) {
  const duplicates = db
    .prepare(
      `
    SELECT type, ticket_no_normalized, COUNT(*) AS total, GROUP_CONCAT(trip_id) AS trip_ids
      FROM tickets WHERE order_id = ?
     GROUP BY type, ticket_no_normalized HAVING COUNT(*) > 1
  `,
    )
    .all(order.id);
  if (duplicates.length > 0) {
    const first = duplicates[0];
    throw new HttpError(
      409,
      'DUPLICATE_TICKET',
      `凭证编号「${first.ticket_no_normalized}」在同一订单内重复使用，请先修正。`,
      { type: first.type, ticketNo: first.ticket_no_normalized },
    );
  }
}

export function submitDelivery(ctx) {
  const { db, identity, params, body, nowIso } = ctx;
  const order = requireOrderAccess(db, params.orderNo, identity, ['seller']);
  const data = requireObject(body, ['diffNote'], '提交交割资料');
  let diffNoteInput = null;
  if (data.diffNote !== undefined && data.diffNote !== null) {
    if (typeof data.diffNote !== 'string') throw invalid('差异说明不能超过 500 个字符。');
    const trimmed = data.diffNote.trim();
    if (trimmed.length > 500 || hasControlChars(trimmed)) {
      throw invalid('差异说明不能超过 500 个字符。');
    }
    diffNoteInput = trimmed || null;
  }
  if (order.status !== 'IN_DELIVERY') {
    if (order.status === 'CLOSED') {
      const label = order.close_reason === 'OPS_CLOSE' ? '运营关闭' : '接单超时';
      throw stateConflict(`订单已关闭（${label}），不能提交交割资料。`, {
        status: order.status,
        closeReason: order.close_reason,
      });
    }
    if (order.status === 'COMPLETED') throw stateConflict('订单已完成，不能提交交割资料。');
    if (order.status === 'PENDING_BUYER_CONFIRM' || order.status === 'PENDING_SELLER_CONFIRM') {
      throw stateConflict('交割资料已提交，不能重复提交。', { status: order.status });
    }
    throw stateConflict('只有履约中的订单可以提交交割资料。', { status: order.status });
  }
  const trips = db.prepare('SELECT * FROM trips WHERE order_id = ? ORDER BY seq, id').all(order.id);
  if (trips.length === 0) {
    throw stateConflict('订单还没有任何车次，不能提交交割资料。', { step: 'TRIPS' });
  }
  const tickets = db.prepare('SELECT * FROM tickets WHERE order_id = ? ORDER BY id').all(order.id);
  const loadByTrip = new Map();
  const unloadByTrip = new Map();
  for (const ticket of tickets) {
    const bucket = ticket.type === 'LOAD' ? loadByTrip : unloadByTrip;
    if (!bucket.has(ticket.trip_id)) bucket.set(ticket.trip_id, []);
    bucket.get(ticket.trip_id).push(ticket);
  }
  for (const trip of trips) {
    assertTripComplete(
      db,
      order,
      trip,
      loadByTrip.get(trip.id) ?? [],
      unloadByTrip.get(trip.id) ?? [],
    );
  }
  assertNoDuplicateTickets(db, order);

  const selfPickup = order.pickup_type === 'SELF_PICKUP';
  const purchaseKg = order.purchase_kg;
  const failQuantity = (message, details) => {
    throw stateConflict(message, details);
  };
  let loadedTotalKg = 0;
  let unloadedTotalKg = 0;
  for (const trip of trips) {
    if (trip.loaded_weight_kg > purchaseKg) {
      failQuantity(
        `车次 ${trip.seq} 装货量 ${formatTons(trip.loaded_weight_kg)} 吨超过采购吨数 ${formatTons(purchaseKg)} 吨，请核对磅单；不支持超量补款。`,
        { tripSeq: trip.seq, field: 'loadedWeightKg', valueKg: trip.loaded_weight_kg, purchaseKg },
      );
    }
    if (selfPickup) continue;
    if (trip.unloaded_weight_kg > purchaseKg) {
      failQuantity(
        `车次 ${trip.seq} 卸货量 ${formatTons(trip.unloaded_weight_kg)} 吨超过采购吨数 ${formatTons(purchaseKg)} 吨，请核对磅单；不支持超量补款。`,
        {
          tripSeq: trip.seq,
          field: 'unloadedWeightKg',
          valueKg: trip.unloaded_weight_kg,
          purchaseKg,
        },
      );
    }
  }
  loadedTotalKg = trips.reduce((sum, trip) => sum + trip.loaded_weight_kg, 0);
  unloadedTotalKg = selfPickup ? 0 : trips.reduce((sum, trip) => sum + trip.unloaded_weight_kg, 0);
  if (!Number.isSafeInteger(loadedTotalKg) || !Number.isSafeInteger(unloadedTotalKg)) {
    throw invalid('汇总重量超出可计算范围，请核对磅单。');
  }
  if (loadedTotalKg > purchaseKg) {
    failQuantity(
      `汇总装货量 ${formatTons(loadedTotalKg)} 吨超过采购吨数 ${formatTons(purchaseKg)} 吨，请核对磅单；不支持超量补款。`,
      { field: 'loadedTotalKg', valueKg: loadedTotalKg, purchaseKg },
    );
  }
  if (!selfPickup && unloadedTotalKg > purchaseKg) {
    failQuantity(
      `汇总卸货量 ${formatTons(unloadedTotalKg)} 吨超过采购吨数 ${formatTons(purchaseKg)} 吨，请核对磅单；不支持超量补款。`,
      { field: 'unloadedTotalKg', valueKg: unloadedTotalKg, purchaseKg },
    );
  }
  if (!['LOADED_WEIGHT', 'UNLOADED_WEIGHT'].includes(order.settlement_basis)) {
    throw stateConflict('合同未约定计量方式，不能提交交割资料。');
  }
  const settlementKg =
    order.settlement_basis === 'UNLOADED_WEIGHT' ? unloadedTotalKg : loadedTotalKg;
  if (settlementKg <= 0) throw stateConflict('结算量必须大于 0，请核对各车次磅单。');
  if (settlementKg > purchaseKg) {
    failQuantity(
      `结算量 ${formatTons(settlementKg)} 吨超过采购吨数 ${formatTons(purchaseKg)} 吨，请核对磅单。`,
      { field: 'settlementKg', valueKg: settlementKg, purchaseKg },
    );
  }
  const settlementFen = amountFenFor(settlementKg, order.unit_price_fen_per_ton, '结算金额');

  let tripDiffRates = [];
  let orderDiffRate = null;
  let overTolerance = false;
  if (!selfPickup) {
    tripDiffRates = trips.map((trip) => {
      const diffKg = Math.abs(trip.loaded_weight_kg - trip.unloaded_weight_kg);
      const over = diffKg * 1000 > trip.loaded_weight_kg * 5;
      const rate = diffKg / trip.loaded_weight_kg;
      return {
        tripId: trip.id,
        seq: trip.seq,
        loadedWeightKg: trip.loaded_weight_kg,
        unloadedWeightKg: trip.unloaded_weight_kg,
        diffKg,
        diffRate: rate,
        diffRatePercent: roundPercent(rate),
        overTolerance: over,
      };
    });
    const orderDiffKg = Math.abs(loadedTotalKg - unloadedTotalKg);
    orderDiffRate = orderDiffKg / loadedTotalKg;
    const orderOver = orderDiffKg * 1000 > loadedTotalKg * 5;
    overTolerance = orderOver || tripDiffRates.some((trip) => trip.overTolerance);
  }
  let diffNote = null;
  if (overTolerance) {
    if (!diffNoteInput) {
      throw invalid('本单存在超差，请填写 1 至 500 个字符的差异说明。', {
        overTolerance: true,
        orderDiffRate,
        orderDiffRatePercent: roundPercent(orderDiffRate),
        tripDiffRates,
      });
    }
    diffNote = diffNoteInput;
  }
  const hasSealIssue = !selfPickup && trips.some((trip) => trip.seal_check_result === 'ABNORMAL');
  const version = order.latest_version + 1;
  const tripViews = trips.map((trip) => buildTripView(db, trip));
  const snapshot = {
    orderNo: order.order_no,
    version,
    pickupType: order.pickup_type,
    settlementBasis: order.settlement_basis,
    unitPriceFenPerTon: order.unit_price_fen_per_ton,
    purchaseKg: order.purchase_kg,
    estimatedFen: order.estimated_fen,
    loadedTotalKg,
    unloadedTotalKg,
    settlementKg,
    settlementFen,
    tripDiffRates,
    orderDiffRate,
    overTolerance,
    diffNote,
    hasSealIssue,
    trips: tripViews,
  };
  db.prepare(
    `
    INSERT INTO delivery_versions (
      order_id, version, loaded_total_kg, unloaded_total_kg, settlement_kg, settlement_fen,
      trip_diff_rates_json, order_diff_rate, over_tolerance, diff_note, has_seal_issue,
      snapshot_json, submitted_by, submitted_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `,
  ).run(
    order.id,
    version,
    loadedTotalKg,
    unloadedTotalKg,
    settlementKg,
    settlementFen,
    JSON.stringify(tripDiffRates),
    orderDiffRate,
    overTolerance ? 1 : 0,
    diffNote,
    hasSealIssue ? 1 : 0,
    JSON.stringify(snapshot),
    identity.id,
    nowIso,
  );
  const updated = db
    .prepare(
      `
    UPDATE orders
       SET status = 'PENDING_BUYER_CONFIRM', latest_version = ?, buyer_confirmed_version = NULL,
           submitted_at = ?, updated_at = ?
     WHERE id = ? AND status = 'IN_DELIVERY'
  `,
    )
    .run(version, nowIso, nowIso, order.id);
  if (updated.changes !== 1) throw stateConflict('订单状态已变化，请刷新后重试。');
  insertOrderEvent(db, order.id, {
    type: 'SUBMITTED',
    actorId: identity.id,
    actorRole: identity.role,
    detail: { version, settlementKg, settlementFen, overTolerance, hasSealIssue },
    nowIso,
  });
  const fresh = db.prepare('SELECT * FROM orders WHERE id = ?').get(order.id);
  return { status: 200, body: { order: buildOrderDetail(db, fresh, 'seller') } };
}

function requireBuyerPendingOrder(ctx, actionLabel) {
  const { db, identity, params } = ctx;
  const order = requireOrderAccess(db, params.orderNo, identity, ['buyer']);
  if (order.status !== 'PENDING_BUYER_CONFIRM') {
    if (order.status === 'CLOSED') {
      const label = order.close_reason === 'OPS_CLOSE' ? '运营关闭' : '接单超时';
      throw stateConflict(`订单已关闭（${label}），不能${actionLabel}。`, {
        status: order.status,
        closeReason: order.close_reason,
      });
    }
    if (order.status === 'COMPLETED') throw stateConflict(`订单已完成，不能${actionLabel}。`);
    throw stateConflict(`当前订单状态不能${actionLabel}。`, { status: order.status });
  }
  return order;
}

function assertCurrentVersion(order, version) {
  if (version !== order.latest_version) {
    throw new HttpError(
      409,
      'STALE_VERSION',
      `订单交割版本已更新为 v${order.latest_version}，请刷新后重新核对。`,
      { latestVersion: order.latest_version },
    );
  }
}

export function buyerConfirm(ctx) {
  const { db, identity, body, nowIso } = ctx;
  requireRole(identity, 'buyer', '仅买家可以确认收货。');
  const order = requireBuyerPendingOrder(ctx, '确认收货');
  const data = requireObject(body, ['version', 'acknowledged'], '确认收货');
  const version = parsePositiveInteger(data.version, '交割版本号');
  let acknowledged = false;
  if (data.acknowledged !== undefined)
    acknowledged = requireBoolean(data.acknowledged, '已阅知勾选');
  assertCurrentVersion(order, version);
  const versionRow = loadLatestVersion(db, order);
  if (!versionRow || versionRow.version !== version) {
    throw stateConflict('交割版本不存在，请刷新后重试。', { latestVersion: order.latest_version });
  }
  const needsAck = versionRow.over_tolerance === 1 || versionRow.has_seal_issue === 1;
  if (needsAck && acknowledged !== true) {
    throw new HttpError(409, 'ACK_REQUIRED', '本单存在超差或铅封异常，请勾选已阅知后再确认收货。', {
      version,
      overTolerance: !!versionRow.over_tolerance,
      hasSealIssue: !!versionRow.has_seal_issue,
    });
  }
  const updated = db
    .prepare(
      `
    UPDATE orders
       SET status = 'PENDING_SELLER_CONFIRM', buyer_confirmed_version = ?, buyer_confirmed_at = ?,
           updated_at = ?
     WHERE id = ? AND status = 'PENDING_BUYER_CONFIRM' AND latest_version = ?
  `,
    )
    .run(version, nowIso, nowIso, order.id, version);
  if (updated.changes !== 1) {
    throw new HttpError(409, 'STALE_VERSION', '订单交割版本已更新，请刷新后重新核对。', {
      latestVersion: order.latest_version,
    });
  }
  insertOrderEvent(db, order.id, {
    type: 'BUYER_CONFIRMED',
    actorId: identity.id,
    actorRole: identity.role,
    detail: {
      version,
      acknowledged: acknowledged === true,
      overTolerance: !!versionRow.over_tolerance,
      hasSealIssue: !!versionRow.has_seal_issue,
    },
    nowIso,
  });
  const fresh = db.prepare('SELECT * FROM orders WHERE id = ?').get(order.id);
  return { status: 200, body: { order: buildOrderDetail(db, fresh, 'buyer') } };
}

export function buyerReturn(ctx) {
  const { db, identity, body, nowIso } = ctx;
  requireRole(identity, 'buyer', '仅买家可以退回交割资料。');
  const order = requireBuyerPendingOrder(ctx, '退回交割资料');
  const data = requireObject(body, ['version', 'reason'], '退回交割资料');
  const version = parsePositiveInteger(data.version, '交割版本号');
  const reason = requireText(data.reason, '退回原因', { min: 1, max: 300 });
  assertCurrentVersion(order, version);
  if (order.return_used === 1) {
    throw new HttpError(409, 'RETURN_USED', '每张订单仅可退回一次，退回机会已使用。');
  }
  const versionRow = loadLatestVersion(db, order);
  if (!versionRow || versionRow.version !== version) {
    throw stateConflict('交割版本不存在，请刷新后重试。', { latestVersion: order.latest_version });
  }
  const snapshot = {
    version: versionRow.version,
    loadedTotalKg: versionRow.loaded_total_kg,
    unloadedTotalKg: versionRow.unloaded_total_kg,
    settlementKg: versionRow.settlement_kg,
    settlementFen: versionRow.settlement_fen,
    tripDiffRates: parseJson(versionRow.trip_diff_rates_json, []),
    orderDiffRate: versionRow.order_diff_rate,
    overTolerance: !!versionRow.over_tolerance,
    diffNote: versionRow.diff_note,
    hasSealIssue: !!versionRow.has_seal_issue,
    unitPriceFenPerTon: order.unit_price_fen_per_ton,
    purchaseKg: order.purchase_kg,
    estimatedFen: order.estimated_fen,
    submittedBy: versionRow.submitted_by,
    submittedAt: versionRow.submitted_at,
  };
  db.prepare(
    `
    INSERT INTO return_records (order_id, reason, version_number, snapshot_json, operator_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `,
  ).run(order.id, reason, version, JSON.stringify(snapshot), identity.id, nowIso);
  const updated = db
    .prepare(
      `
    UPDATE orders
       SET status = 'IN_DELIVERY', return_used = 1, buyer_confirmed_version = NULL, updated_at = ?
     WHERE id = ? AND status = 'PENDING_BUYER_CONFIRM' AND latest_version = ? AND return_used = 0
  `,
    )
    .run(nowIso, order.id, version);
  if (updated.changes !== 1) throw stateConflict('订单状态已变化，请刷新后重试。');
  insertOrderEvent(db, order.id, {
    type: 'BUYER_RETURNED',
    actorId: identity.id,
    actorRole: identity.role,
    detail: { version, reason },
    nowIso,
  });
  const fresh = db.prepare('SELECT * FROM orders WHERE id = ?').get(order.id);
  return { status: 200, body: { order: buildOrderDetail(db, fresh, 'buyer') } };
}

export function completeOrder(db, ctx, order, versionRow, { proxy, reason, identity }) {
  const { nowIso, nowMs } = ctx;
  if (versionRow.version !== order.latest_version) {
    throw stateConflict('最新交割版本与买家确认版本不一致，不能最终确认。');
  }
  const settlementFen = versionRow.settlement_fen;
  const settlementKg = versionRow.settlement_kg;
  if (settlementKg > order.purchase_kg || settlementFen > order.estimated_fen) {
    throw stateConflict('结算量或结算金额超过订单采购吨数/预计货款，数据异常，不能确认。', {
      settlementKg,
      settlementFen,
      purchaseKg: order.purchase_kg,
      estimatedFen: order.estimated_fen,
    });
  }
  const account = db.prepare('SELECT * FROM accounts WHERE buyer_id = ?').get(order.buyer_id);
  if (!account) throw stateConflict('买家账户不存在，无法完成结算。');
  const newReserved = account.reserved_fen - order.estimated_fen;
  const newTotal = account.total_fen - settlementFen;
  if (newReserved < 0 || newTotal < 0 || newReserved > newTotal) {
    throw stateConflict('账户余额或冻结金额与订单不一致，无法完成结算。', {
      totalFen: account.total_fen,
      reservedFen: account.reserved_fen,
    });
  }
  db.prepare('UPDATE accounts SET total_fen = ?, reserved_fen = ? WHERE id = ?').run(
    newTotal,
    newReserved,
    account.id,
  );
  insertLedgerEntry(db, {
    type: 'CHARGE',
    buyerId: order.buyer_id,
    accountId: account.id,
    reference: order.order_no,
    amountFen: settlementFen,
    totalDeltaFen: -settlementFen,
    reservedDeltaFen: -order.estimated_fen,
    reason: proxy ? reason : null,
    operatorId: identity.id,
    operatorRole: identity.role,
    note: proxy ? '运营代最终确认扣款并解冻' : '结算扣款并解冻',
    nowIso,
    nowMs,
  });
  const quote = db.prepare('SELECT * FROM quotes WHERE id = ?').get(order.quote_id);
  if (!quote || quote.occupied_kg < order.purchase_kg) {
    throw stateConflict('报价占用数量异常，无法结清可供量。');
  }
  db.prepare(
    `
    UPDATE quotes SET occupied_kg = occupied_kg - ?, sold_kg = sold_kg + ?, updated_at = ?
     WHERE id = ?
  `,
  ).run(order.purchase_kg, settlementKg, nowIso, order.quote_id);
  const updated = db
    .prepare(
      `
    UPDATE orders
       SET status = 'COMPLETED', completed_at = ?, completed_by_role = ?, completed_by_id = ?,
           complete_reason = ?, updated_at = ?
     WHERE id = ? AND status = 'PENDING_SELLER_CONFIRM'
  `,
    )
    .run(nowIso, proxy ? 'OPS' : 'SELLER', identity.id, proxy ? reason : null, nowIso, order.id);
  if (updated.changes !== 1) throw stateConflict('订单状态已变化，请刷新后重试。');
  insertOrderEvent(db, order.id, {
    type: proxy ? 'OPS_PROXY_CONFIRMED' : 'FINAL_CONFIRMED',
    actorId: identity.id,
    actorRole: identity.role,
    detail: {
      version: versionRow.version,
      settlementKg,
      settlementFen,
      estimatedFen: order.estimated_fen,
      ...(proxy ? { reason } : {}),
    },
    nowIso,
  });
}

export function finalConfirm(ctx) {
  const { db, identity, params, nowIso } = ctx;
  const order = requireOrderAccess(db, params.orderNo, identity, ['seller']);
  if (order.status === 'COMPLETED') {
    return { status: 200, body: { order: buildOrderDetail(db, order, 'seller'), duplicate: true } };
  }
  if (order.status !== 'PENDING_SELLER_CONFIRM') {
    if (order.status === 'CLOSED') {
      const label = order.close_reason === 'OPS_CLOSE' ? '运营关闭' : '接单超时';
      throw stateConflict(`订单已关闭（${label}），不能最终确认。`, {
        status: order.status,
        closeReason: order.close_reason,
      });
    }
    throw stateConflict('只有待卖家确认的订单可以最终确认，请等待买家确认收货。', {
      status: order.status,
    });
  }
  const versionRow = loadLatestVersion(db, order);
  if (!versionRow || versionRow.version !== order.buyer_confirmed_version) {
    throw stateConflict('最新交割版本与买家确认版本不一致，不能最终确认。', {
      latestVersion: order.latest_version,
      buyerConfirmedVersion: order.buyer_confirmed_version,
    });
  }
  completeOrder(db, ctx, order, versionRow, { proxy: false, reason: null, identity });
  const fresh = db.prepare('SELECT * FROM orders WHERE id = ?').get(order.id);
  void nowIso;
  return { status: 200, body: { order: buildOrderDetail(db, fresh, 'seller') } };
}

export { notFound, conflict };
