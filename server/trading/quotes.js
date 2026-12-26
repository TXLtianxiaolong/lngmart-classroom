import { conflict, forbidden, invalid, notFound, stateConflict } from '../errors.js';
import {
  parseId,
  parseTime,
  parseTonsToKg,
  parseYuanToFen,
  requireObject,
  requireText,
  safeAdd,
} from '../validation.js';
import { generateCode, parseJson, requireRole, withTransaction } from './db.js';

const QUOTE_SELECT = `
  SELECT q.*, s.name AS source_site_name, s.address AS source_site_address,
         s.status AS source_site_status, s.seller_id AS source_seller_id,
         sl.name AS seller_name
    FROM quotes q
    JOIN source_sites s ON s.id = q.source_site_id
    JOIN sellers sl ON sl.id = q.seller_id
`;

const CURRENT_CONTRACT = `
  SELECT id, seller_id, settlement_basis,
         CASE
           WHEN status <> 'ACTIVE' THEN status
           WHEN expires_at IS NULL OR date(expires_at, '+0 days') IS NOT expires_at THEN 'INVALID'
           WHEN expires_at < ? THEN 'EXPIRED'
           ELSE 'ACTIVE'
         END AS status
    FROM contracts
   WHERE buyer_id = ?
`;

function computedStatus(row, nowIso) {
  if (row.status === 'SUPERSEDED') return 'SUPERSEDED';
  return row.valid_until > nowIso ? 'ACTIVE' : 'EXPIRED';
}

function revisionView(row) {
  return {
    id: row.id,
    quoteId: row.quote_id,
    before: parseJson(row.before_json, null),
    after: parseJson(row.after_json, null),
    changedBy: row.changed_by,
    changedAt: row.changed_at,
  };
}

function revisionsFor(db, quoteId) {
  return db
    .prepare('SELECT * FROM quote_revisions WHERE quote_id = ? ORDER BY id DESC')
    .all(quoteId)
    .map(revisionView);
}

function sellerQuoteView(db, row, nowIso) {
  const remainingKg = row.available_kg - row.occupied_kg - row.sold_kg;
  return {
    id: row.id,
    quoteNo: row.quote_no,
    sellerId: row.seller_id,
    sourceSiteId: row.source_site_id,
    sourceSiteName: row.source_site_name,
    sourceSiteAddress: row.source_site_address,
    exFactoryFenPerTon: row.ex_factory_fen_per_ton,
    availableKg: row.available_kg,
    occupiedKg: row.occupied_kg,
    soldKg: row.sold_kg,
    remainingKg,
    validUntil: row.valid_until,
    status: computedStatus(row, nowIso),
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    revisions: revisionsFor(db, row.id),
  };
}

function readOwnQuote(db, identity, rawId) {
  const id = parseId(rawId, '报价');
  const row = db.prepare(`${QUOTE_SELECT} WHERE q.id = ?`).get(id);
  if (!row) throw notFound('报价不存在。');
  if (identity.role !== 'seller' || row.seller_id !== identity.subjectId) {
    throw notFound('报价不存在或无权操作。');
  }
  return row;
}

export function listQuotes(ctx) {
  const { db, identity, query, nowIso } = ctx;
  const pickupType = (query.get('pickupType') ?? '').trim();
  if (identity.role === 'buyer' || pickupType) {
    if (identity.role !== 'buyer') throw forbidden('仅买家可以按提货方式查询可选报价。');
    return { status: 200, body: buyerQuoteSearch(ctx) };
  }
  requireRole(identity, 'seller', '仅卖家可以查看本人报价。');
  const rows = db
    .prepare(`${QUOTE_SELECT} WHERE q.seller_id = ? ORDER BY q.id DESC`)
    .all(identity.subjectId);
  return {
    status: 200,
    body: { quotes: rows.map((row) => sellerQuoteView(db, row, nowIso)) },
  };
}

function buyerQuoteSearch(ctx) {
  const { db, identity, query, nowIso, today } = ctx;
  const pickupType = (query.get('pickupType') ?? '').trim();
  if (!['DELIVERY', 'SELF_PICKUP'].includes(pickupType)) {
    throw invalid('请选择提货方式（DELIVERY 或 SELF_PICKUP）。');
  }
  let deliveryAddressId = null;
  let address = null;
  if (pickupType === 'DELIVERY') {
    deliveryAddressId = (query.get('deliveryAddressId') ?? '').trim();
    if (!deliveryAddressId) throw invalid('配送查价请选择本人可用的收货地。');
    address = db
      .prepare('SELECT id, status, buyer_id FROM delivery_addresses WHERE id = ?')
      .get(deliveryAddressId);
    if (!address || address.buyer_id !== identity.subjectId || address.status !== 'APPROVED') {
      throw invalid('收货地不可用，请选择本人已审核通过的收货地。');
    }
  }
  const empty = { pickupType, deliveryAddressId, quotes: [] };
  const buyer = db.prepare('SELECT id, status FROM buyers WHERE id = ?').get(identity.subjectId);
  if (!buyer || buyer.status !== 'APPROVED') return empty;
  const contract = db.prepare(CURRENT_CONTRACT).get(today, identity.subjectId);
  if (
    !contract ||
    contract.status !== 'ACTIVE' ||
    !['LOADED_WEIGHT', 'UNLOADED_WEIGHT'].includes(contract.settlement_basis)
  ) {
    return empty;
  }
  if (pickupType === 'SELF_PICKUP' && contract.settlement_basis !== 'LOADED_WEIGHT') {
    return empty;
  }
  const rows = db
    .prepare(
      `
    SELECT q.*, s.name AS source_site_name, s.address AS source_site_address,
           sl.name AS seller_name, r.freight_fen_per_ton, r.status AS route_status
      FROM quotes q
      JOIN source_sites s ON s.id = q.source_site_id
      JOIN sellers sl ON sl.id = q.seller_id
      LEFT JOIN routes r
        ON r.source_site_id = q.source_site_id AND r.delivery_address_id = ?
     WHERE q.status = 'ACTIVE'
       AND q.valid_until > ?
       AND q.seller_id = ?
       AND s.seller_id = q.seller_id
       AND s.status = 'ENABLED'
       AND q.available_kg - q.occupied_kg - q.sold_kg > 0
     ORDER BY q.id DESC
  `,
    )
    .all(pickupType === 'DELIVERY' ? deliveryAddressId : null, nowIso, contract.seller_id);
  const quotes = [];
  for (const row of rows) {
    let freightFenPerTon = 0;
    let arrivalFenPerTon = null;
    let unitPriceFenPerTon = row.ex_factory_fen_per_ton;
    if (pickupType === 'DELIVERY') {
      if (!row.freight_fen_per_ton && row.freight_fen_per_ton !== 0) continue;
      if (row.route_status !== 'ENABLED') continue;
      freightFenPerTon = row.freight_fen_per_ton;
      arrivalFenPerTon = safeAdd(row.ex_factory_fen_per_ton, freightFenPerTon, '到站价');
      unitPriceFenPerTon = arrivalFenPerTon;
    }
    quotes.push({
      id: row.id,
      quoteNo: row.quote_no,
      sourceSiteId: row.source_site_id,
      sourceSiteName: row.source_site_name,
      sourceSiteAddress: row.source_site_address,
      sellerId: row.seller_id,
      sellerName: row.seller_name,
      exFactoryFenPerTon: row.ex_factory_fen_per_ton,
      freightFenPerTon,
      arrivalFenPerTon,
      unitPriceFenPerTon,
      validUntil: row.valid_until,
      availableKg: row.available_kg,
      occupiedKg: row.occupied_kg,
      soldKg: row.sold_kg,
      remainingKg: row.available_kg - row.occupied_kg - row.sold_kg,
      pickupType,
    });
  }
  return { pickupType, deliveryAddressId, quotes };
}

export function createQuote(ctx) {
  const { db, identity, body, nowIso, nowMs } = ctx;
  requireRole(identity, 'seller', '仅卖家可以发布报价。');
  const data = requireObject(
    body,
    ['sourceSiteId', 'exFactoryYuanPerTon', 'validUntil', 'availableTons'],
    '报价',
  );
  const sourceSiteId = requireText(data.sourceSiteId, '货源', { min: 1, max: 80 });
  const exFactoryFenPerTon = parseYuanToFen(data.exFactoryYuanPerTon, '出厂价（元/吨）');
  const validUntilDate = parseTime(data.validUntil, '报价有效期');
  const availableKg = parseTonsToKg(data.availableTons, '可供吨数');
  if (validUntilDate.getTime() <= nowMs) throw invalid('报价有效期必须晚于当前时间。');
  const validUntil = validUntilDate.toISOString();
  return withTransaction(db, () => {
    const site = db
      .prepare('SELECT id, seller_id, status FROM source_sites WHERE id = ?')
      .get(sourceSiteId);
    if (!site || site.seller_id !== identity.subjectId) throw notFound('货源地不存在。');
    if (site.status !== 'ENABLED') throw invalid('货源地已停用，不能发布报价。');
    const quoteNo = generateCode(db, 'quotes', 'quote_no', 'QT', nowMs, 6);
    const superseded = db
      .prepare(
        `
      SELECT id, quote_no FROM quotes
       WHERE source_site_id = ? AND seller_id = ? AND status = 'ACTIVE' AND valid_until > ?
       ORDER BY id DESC
    `,
      )
      .all(sourceSiteId, identity.subjectId, nowIso);
    db.prepare(
      `
      UPDATE quotes SET status = 'SUPERSEDED', updated_at = ?
       WHERE source_site_id = ? AND seller_id = ? AND status = 'ACTIVE' AND valid_until > ?
    `,
    ).run(nowIso, sourceSiteId, identity.subjectId, nowIso);
    const info = db
      .prepare(
        `
      INSERT INTO quotes (
        quote_no, seller_id, source_site_id, ex_factory_fen_per_ton, available_kg,
        occupied_kg, sold_kg, valid_until, status, created_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 0, 0, ?, 'ACTIVE', ?, ?, ?)
    `,
      )
      .run(
        quoteNo,
        identity.subjectId,
        sourceSiteId,
        exFactoryFenPerTon,
        availableKg,
        validUntil,
        identity.id,
        nowIso,
        nowIso,
      );
    const row = db.prepare(`${QUOTE_SELECT} WHERE q.id = ?`).get(Number(info.lastInsertRowid));
    const supersededQuote = superseded[0] ?? null;
    return {
      status: 201,
      body: {
        ...sellerQuoteView(db, row, nowIso),
        superseded: supersededQuote
          ? { id: supersededQuote.id, quoteNo: supersededQuote.quote_no }
          : null,
      },
    };
  });
}

export function updateQuote(ctx) {
  const { db, identity, body, params, nowIso, nowMs } = ctx;
  requireRole(identity, 'seller', '仅卖家可以修改报价。');
  const data = requireObject(body, ['exFactoryYuanPerTon', 'validUntil', 'availableTons'], '报价');
  if (
    data.exFactoryYuanPerTon === undefined &&
    data.validUntil === undefined &&
    data.availableTons === undefined
  ) {
    throw invalid('请至少修改出厂价、有效期或可供吨数中的一项。');
  }
  return withTransaction(db, () => {
    const current = readOwnQuote(db, identity, params.id);
    if (current.status === 'SUPERSEDED') {
      throw stateConflict('报价已被同货源地新报价覆盖，不能修改。');
    }
    if (current.valid_until <= nowIso)
      throw stateConflict('报价已过期，不能修改，请重新发布报价。');
    const before = {
      exFactoryFenPerTon: current.ex_factory_fen_per_ton,
      validUntil: current.valid_until,
      availableKg: current.available_kg,
    };
    const next = { ...before };
    if (data.exFactoryYuanPerTon !== undefined) {
      next.exFactoryFenPerTon = parseYuanToFen(data.exFactoryYuanPerTon, '出厂价（元/吨）');
    }
    if (data.availableTons !== undefined) {
      next.availableKg = parseTonsToKg(data.availableTons, '可供吨数');
      const minimumKg = current.occupied_kg + current.sold_kg;
      if (next.availableKg < minimumKg) {
        throw conflict(
          'CONFLICT',
          '可供吨数不能小于占用中与已成交之和（当前至少需要 ' + minimumKg + ' kg）。',
          {
            occupiedKg: current.occupied_kg,
            soldKg: current.sold_kg,
            minimumAvailableKg: minimumKg,
          },
        );
      }
    }
    if (data.validUntil !== undefined) {
      const date = parseTime(data.validUntil, '报价有效期');
      if (date.getTime() <= nowMs) throw invalid('报价有效期必须晚于当前时间。');
      next.validUntil = date.toISOString();
    }
    db.prepare(
      `
      UPDATE quotes
         SET ex_factory_fen_per_ton = ?, valid_until = ?, available_kg = ?, updated_at = ?
       WHERE id = ?
    `,
    ).run(next.exFactoryFenPerTon, next.validUntil, next.availableKg, nowIso, current.id);
    db.prepare(
      `
      INSERT INTO quote_revisions (quote_id, before_json, after_json, changed_by, changed_at)
      VALUES (?, ?, ?, ?, ?)
    `,
    ).run(current.id, JSON.stringify(before), JSON.stringify(next), identity.id, nowIso);
    const row = db.prepare(`${QUOTE_SELECT} WHERE q.id = ?`).get(current.id);
    return { status: 200, body: sellerQuoteView(db, row, nowIso) };
  });
}
