import { identityName, parseJson } from './db.js';
import { formatTons, formatYuan, roundPercent } from '../validation.js';

function regionText(region) {
  if (!region) return null;
  if (typeof region === 'string') return region;
  const parts = [region.province, region.city, region.district].filter(Boolean);
  return parts.length ? parts.join(' ') : null;
}

const EVENT_LABELS = {
  ORDER_CREATED: '买家下单',
  ACCEPTED: '卖家接单',
  STARTED: '开始履约',
  SUBMITTED: '提交交割资料',
  BUYER_CONFIRMED: '买家确认收货',
  BUYER_RETURNED: '买家退回',
  FINAL_CONFIRMED: '卖家最终确认',
  OPS_PROXY_CONFIRMED: '运营代最终确认',
  CLOSED_TIMEOUT: '接单超时关闭',
  OPS_CLOSED: '运营强制关闭',
};

function describeOrderEvent(type, detail) {
  const data = detail && typeof detail === 'object' ? detail : {};
  switch (type) {
    case 'ORDER_CREATED':
      return (
        (data.pickupType === 'SELF_PICKUP' ? '自提' : '配送') +
        '下单，采购 ' +
        formatTons(data.purchaseKg ?? 0) +
        ' 吨，预计货款 ' +
        formatYuan(data.estimatedFen ?? 0) +
        ' 元'
      );
    case 'ACCEPTED':
      return '卖家已接单';
    case 'STARTED':
      return '卖家已开始履约';
    case 'SUBMITTED':
      return (
        '提交交割版本 v' +
        data.version +
        '：结算量 ' +
        formatTons(data.settlementKg ?? 0) +
        ' 吨，结算金额 ' +
        formatYuan(data.settlementFen ?? 0) +
        ' 元' +
        (data.overTolerance ? '（超差）' : '') +
        (data.hasSealIssue ? '（含铅封异常）' : '')
      );
    case 'BUYER_CONFIRMED':
      return (
        '买家确认收货版本 v' + data.version + (data.acknowledged ? '（已阅知超差 / 铅封异常）' : '')
      );
    case 'BUYER_RETURNED':
      return '买家退回版本 v' + data.version + '：' + (data.reason ?? '');
    case 'FINAL_CONFIRMED':
      return (
        '卖家最终确认版本 v' +
        data.version +
        '，扣款 ' +
        formatYuan(data.settlementFen ?? 0) +
        ' 元并解冻本单冻结金额'
      );
    case 'OPS_PROXY_CONFIRMED':
      return (
        '运营代最终确认版本 v' +
        data.version +
        '，扣款 ' +
        formatYuan(data.settlementFen ?? 0) +
        ' 元并解冻本单冻结金额，原因：' +
        (data.reason ?? '')
      );
    case 'CLOSED_TIMEOUT':
      return '接单超时关闭，已解冻预计货款并释放报价占用';
    case 'OPS_CLOSED':
      return '运营强制关闭：' + (data.reason ?? '');
    default:
      return data.text ?? data.reason ?? '';
  }
}

export function attachmentView(row) {
  if (!row) return null;
  return {
    id: row.id,
    orderId: row.order_id ?? row.orderId,
    tripId: row.trip_id ?? row.tripId,
    purpose: row.purpose,
    mime: row.mime,
    sizeBytes: row.size_bytes ?? row.sizeBytes,
    url: '/api/attachments/' + (row.id ?? row.attachmentId),
    uploadedBy: row.uploaded_by ?? row.uploadedBy ?? null,
    createdAt: row.created_at ?? row.createdAt ?? null,
  };
}

function buildTicketView(db, ticket, ticketPhotos) {
  return {
    id: ticket.id,
    type: ticket.type,
    ticketNo: ticket.ticket_no,
    description: ticket.description,
    photos: ticketPhotos,
    createdBy: ticket.created_by,
    createdAt: ticket.created_at,
  };
}

export function buildTripView(db, trip) {
  const attachments = new Map();
  const loadRows = db
    .prepare(
      `
    SELECT a.* FROM attachments a
     WHERE a.order_id = ? AND a.trip_id = ?
     ORDER BY a.id
  `,
    )
    .all(trip.order_id, trip.id);
  for (const row of loadRows) attachments.set(row.id, row);

  const tickets = db.prepare('SELECT * FROM tickets WHERE trip_id = ? ORDER BY id').all(trip.id);
  const ticketPhotos = new Map();
  if (tickets.length > 0) {
    const placeholders = tickets.map(() => '?').join(', ');
    const rows = db
      .prepare(
        `
      SELECT tp.ticket_id, a.* FROM ticket_photos tp
        JOIN attachments a ON a.id = tp.attachment_id
       WHERE tp.ticket_id IN (${placeholders})
       ORDER BY a.id
    `,
      )
      .all(...tickets.map((ticket) => ticket.id));
    for (const row of rows) {
      if (!ticketPhotos.has(row.ticket_id)) ticketPhotos.set(row.ticket_id, []);
      ticketPhotos.get(row.ticket_id).push(attachmentView(attachments.get(row.id) ?? row));
    }
  }
  const loadTickets = tickets
    .filter((ticket) => ticket.type === 'LOAD')
    .map((ticket) => buildTicketView(db, ticket, ticketPhotos.get(ticket.id) ?? []));
  const unloadTickets = tickets
    .filter((ticket) => ticket.type === 'UNLOAD')
    .map((ticket) => buildTicketView(db, ticket, ticketPhotos.get(ticket.id) ?? []));

  const sealPhotoRow = trip.seal_photo_id ? attachments.get(trip.seal_photo_id) : null;
  const sealCheckPhotoRows = db
    .prepare(
      `
    SELECT a.* FROM trip_seal_check_photos p
      JOIN attachments a ON a.id = p.attachment_id
     WHERE p.trip_id = ?
     ORDER BY a.id
  `,
    )
    .all(trip.id);

  const transitEvents = db
    .prepare('SELECT * FROM transit_events WHERE trip_id = ? ORDER BY id')
    .all(trip.id)
    .map((event) => ({
      id: event.id,
      type: event.type,
      location: event.location,
      note: event.note,
      createdAt: event.created_at,
    }));

  const history = db
    .prepare('SELECT * FROM trip_report_history WHERE trip_id = ? ORDER BY id')
    .all(trip.id)
    .map((row) => ({
      id: row.id,
      action: row.action,
      before: parseJson(row.before_json, null),
      after: parseJson(row.after_json, null),
      reason: row.reason,
      operatorId: row.operator_id,
      operatorRole: row.operator_role,
      operatorName: identityName(db, row.operator_id),
      createdAt: row.created_at,
    }));

  return {
    id: trip.id,
    orderId: trip.order_id,
    seq: trip.seq,
    plateNo: trip.plate_no,
    driverName: trip.driver_name,
    driverPhone: trip.driver_phone,
    reportStatus: trip.report_status,
    rejectReason: trip.reject_reason,
    reportedBy: trip.reported_by,
    reportedAt: trip.reported_at,
    verifiedBy: trip.verified_by,
    verifiedAt: trip.verified_at,
    reportUpdatedAt: trip.report_updated_at,
    loadedWeightKg: trip.loaded_weight_kg,
    loadedAt: trip.loaded_at,
    sealNo: trip.seal_no,
    sealPhotoId: trip.seal_photo_id,
    sealPhoto: sealPhotoRow ? attachmentView(sealPhotoRow) : null,
    sealAt: trip.seal_at,
    arrivedAt: trip.arrived_at,
    sealCheckResult: trip.seal_check_result,
    sealCheckNote: trip.seal_check_note,
    sealCheckedAt: trip.seal_checked_at,
    sealCheckPhotos: sealCheckPhotoRows.map(attachmentView),
    unloadedWeightKg: trip.unloaded_weight_kg,
    unloadedAt: trip.unloaded_at,
    loadTickets,
    unloadTickets,
    transitEvents,
    history,
    createdAt: trip.created_at,
    updatedAt: trip.updated_at,
  };
}

export function buildVersionView(db, order) {
  if (!order || !order.latest_version) return null;
  const row = db
    .prepare('SELECT * FROM delivery_versions WHERE order_id = ? AND version = ?')
    .get(order.id, order.latest_version);
  if (!row) return null;
  const snapshot = parseJson(row.snapshot_json, null);
  const tripDiffRates = parseJson(row.trip_diff_rates_json, []);
  return {
    id: row.id,
    orderId: row.order_id,
    version: row.version,
    loadedTotalKg: row.loaded_total_kg,
    unloadedTotalKg: row.unloaded_total_kg,
    settlementKg: row.settlement_kg,
    settlementFen: row.settlement_fen,
    tripDiffRates,
    orderDiffRate: row.order_diff_rate,
    orderDiffRatePercent: row.order_diff_rate === null ? null : roundPercent(row.order_diff_rate),
    overTolerance: !!row.over_tolerance,
    diffNote: row.diff_note,
    hasSealIssue: !!row.has_seal_issue,
    submittedBy: row.submitted_by,
    submittedByName: identityName(db, row.submitted_by),
    submittedAt: row.submitted_at,
    snapshot,
    trips: snapshot?.trips ?? [],
  };
}

export function buildReturnRecord(db, order) {
  const row = db.prepare('SELECT * FROM return_records WHERE order_id = ?').get(order.id);
  if (!row) return null;
  return {
    id: row.id,
    orderId: row.order_id,
    reason: row.reason,
    versionNumber: row.version_number,
    snapshot: parseJson(row.snapshot_json, null),
    operatorId: row.operator_id,
    operatorName: identityName(db, row.operator_id),
    createdAt: row.created_at,
  };
}

function versionSummary(db, order) {
  if (!order.latest_version) return null;
  const row = db
    .prepare(
      `
    SELECT settlement_kg, settlement_fen, loaded_total_kg, unloaded_total_kg,
           over_tolerance, has_seal_issue, diff_note
      FROM delivery_versions WHERE order_id = ? AND version = ?
  `,
    )
    .get(order.id, order.latest_version);
  if (!row) return null;
  return {
    loadedTotalKg: row.loaded_total_kg,
    unloadedTotalKg: row.unloaded_total_kg,
    settlementKg: row.settlement_kg,
    settlementFen: row.settlement_fen,
    overTolerance: !!row.over_tolerance,
    hasSealIssue: !!row.has_seal_issue,
    diffNote: row.diff_note,
  };
}

function baseOrderInfo(db, order) {
  const buyer = db.prepare('SELECT id, name FROM buyers WHERE id = ?').get(order.buyer_id);
  const seller = db.prepare('SELECT id, name FROM sellers WHERE id = ?').get(order.seller_id);
  const source = db
    .prepare('SELECT id, name, address FROM source_sites WHERE id = ?')
    .get(order.source_site_id);
  const region = parseJson(order.delivery_region, null);
  const regionLabel = regionText(region);
  return {
    buyer,
    seller,
    source,
    region: regionLabel,
    regionDetail: region,
    deliveryAddress:
      order.pickup_type === 'DELIVERY'
        ? {
            id: order.delivery_address_id,
            name: order.delivery_name,
            address: order.delivery_address,
            region: regionLabel,
          }
        : null,
  };
}

export function buildOrderDetail(db, order, role = 'buyer') {
  const { buyer, seller, source, region, deliveryAddress } = baseOrderInfo(db, order);
  const summary = versionSummary(db, order);
  const latestVersionDetail = buildVersionView(db, order);
  const returnRecord = buildReturnRecord(db, order);
  const trips = db
    .prepare('SELECT * FROM trips WHERE order_id = ? ORDER BY seq, id')
    .all(order.id)
    .map((trip) => buildTripView(db, trip));
  const timeline = db
    .prepare('SELECT * FROM order_events WHERE order_id = ? ORDER BY created_at, id')
    .all(order.id)
    .map((event) => {
      const data = parseJson(event.detail, null);
      return {
        id: event.id,
        type: event.type,
        label: EVENT_LABELS[event.type] ?? event.type,
        actorId: event.actor_id,
        actorRole: event.actor_role,
        actorName: identityName(db, event.actor_id),
        detail: describeOrderEvent(event.type, data),
        data,
        createdAt: event.created_at,
      };
    });

  return {
    id: order.id,
    orderNo: order.order_no,
    buyerId: order.buyer_id,
    buyerName: buyer?.name ?? null,
    sellerId: order.seller_id,
    sellerName: seller?.name ?? null,
    contractId: order.contract_id,
    settlementBasis: order.settlement_basis,
    quoteId: order.quote_id,
    pickupType: order.pickup_type,
    sourceSiteId: order.source_site_id,
    sourceSiteName: source?.name ?? null,
    sourceSiteAddress: source?.address ?? null,
    sourceSite: source ? { id: source.id, name: source.name, address: source.address } : null,
    deliveryAddressId: order.delivery_address_id,
    deliveryName: order.delivery_name,
    deliveryRegion: region,
    deliveryAddress,
    exFactoryFenPerTon: order.ex_factory_fen_per_ton,
    freightFenPerTon: order.freight_fen_per_ton,
    arrivalFenPerTon: order.arrival_fen_per_ton,
    unitPriceFenPerTon: order.unit_price_fen_per_ton,
    purchaseKg: order.purchase_kg,
    estimatedFen: order.estimated_fen,
    requiredTime: order.required_time,
    status: order.status,
    returnUsed: !!order.return_used,
    latestVersion: order.latest_version,
    buyerConfirmedVersion: order.buyer_confirmed_version,
    acceptDeadlineAt: order.accept_deadline_at,
    acceptedAt: order.accepted_at,
    startedAt: order.started_at,
    submittedAt: order.submitted_at,
    buyerConfirmedAt: order.buyer_confirmed_at,
    completedAt: order.completed_at,
    completedByRole: order.completed_by_role,
    completedById: order.completed_by_id,
    completedByName: identityName(db, order.completed_by_id),
    completeReason: order.complete_reason,
    closedAt: order.closed_at,
    closeReason: order.close_reason,
    closeReasonText: order.close_reason_text,
    closedBy: order.closed_by,
    closedByName: identityName(db, order.closed_by),
    createdAt: order.created_at,
    updatedAt: order.updated_at,
    loadedTotalKg: summary?.loadedTotalKg ?? null,
    unloadedTotalKg: summary?.unloadedTotalKg ?? null,
    settlementKg: summary?.settlementKg ?? null,
    settlementFen: summary?.settlementFen ?? null,
    overTolerance: summary?.overTolerance ?? null,
    hasSealIssue: summary?.hasSealIssue ?? null,
    diffNote: summary?.diffNote ?? null,
    latestVersionDetail,
    returnRecord,
    trips,
    timeline,
    viewerRole: role,
  };
}

export function buildOrderListItem(db, order) {
  const { buyer, seller, source, region } = baseOrderInfo(db, order);
  const latest = order.latest_version
    ? db
        .prepare(
          `
        SELECT settlement_kg, settlement_fen, loaded_total_kg, unloaded_total_kg,
               over_tolerance, has_seal_issue, diff_note
          FROM delivery_versions WHERE order_id = ? AND version = ?
      `,
        )
        .get(order.id, order.latest_version)
    : null;
  return {
    id: order.id,
    orderNo: order.order_no,
    buyerId: order.buyer_id,
    buyerName: buyer?.name ?? null,
    sellerId: order.seller_id,
    sellerName: seller?.name ?? null,
    pickupType: order.pickup_type,
    status: order.status,
    sourceSiteId: order.source_site_id,
    sourceSiteName: source?.name ?? null,
    sourceSiteAddress: source?.address ?? null,
    deliveryAddressId: order.delivery_address_id,
    deliveryName: order.delivery_name,
    deliveryAddress: order.delivery_address,
    deliveryRegion: region,
    quoteId: order.quote_id,
    settlementBasis: order.settlement_basis,
    exFactoryFenPerTon: order.ex_factory_fen_per_ton,
    freightFenPerTon: order.freight_fen_per_ton,
    arrivalFenPerTon: order.arrival_fen_per_ton,
    unitPriceFenPerTon: order.unit_price_fen_per_ton,
    purchaseKg: order.purchase_kg,
    estimatedFen: order.estimated_fen,
    requiredTime: order.required_time,
    acceptDeadlineAt: order.accept_deadline_at,
    latestVersion: order.latest_version,
    buyerConfirmedVersion: order.buyer_confirmed_version,
    returnUsed: !!order.return_used,
    loadedTotalKg: latest?.loaded_total_kg ?? null,
    unloadedTotalKg: latest?.unloaded_total_kg ?? null,
    settlementKg: latest?.settlement_kg ?? null,
    settlementFen: latest?.settlement_fen ?? null,
    overTolerance: latest ? !!latest.over_tolerance : null,
    hasSealIssue: latest ? !!latest.has_seal_issue : null,
    diffNote: latest?.diff_note ?? null,
    acceptedAt: order.accepted_at,
    startedAt: order.started_at,
    submittedAt: order.submitted_at,
    buyerConfirmedAt: order.buyer_confirmed_at,
    completedAt: order.completed_at,
    closedAt: order.closed_at,
    closeReason: order.close_reason,
    closeReasonText: order.close_reason_text,
    completedByRole: order.completed_by_role,
    completeReason: order.complete_reason,
    createdAt: order.created_at,
    updatedAt: order.updated_at,
  };
}

// 运营对账摘要：只读必要字段，绝不包含收货地址、车牌/司机/手机号、照片与逐条凭证。
export function buildOpsSummary(db, order) {
  const { buyer, seller, source } = baseOrderInfo(db, order);
  const summary = versionSummary(db, order);
  const version = order.latest_version
    ? db
        .prepare(
          `
        SELECT version, loaded_total_kg, unloaded_total_kg, settlement_kg, settlement_fen,
               trip_diff_rates_json, order_diff_rate, over_tolerance, diff_note,
               has_seal_issue, submitted_at
          FROM delivery_versions WHERE order_id = ? AND version = ?
      `,
        )
        .get(order.id, order.latest_version)
    : null;
  const returnRow = db
    .prepare(
      `
    SELECT reason, version_number, snapshot_json, operator_id, created_at
      FROM return_records WHERE order_id = ?
  `,
    )
    .get(order.id);
  let returnRecord = null;
  if (returnRow) {
    const snapshot = parseJson(returnRow.snapshot_json, null) ?? {};
    returnRecord = {
      reason: returnRow.reason,
      versionNumber: returnRow.version_number,
      operatorId: returnRow.operator_id,
      createdAt: returnRow.created_at,
      snapshot: {
        loadedTotalKg: snapshot.loadedTotalKg ?? null,
        unloadedTotalKg: snapshot.unloadedTotalKg ?? null,
        settlementKg: snapshot.settlementKg ?? null,
        settlementFen: snapshot.settlementFen ?? null,
        orderDiffRate: snapshot.orderDiffRate ?? null,
        overTolerance: snapshot.overTolerance ?? null,
        diffNote: snapshot.diffNote ?? null,
        hasSealIssue: snapshot.hasSealIssue ?? null,
      },
    };
  }
  return {
    id: order.id,
    orderNo: order.order_no,
    buyerId: order.buyer_id,
    buyerName: buyer?.name ?? null,
    sellerId: order.seller_id,
    sellerName: seller?.name ?? null,
    pickupType: order.pickup_type,
    status: order.status,
    sourceSiteId: order.source_site_id,
    sourceSiteName: source?.name ?? null,
    settlementBasis: order.settlement_basis,
    quoteId: order.quote_id,
    purchaseKg: order.purchase_kg,
    unitPriceFenPerTon: order.unit_price_fen_per_ton,
    exFactoryFenPerTon: order.ex_factory_fen_per_ton,
    freightFenPerTon: order.freight_fen_per_ton,
    arrivalFenPerTon: order.arrival_fen_per_ton,
    estimatedFen: order.estimated_fen,
    requiredTime: order.required_time,
    latestVersion: order.latest_version,
    buyerConfirmedVersion: order.buyer_confirmed_version,
    loadedTotalKg: summary?.loadedTotalKg ?? null,
    unloadedTotalKg: summary?.unloadedTotalKg ?? null,
    settlementKg: summary?.settlementKg ?? null,
    settlementFen: summary?.settlementFen ?? null,
    tripDiffRates: version ? parseJson(version.trip_diff_rates_json, []) : [],
    orderDiffRate: version?.order_diff_rate ?? null,
    overTolerance: summary?.overTolerance ?? null,
    diffNote: summary?.diffNote ?? null,
    hasSealIssue: summary?.hasSealIssue ?? null,
    returnUsed: !!order.return_used,
    returnRecord,
    acceptDeadlineAt: order.accept_deadline_at,
    createdAt: order.created_at,
    acceptedAt: order.accepted_at,
    startedAt: order.started_at,
    submittedAt: order.submitted_at,
    buyerConfirmedAt: order.buyer_confirmed_at,
    completedAt: order.completed_at,
    closedAt: order.closed_at,
    updatedAt: order.updated_at,
    completedByRole: order.completed_by_role,
    completedById: order.completed_by_id,
    completedByName: identityName(db, order.completed_by_id),
    completeReason: order.complete_reason,
    closedBy: order.closed_by,
    closedByName: identityName(db, order.closed_by),
    closeReason: order.close_reason,
    closeReasonText: order.close_reason_text,
  };
}

export function buildLedgerEntryView(db, row, order = null) {
  const isOrderEntry = ['FREEZE', 'CHARGE', 'UNFREEZE'].includes(row.type);
  const orderRow =
    order ??
    (isOrderEntry
      ? db.prepare('SELECT order_no, status FROM orders WHERE order_no = ?').get(row.reference)
      : null);
  const view = {
    id: row.id,
    entryNo: row.entry_no,
    type: row.type,
    buyerId: row.buyer_id,
    buyerName: row.buyer_name ?? null,
    accountId: row.account_id,
    reference: row.reference,
    amountFen: row.amount_fen,
    totalDeltaFen: row.total_delta_fen,
    reservedDeltaFen: row.reserved_delta_fen,
    reason: row.reason,
    note: row.note,
    operatorId: row.operator_id,
    operatorRole: row.operator_role,
    operatorName: row.operator_name ?? identityName(db, row.operator_id),
    createdAt: row.created_at,
  };
  if (isOrderEntry) {
    view.orderNo = row.reference;
    if (orderRow) view.orderStatus = orderRow.status;
  } else {
    view.paymentNo = row.reference;
  }
  return view;
}
