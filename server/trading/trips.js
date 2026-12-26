import { HttpError, forbidden, invalid, notFound, stateConflict } from '../errors.js';
import {
  normalizeTicketNo,
  optionalText,
  parseId,
  parseTonsToKg,
  requireBoolean,
  requireChoice,
  requireObject,
  requirePhone,
  requireText,
} from '../validation.js';
import { requireOrderAccess } from './orders.js';
import { buildTripView } from './views.js';

const MAX_TRIPS = 20;
const REPORT_FIELDS = ['plateNo', 'driverName', 'driverPhone'];

function requireInDelivery(order) {
  if (order.status === 'IN_DELIVERY') return;
  let message = '订单尚未进入履约中，不能操作车次。';
  if (order.status === 'CLOSED') {
    const label = order.close_reason === 'OPS_CLOSE' ? '运营关闭' : '接单超时';
    message = `订单已关闭（${label}），不能操作车次。`;
  } else if (order.status === 'COMPLETED') {
    message = '订单已完成，不能操作车次。';
  } else if (
    order.status === 'PENDING_BUYER_CONFIRM' ||
    order.status === 'PENDING_SELLER_CONFIRM'
  ) {
    message = '交割资料已提交，车次已固化，不能修改。';
  }
  throw stateConflict(message, { status: order.status, closeReason: order.close_reason });
}

function loadTrip(db, order, rawTripId) {
  let tripId;
  try {
    tripId = parseId(rawTripId, '车次');
  } catch {
    throw notFound('车次不存在。');
  }
  const trip = db
    .prepare('SELECT * FROM trips WHERE id = ? AND order_id = ?')
    .get(tripId, order.id);
  if (!trip) throw notFound('车次不存在。');
  return trip;
}

function reloadTrip(db, tripId) {
  return buildTripView(db, db.prepare('SELECT * FROM trips WHERE id = ?').get(tripId));
}

function reportSnapshot(trip) {
  return {
    plateNo: trip.plate_no,
    driverName: trip.driver_name,
    driverPhone: trip.driver_phone,
    reportStatus: trip.report_status,
  };
}

function insertTripHistory(db, tripId, { action, before, after, reason = null, identity, nowIso }) {
  db.prepare(
    `
    INSERT INTO trip_report_history (
      trip_id, action, before_json, after_json, reason, operator_id, operator_role, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `,
  ).run(
    tripId,
    action,
    before === null || before === undefined ? null : JSON.stringify(before),
    after === null || after === undefined ? null : JSON.stringify(after),
    reason,
    identity.id,
    identity.role,
    nowIso,
  );
}

function parseReport(data) {
  return {
    plateNo: requireText(data.plateNo, '车牌号', { min: 1, max: 20 }),
    driverName: requireText(data.driverName, '司机姓名', { min: 1, max: 40 }),
    driverPhone: requirePhone(data.driverPhone, '司机手机号'),
  };
}

export function createTrip(ctx) {
  const { db, identity, params, body, nowIso } = ctx;
  const order = requireOrderAccess(db, params.orderNo, identity, ['buyer', 'seller']);
  requireInDelivery(order);
  if (order.pickup_type === 'DELIVERY') {
    if (identity.role !== 'seller') throw forbidden('配送车次由卖家登记，买家只读。');
  } else if (identity.role !== 'buyer') {
    throw forbidden('自提车次报备由买家提交，卖家不能代填。');
  }
  const data = requireObject(body, REPORT_FIELDS, '车次报备');
  const report = parseReport(data);
  const stats = db
    .prepare(
      'SELECT COUNT(*) AS total, COALESCE(MAX(seq), 0) AS maxSeq FROM trips WHERE order_id = ?',
    )
    .get(order.id);
  if (stats.total >= MAX_TRIPS) {
    throw stateConflict(`每个订单最多登记 ${MAX_TRIPS} 个车次。`);
  }
  const seq = stats.maxSeq + 1;
  const verified = order.pickup_type === 'DELIVERY';
  const info = db
    .prepare(
      `
    INSERT INTO trips (
      order_id, seq, plate_no, driver_name, driver_phone, report_status, reject_reason,
      reported_by, reported_at, verified_by, verified_at, report_updated_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?)
  `,
    )
    .run(
      order.id,
      seq,
      report.plateNo,
      report.driverName,
      report.driverPhone,
      verified ? 'VERIFIED' : 'PENDING_VERIFY',
      identity.id,
      nowIso,
      verified ? identity.id : null,
      verified ? nowIso : null,
      nowIso,
      nowIso,
      nowIso,
    );
  const tripId = Number(info.lastInsertRowid);
  const trip = db.prepare('SELECT * FROM trips WHERE id = ?').get(tripId);
  insertTripHistory(db, tripId, {
    action: 'CREATE',
    before: null,
    after: reportSnapshot(trip),
    identity,
    nowIso,
  });
  return { status: 201, body: { trip: reloadTrip(db, tripId) } };
}

export function updateTrip(ctx) {
  const { db, identity, params, body, nowIso } = ctx;
  const order = requireOrderAccess(db, params.orderNo, identity, ['buyer', 'seller']);
  requireInDelivery(order);
  const trip = loadTrip(db, order, params.tripId);
  const data = requireObject(body, REPORT_FIELDS, '车次报备');
  const hasPlate = Object.hasOwn(data, 'plateNo');
  const hasName = Object.hasOwn(data, 'driverName');
  const hasPhone = Object.hasOwn(data, 'driverPhone');
  if (!hasPlate && !hasName && !hasPhone) {
    throw invalid('请至少修改车牌号、司机姓名或司机手机号中的一项。');
  }
  const isDelivery = order.pickup_type === 'DELIVERY';
  if (isDelivery && identity.role !== 'seller') {
    throw forbidden('配送车次由卖家维护，买家只读。');
  }
  if (!isDelivery && identity.role !== 'buyer') {
    throw forbidden('自提车次报备由买家修改，卖家不能修改。');
  }
  const plateNo = hasPlate ? requireText(data.plateNo, '车牌号', { min: 1, max: 20 }) : null;
  const driverName = hasName ? requireText(data.driverName, '司机姓名', { min: 1, max: 40 }) : null;
  const driverPhone = hasPhone ? requirePhone(data.driverPhone, '司机手机号') : null;
  const loaded = !!trip.loaded_at;
  const next = {
    plateNo: trip.plate_no,
    driverName: trip.driver_name,
    driverPhone: trip.driver_phone,
  };
  let changed = false;
  if (hasPlate && plateNo !== next.plateNo) {
    if (loaded) throw stateConflict('车次已装货，不能修改车牌号。', { field: 'plateNo' });
    next.plateNo = plateNo;
    changed = true;
  }
  if (hasName && driverName !== next.driverName) {
    if (loaded) throw stateConflict('车次已装货，不能修改司机姓名。', { field: 'driverName' });
    next.driverName = driverName;
    changed = true;
  }
  if (hasPhone && driverPhone !== next.driverPhone) {
    next.driverPhone = driverPhone;
    changed = true;
  }
  if (!changed) return { status: 200, body: { trip: buildTripView(db, trip) } };

  const before = reportSnapshot(trip);
  let action = 'UPDATE';
  let reportStatus = trip.report_status;
  let rejectReason = trip.reject_reason;
  let verifiedBy = trip.verified_by;
  let verifiedAt = trip.verified_at;
  if (!isDelivery && !loaded) {
    action = trip.report_status === 'PENDING_VERIFY' ? 'UPDATE' : 'RESUBMIT';
    reportStatus = 'PENDING_VERIFY';
    rejectReason = null;
    verifiedBy = null;
    verifiedAt = null;
  }
  db.prepare(
    `
    UPDATE trips
       SET plate_no = ?, driver_name = ?, driver_phone = ?, report_status = ?, reject_reason = ?,
           verified_by = ?, verified_at = ?, report_updated_at = ?, updated_at = ?
     WHERE id = ?
  `,
  ).run(
    next.plateNo,
    next.driverName,
    next.driverPhone,
    reportStatus,
    rejectReason,
    verifiedBy,
    verifiedAt,
    nowIso,
    nowIso,
    trip.id,
  );
  const updated = db.prepare('SELECT * FROM trips WHERE id = ?').get(trip.id);
  insertTripHistory(db, trip.id, {
    action,
    before,
    after: reportSnapshot(updated),
    identity,
    nowIso,
  });
  return { status: 200, body: { trip: reloadTrip(db, trip.id) } };
}

export function deleteTrip(ctx) {
  const { db, identity, params } = ctx;
  const order = requireOrderAccess(db, params.orderNo, identity, ['buyer', 'seller']);
  requireInDelivery(order);
  const trip = loadTrip(db, order, params.tripId);
  const loaded = !!trip.loaded_at;
  if (order.pickup_type === 'DELIVERY') {
    if (identity.role !== 'seller') throw forbidden('配送车次由卖家删除，买家只读。');
  } else if (loaded) {
    if (identity.role !== 'seller') throw forbidden('车次已装货，仅卖家可以删除该车次。');
  } else if (identity.role !== 'buyer') {
    throw forbidden('自提车次装货前由买家删除，卖家不能删除。');
  }
  db.prepare(
    'DELETE FROM ticket_photos WHERE ticket_id IN (SELECT id FROM tickets WHERE trip_id = ?)',
  ).run(trip.id);
  db.prepare('DELETE FROM tickets WHERE trip_id = ?').run(trip.id);
  db.prepare('DELETE FROM trip_seal_check_photos WHERE trip_id = ?').run(trip.id);
  db.prepare('DELETE FROM transit_events WHERE trip_id = ?').run(trip.id);
  db.prepare('DELETE FROM trip_report_history WHERE trip_id = ?').run(trip.id);
  db.prepare('DELETE FROM trips WHERE id = ?').run(trip.id);
  return { status: 200, body: { deleted: true, tripId: trip.id } };
}

export function verifyTrip(ctx) {
  const { db, identity, params, body, nowIso } = ctx;
  const order = requireOrderAccess(db, params.orderNo, identity, ['buyer', 'seller']);
  requireInDelivery(order);
  if (identity.role !== 'seller') throw forbidden('仅卖家可以核验自提车次报备。');
  if (order.pickup_type !== 'SELF_PICKUP') {
    throw stateConflict('仅自提车次需要卖家核验，配送车次登记后自动生效。');
  }
  const trip = loadTrip(db, order, params.tripId);
  const data = requireObject(body, ['approved', 'reason'], '核验结果');
  const approved = requireBoolean(data.approved, '核验结果');
  const reason = approved ? null : requireText(data.reason, '驳回原因', { min: 1, max: 200 });
  if (trip.loaded_at) throw stateConflict('车次已装货，不能再修改核验结果。');
  if (trip.report_status !== 'PENDING_VERIFY') {
    throw stateConflict('该车次当前不是待核验状态，不能重复核验。', {
      reportStatus: trip.report_status,
    });
  }
  const before = reportSnapshot(trip);
  db.prepare(
    `
    UPDATE trips
       SET report_status = ?, reject_reason = ?, verified_by = ?, verified_at = ?,
           report_updated_at = ?, updated_at = ?
     WHERE id = ?
  `,
  ).run(
    approved ? 'VERIFIED' : 'REJECTED',
    approved ? null : reason,
    identity.id,
    nowIso,
    nowIso,
    nowIso,
    trip.id,
  );
  const updated = db.prepare('SELECT * FROM trips WHERE id = ?').get(trip.id);
  insertTripHistory(db, trip.id, {
    action: approved ? 'VERIFY' : 'REJECT',
    before,
    after: reportSnapshot(updated),
    reason,
    identity,
    nowIso,
  });
  return { status: 200, body: { trip: reloadTrip(db, trip.id) } };
}

function parsePhotoIds(value, label, { max = 2 } = {}) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw invalid(label + '照片格式不正确。');
  if (value.length > max) throw invalid(label + '照片最多 ' + max + ' 张。');
  const ids = value.map((item) => parseId(item, label + '照片'));
  if (new Set(ids).size !== ids.length) throw invalid(label + '照片不能重复。');
  return ids;
}

function parseTicketInput(db, order, trip, type, rawTickets) {
  const label = type === 'LOAD' ? '装货' : '卸货';
  if (!Array.isArray(rawTickets) || rawTickets.length === 0) {
    throw invalid(`请至少登记 1 条${label}凭证。`);
  }
  if (rawTickets.length > 50) throw invalid('凭证数量过多，请分批核对。');
  const purpose = type === 'LOAD' ? 'LOAD_TICKET' : 'UNLOAD_TICKET';
  const tickets = [];
  const seen = new Set();
  const usedPhotos = new Set();
  for (const raw of rawTickets) {
    const item = requireObject(raw, ['ticketNo', 'description', 'photoIds'], label + '凭证');
    const ticketNo = requireText(item.ticketNo, '凭证编号', { min: 1, max: 64 });
    const description = requireText(item.description, '凭证说明', { min: 1, max: 200 });
    const normalized = normalizeTicketNo(ticketNo);
    if (seen.has(normalized)) {
      throw new HttpError(
        409,
        'DUPLICATE_TICKET',
        `${label}凭证编号「${ticketNo}」在本车次重复填写。`,
        { type, tripSeq: trip.seq, ticketNo },
      );
    }
    seen.add(normalized);
    const photoIds = parsePhotoIds(item.photoIds, label + '凭证');
    for (const photoId of photoIds) {
      if (usedPhotos.has(photoId)) throw invalid('同一张照片不能重复关联多条凭证。');
      usedPhotos.add(photoId);
      const attachment = db
        .prepare('SELECT id, order_id, trip_id, purpose FROM attachments WHERE id = ?')
        .get(photoId);
      if (
        !attachment ||
        attachment.order_id !== order.id ||
        attachment.trip_id !== trip.id ||
        attachment.purpose !== purpose
      ) {
        throw invalid(`${label}凭证照片无效或不属于本车次，请重新上传。`);
      }
    }
    tickets.push({ ticketNo, normalized, description, photoIds });
  }
  for (const ticket of tickets) {
    const clash = db
      .prepare(
        `
      SELECT t.ticket_no, tr.seq FROM tickets t JOIN trips tr ON tr.id = t.trip_id
       WHERE t.order_id = ? AND t.type = ? AND t.ticket_no_normalized = ? AND t.trip_id <> ?
       LIMIT 1
    `,
      )
      .get(order.id, type, ticket.normalized, trip.id);
    if (clash) {
      throw new HttpError(
        409,
        'DUPLICATE_TICKET',
        `${label}凭证编号「${ticket.ticketNo}」已被车次 ${clash.seq} 使用，请核对。`,
        { type, tripSeq: clash.seq, ticketNo: ticket.ticketNo },
      );
    }
  }
  const notices = [];
  const noticeQuery = db.prepare(
    `
    SELECT o.order_no FROM tickets t JOIN orders o ON o.id = t.order_id
     WHERE t.type = ? AND t.ticket_no_normalized = ? AND t.order_id <> ? AND o.seller_id = ?
       AND o.status NOT IN ('COMPLETED', 'CLOSED')
     LIMIT 1
  `,
  );
  for (const ticket of tickets) {
    const row = noticeQuery.get(type, ticket.normalized, order.id, order.seller_id);
    if (row) {
      notices.push(
        `该编号已在其他订单使用（${label}凭证「${ticket.ticketNo}」/ 订单 ${row.order_no}），仅作提示，不阻断提交。`,
      );
    }
  }
  return { tickets, notices };
}

function replaceTickets(db, order, trip, type, tickets, identity, nowIso) {
  db.prepare(
    'DELETE FROM ticket_photos WHERE ticket_id IN (SELECT id FROM tickets WHERE trip_id = ? AND type = ?)',
  ).run(trip.id, type);
  db.prepare('DELETE FROM tickets WHERE trip_id = ? AND type = ?').run(trip.id, type);
  for (const ticket of tickets) {
    const info = db
      .prepare(
        `
      INSERT INTO tickets (
        order_id, trip_id, type, ticket_no, ticket_no_normalized, description, created_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `,
      )
      .run(
        order.id,
        trip.id,
        type,
        ticket.ticketNo,
        ticket.normalized,
        ticket.description,
        identity.id,
        nowIso,
      );
    const ticketId = Number(info.lastInsertRowid);
    for (const photoId of ticket.photoIds) {
      db.prepare('INSERT INTO ticket_photos (ticket_id, attachment_id) VALUES (?, ?)').run(
        ticketId,
        photoId,
      );
    }
  }
}

export function loadTripHandler(ctx) {
  const { db, identity, params, body, nowIso } = ctx;
  const order = requireOrderAccess(db, params.orderNo, identity, ['seller']);
  requireInDelivery(order);
  const trip = loadTrip(db, order, params.tripId);
  if (trip.report_status === 'REJECTED') {
    throw stateConflict('车次报备已被驳回，请买家修改并重新核验通过后再登记装货。', {
      tripSeq: trip.seq,
      reportStatus: trip.report_status,
    });
  }
  if (trip.report_status !== 'VERIFIED') {
    throw stateConflict('车次报备尚未核验通过，不能登记装货。', {
      tripSeq: trip.seq,
      reportStatus: trip.report_status,
    });
  }
  if (trip.seal_at || trip.seal_no || trip.seal_photo_id) {
    throw stateConflict('车次已加铅封，不能修改装货信息。', { tripSeq: trip.seq });
  }
  if (trip.arrived_at || trip.seal_checked_at || trip.unloaded_at) {
    throw stateConflict('车次已进入后续环节，不能修改装货信息。', { tripSeq: trip.seq });
  }
  const data = requireObject(body, ['weightTons', 'tickets'], '装货登记');
  const weightKg = parseTonsToKg(data.weightTons, '装货重量（吨）');
  const { tickets, notices } = parseTicketInput(db, order, trip, 'LOAD', data.tickets);
  replaceTickets(db, order, trip, 'LOAD', tickets, identity, nowIso);
  db.prepare(
    'UPDATE trips SET loaded_weight_kg = ?, loaded_at = ?, updated_at = ? WHERE id = ?',
  ).run(weightKg, nowIso, nowIso, trip.id);
  return { status: 200, body: { trip: reloadTrip(db, trip.id), notice: notices } };
}

export function sealTrip(ctx) {
  const { db, identity, params, body, nowIso } = ctx;
  const order = requireOrderAccess(db, params.orderNo, identity, ['seller']);
  requireInDelivery(order);
  const trip = loadTrip(db, order, params.tripId);
  if (!trip.loaded_at || !trip.loaded_weight_kg) {
    throw stateConflict('请先完成装货登记，再加铅封。', { tripSeq: trip.seq });
  }
  if (trip.seal_at || trip.seal_no || trip.seal_photo_id) {
    throw stateConflict('车次已加铅封，不能重复登记。', { tripSeq: trip.seq });
  }
  if (trip.arrived_at || trip.seal_checked_at || trip.unloaded_at) {
    throw stateConflict('车次已进入后续环节，不能补录铅封。', { tripSeq: trip.seq });
  }
  const data = requireObject(body, ['sealNo', 'photoAttachmentId'], '铅封登记');
  const sealNo = requireText(data.sealNo, '铅封编号', { min: 1, max: 64 });
  const photoId = parseId(data.photoAttachmentId, '铅封照片');
  const photo = db
    .prepare('SELECT id, order_id, trip_id, purpose FROM attachments WHERE id = ?')
    .get(photoId);
  if (
    !photo ||
    photo.order_id !== order.id ||
    photo.trip_id !== trip.id ||
    photo.purpose !== 'SEAL'
  ) {
    throw invalid('铅封照片必须是本车次上传的铅封照片。');
  }
  if (db.prepare('SELECT 1 FROM trips WHERE seal_photo_id = ? LIMIT 1').get(photoId)) {
    throw invalid('该照片已用于其他车次的铅封。');
  }
  db.prepare(
    'UPDATE trips SET seal_no = ?, seal_photo_id = ?, seal_at = ?, updated_at = ? WHERE id = ?',
  ).run(sealNo, photoId, nowIso, nowIso, trip.id);
  return { status: 200, body: { trip: reloadTrip(db, trip.id) } };
}

export function transitTrip(ctx) {
  const { db, identity, params, body, nowIso } = ctx;
  const order = requireOrderAccess(db, params.orderNo, identity, ['seller']);
  requireInDelivery(order);
  if (order.pickup_type !== 'DELIVERY') {
    throw stateConflict('自提车次不登记在途节点。');
  }
  const trip = loadTrip(db, order, params.tripId);
  if (!trip.seal_at) throw stateConflict('请先完成铅封，再登记在途节点。', { tripSeq: trip.seq });
  if (trip.arrived_at) {
    throw stateConflict('车次已登记到达，不能再追加在途节点。', { tripSeq: trip.seq });
  }
  const data = requireObject(body, ['type', 'location', 'note'], '在途节点');
  const type = requireChoice(
    data.type,
    ['DEPART', 'TRANSIT', 'ARRIVE'],
    '在途节点类型',
    '在途节点类型不正确。',
  );
  const location = requireText(data.location, '节点地点', { min: 1, max: 60 });
  const note = optionalText(data.note, '节点说明', { max: 200 });
  const events = db
    .prepare('SELECT type FROM transit_events WHERE trip_id = ? ORDER BY id')
    .all(trip.id);
  if (type !== 'DEPART' && !events.some((event) => event.type === 'DEPART')) {
    throw stateConflict('请先登记发车节点，再登记在途或到达节点。', { tripSeq: trip.seq });
  }
  if (type === 'ARRIVE' && events.some((event) => event.type === 'ARRIVE')) {
    throw stateConflict('每个车次只能登记一次到达节点。', { tripSeq: trip.seq });
  }
  db.prepare(
    'INSERT INTO transit_events (trip_id, type, location, note, created_at) VALUES (?, ?, ?, ?, ?)',
  ).run(trip.id, type, location, note, nowIso);
  if (type === 'ARRIVE') {
    db.prepare('UPDATE trips SET arrived_at = ?, updated_at = ? WHERE id = ?').run(
      nowIso,
      nowIso,
      trip.id,
    );
  } else {
    db.prepare('UPDATE trips SET updated_at = ? WHERE id = ?').run(nowIso, trip.id);
  }
  return { status: 200, body: { trip: reloadTrip(db, trip.id) } };
}

function validAttachment(db, order, trip, attachmentId, purpose, label) {
  const row = db
    .prepare('SELECT id, order_id, trip_id, purpose FROM attachments WHERE id = ?')
    .get(attachmentId);
  if (!row || row.order_id !== order.id || row.trip_id !== trip.id || row.purpose !== purpose) {
    throw invalid(label + '无效或不属于本车次，请重新上传。');
  }
  return row;
}

export function sealCheckTrip(ctx) {
  const { db, identity, params, body, nowIso } = ctx;
  const order = requireOrderAccess(db, params.orderNo, identity, ['seller']);
  requireInDelivery(order);
  if (order.pickup_type !== 'DELIVERY') {
    throw stateConflict('自提车次不登记验封。');
  }
  const trip = loadTrip(db, order, params.tripId);
  if (!trip.arrived_at)
    throw stateConflict('车次尚未登记到达，不能登记验封。', { tripSeq: trip.seq });
  if (trip.unloaded_at) {
    throw stateConflict('车次已登记卸货，不能再修改验封结果。', { tripSeq: trip.seq });
  }
  const data = requireObject(body, ['result', 'note', 'photoIds'], '验封登记');
  const result = requireChoice(
    data.result,
    ['NORMAL', 'ABNORMAL'],
    '验封结果',
    '验封结果必须为正常或异常。',
  );
  let note = null;
  let photoIds = [];
  if (result === 'ABNORMAL') {
    note = requireText(data.note, '异常说明', { min: 1, max: 300 });
    photoIds = parsePhotoIds(data.photoIds, '验封异常', { max: 3 });
    if (photoIds.length < 1 || photoIds.length > 3) {
      throw invalid('验封异常需上传 1 至 3 张异常照片。');
    }
    for (const photoId of photoIds) {
      validAttachment(db, order, trip, photoId, 'UNSEAL_EXCEPTION', '验封异常照片');
    }
  } else {
    if (data.note !== undefined && data.note !== null && data.note !== '') {
      if (typeof data.note !== 'string' || data.note.trim().length > 0) {
        throw invalid('验封正常时不得填写异常说明。');
      }
    }
    if (data.photoIds !== undefined && data.photoIds !== null) {
      if (!Array.isArray(data.photoIds)) throw invalid('验封正常时不能上传异常照片。');
      if (data.photoIds.length > 0) throw invalid('验封正常时不能上传异常照片。');
    }
  }
  db.prepare('DELETE FROM trip_seal_check_photos WHERE trip_id = ?').run(trip.id);
  for (const photoId of photoIds) {
    db.prepare('INSERT INTO trip_seal_check_photos (trip_id, attachment_id) VALUES (?, ?)').run(
      trip.id,
      photoId,
    );
  }
  db.prepare(
    `
    UPDATE trips
       SET seal_check_result = ?, seal_check_note = ?, seal_checked_at = ?, updated_at = ?
     WHERE id = ?
  `,
  ).run(result, note, nowIso, nowIso, trip.id);
  return { status: 200, body: { trip: reloadTrip(db, trip.id) } };
}

export function unloadTrip(ctx) {
  const { db, identity, params, body, nowIso } = ctx;
  const order = requireOrderAccess(db, params.orderNo, identity, ['seller']);
  requireInDelivery(order);
  if (order.pickup_type !== 'DELIVERY') {
    throw stateConflict('自提车次不登记卸货与卸货凭证。');
  }
  const trip = loadTrip(db, order, params.tripId);
  if (!trip.arrived_at) throw stateConflict('车次尚未到达，不能登记卸货。', { tripSeq: trip.seq });
  if (!trip.seal_check_result) {
    throw stateConflict('请先完成验封，再登记卸货。', { tripSeq: trip.seq });
  }
  if (!trip.seal_at) throw stateConflict('车次尚未完成铅封，不能登记卸货。', { tripSeq: trip.seq });
  const data = requireObject(body, ['weightTons', 'tickets'], '卸货登记');
  const weightKg = parseTonsToKg(data.weightTons, '卸货重量（吨）');
  const { tickets, notices } = parseTicketInput(db, order, trip, 'UNLOAD', data.tickets);
  replaceTickets(db, order, trip, 'UNLOAD', tickets, identity, nowIso);
  db.prepare(
    'UPDATE trips SET unloaded_weight_kg = ?, unloaded_at = ?, updated_at = ? WHERE id = ?',
  ).run(weightKg, nowIso, nowIso, trip.id);
  return { status: 200, body: { trip: reloadTrip(db, trip.id), notice: notices } };
}

export { stateConflict };
