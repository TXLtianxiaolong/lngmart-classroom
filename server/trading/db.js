import { randomUUID } from 'node:crypto';

import { notFound, forbidden } from '../errors.js';

// 所有写操作使用 BEGIN IMMEDIATE；回调必须是同步函数，避免在事务中让出事件循环。
export function withTransaction(db, fn) {
  if (db.isTransaction) return fn();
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

export function parseJson(text, fallback = null) {
  if (text === null || text === undefined || text === '') return fallback;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

export function beijingDayCode(nowMs) {
  return new Date(nowMs + 8 * 60 * 60 * 1000).toISOString().slice(0, 10).replaceAll('-', '');
}

export function generateCode(db, table, column, prefix, nowMs, length = 6) {
  const day = beijingDayCode(nowMs);
  const statement = db.prepare(`SELECT 1 FROM ${table} WHERE ${column} = ? LIMIT 1`);
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const random = randomUUID().replaceAll('-', '').toUpperCase().slice(0, length);
    const code = `${prefix}-${day}-${random}`;
    if (!statement.get(code)) return code;
  }
  throw new Error('无法生成唯一编号，请重试。');
}

export function identityName(db, identityId) {
  if (!identityId) return null;
  const row = db
    .prepare('SELECT display_name AS name FROM identities WHERE id = ?')
    .get(identityId);
  return row?.name ?? null;
}

export function accountView(row, buyerName) {
  if (!row) return null;
  return {
    id: row.id,
    buyerId: row.buyer_id ?? row.buyerId,
    buyerName: buyerName ?? row.buyer_name ?? row.buyerName ?? null,
    status: row.status,
    totalFen: row.total_fen ?? row.totalFen,
    reservedFen: row.reserved_fen ?? row.reservedFen,
    availableFen:
      row.available_fen ??
      row.availableFen ??
      (row.total_fen ?? row.totalFen) - (row.reserved_fen ?? row.reservedFen),
  };
}

export function readAccountView(db, buyerId) {
  const row = db
    .prepare(
      `
    SELECT a.id, a.buyer_id, b.name AS buyer_name, a.status, a.total_fen, a.reserved_fen,
           a.total_fen - a.reserved_fen AS available_fen
      FROM accounts a JOIN buyers b ON b.id = a.buyer_id
     WHERE a.buyer_id = ?
  `,
    )
    .get(buyerId);
  return accountView(row);
}

export function insertLedgerEntry(
  db,
  {
    type,
    buyerId,
    accountId,
    reference,
    amountFen,
    totalDeltaFen = 0,
    reservedDeltaFen = 0,
    reason = null,
    operatorId = null,
    operatorRole,
    note = null,
    nowIso,
    nowMs,
  },
) {
  const entryNo = generateCode(db, 'ledger_entries', 'entry_no', 'LED', nowMs, 8);
  const info = db
    .prepare(
      `
    INSERT INTO ledger_entries (
      entry_no, type, buyer_id, account_id, reference, amount_fen,
      total_delta_fen, reserved_delta_fen, reason, operator_id, operator_role, note, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `,
    )
    .run(
      entryNo,
      type,
      buyerId,
      accountId,
      reference,
      amountFen,
      totalDeltaFen,
      reservedDeltaFen,
      reason,
      operatorId,
      operatorRole,
      note,
      nowIso,
    );
  return Number(info.lastInsertRowid);
}

export function insertOrderEvent(db, orderId, { type, actorId = null, actorRole, detail, nowIso }) {
  db.prepare(
    `
    INSERT INTO order_events (order_id, type, actor_id, actor_role, detail, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `,
  ).run(
    orderId,
    type,
    actorId,
    actorRole,
    detail === undefined ? null : JSON.stringify(detail),
    nowIso,
  );
}

export function requireRole(identity, roles, message = '当前身份无权执行该操作。') {
  const allowed = Array.isArray(roles) ? roles : [roles];
  if (!allowed.includes(identity.role)) throw forbidden(message);
  return identity;
}

export function loadOrderOrNotFound(db, orderNo) {
  const order = db.prepare('SELECT * FROM orders WHERE order_no = ?').get(orderNo);
  if (!order) throw notFound('订单不存在。');
  return order;
}

export { randomUUID };
