import { randomUUID } from 'node:crypto';
import { beijingDay, currentContracts, findIdentity } from './bootstrap.js';

const MAX_EX_FACTORY_FEN_PER_TON = 100_000_000;
const ISO_DATETIME_WITH_TZ =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(?:Z|[+-]\d{2}:\d{2})$/;

export class QuoteError extends Error {
  constructor(status, code, message, headers) {
    super(message);
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

function invalid(message) {
  throw new QuoteError(400, 'INVALID_INPUT', message);
}

function requireIdentity(db, authorization) {
  const identity = findIdentity(db, authorization);
  if (!identity) {
    throw new QuoteError(401, 'UNAUTHORIZED', '请选择有效的课堂身份。', {
      'WWW-Authenticate': 'Bearer',
    });
  }
  return identity;
}

async function readJsonBody(request) {
  if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new QuoteError(415, 'UNSUPPORTED_MEDIA_TYPE', '请提交 JSON 格式的报价资料。');
  }
  let size = 0;
  const chunks = [];
  for await (const part of request) {
    size += part.length;
    if (size > 16384) throw new QuoteError(413, 'TOO_LARGE', '提交的报价资料过长。');
    chunks.push(part);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString());
  } catch {
    invalid('无法读取提交的 JSON。');
  }
}

function checkAllowedFields(data, allowed) {
  if (
    !data ||
    typeof data !== 'object' ||
    Array.isArray(data) ||
    Object.keys(data).some((key) => !allowed.includes(key))
  ) {
    invalid('提交的报价字段不正确。');
  }
}

function parseIdempotencyKey(request) {
  const raw = request.headers['idempotency-key'];
  if (raw === undefined) return null;
  if (typeof raw !== 'string') invalid('提交防重标识格式不正确。');
  const key = raw.trim();
  if (!key || key.length > 128 || key.includes('\r') || key.includes('\n') || key.includes('\0')) {
    invalid('提交防重标识请填写 1 至 128 个有效字符。');
  }
  return key;
}

function parseValidUntil(value, nowMs) {
  if (typeof value !== 'string') invalid('请填写有效的报价有效期截止时间。');
  const trimmed = value.trim();
  const match = ISO_DATETIME_WITH_TZ.exec(trimmed);
  if (!match) invalid('请填写包含时区的有效 ISO 8601 截止时间。');

  const [, year, month, day, hour, minute, second = '00'] = match;
  const calendarDate = `${year}-${month}-${day}`;
  const checkDate = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  if (
    checkDate.toISOString().slice(0, 10) !== calendarDate ||
    Number(hour) > 23 ||
    Number(minute) > 59 ||
    Number(second) > 59
  ) {
    invalid('请填写有效的日期与时间。');
  }

  const timestamp = Date.parse(trimmed);
  if (!Number.isFinite(timestamp)) invalid('请填写有效的报价有效期截止时间。');
  if (timestamp <= nowMs) invalid('报价有效期必须晚于当前时间。');
  return new Date(timestamp).toISOString();
}

function nextQuoteCode(db) {
  const row = db
    .prepare(
      `
      SELECT COALESCE(MAX(CAST(SUBSTR(code, 5) AS INTEGER)), 0) AS maxNumber
        FROM quotes
       WHERE code GLOB 'QTE-[0-9]*'
    `,
    )
    .get();
  return 'QTE-' + String(row.maxNumber + 1).padStart(3, '0');
}

function latestActiveContractExpiresAt(db, sellerId, today) {
  const row = db
    .prepare(
      `
      SELECT MAX(c.expires_at) AS maxExpiresAt
        FROM (${currentContracts}) c
        JOIN buyers b ON b.id = c.buyer_id
       WHERE c.seller_id = ? AND c.status = 'ACTIVE' AND b.status = 'APPROVED'
    `,
    )
    .get(today, sellerId);
  return row?.maxExpiresAt ?? null;
}

function activeRouteCountsBySource(db, sellerId, today) {
  const rows = db
    .prepare(
      `
      SELECT r.source_site_id AS sourceSiteId, COUNT(*) AS count
        FROM routes r
        JOIN source_sites s ON s.id = r.source_site_id
        JOIN delivery_addresses a ON a.id = r.delivery_address_id
        JOIN buyers b ON b.id = a.buyer_id
        JOIN (${currentContracts}) c ON c.buyer_id = b.id AND c.seller_id = s.seller_id
       WHERE s.seller_id = ? AND s.status = 'ENABLED'
         AND r.status = 'ENABLED' AND a.status = 'APPROVED'
         AND b.status = 'APPROVED' AND c.status = 'ACTIVE'
       GROUP BY r.source_site_id
    `,
    )
    .all(today, sellerId);
  return new Map(rows.map((row) => [row.sourceSiteId, row.count]));
}

function computeQuoteStatus(
  { storedStatus, sourceSiteStatus, validUntil, activeRouteCount },
  nowIso,
) {
  if (storedStatus === 'SUPERSEDED') return 'SUPERSEDED';
  if (storedStatus === 'REVOKED') return 'REVOKED';
  if (sourceSiteStatus !== 'ENABLED') return 'SOURCE_DISABLED';
  if (validUntil <= nowIso) return 'EXPIRED';
  if (activeRouteCount <= 0) return 'UNROUTABLE';
  return 'ACTIVE';
}

function formatSellerQuote(row, routeCounts, nowIso) {
  const activeRouteCount =
    row.sourceSiteStatus === 'ENABLED' ? (routeCounts.get(row.sourceSiteId) ?? 0) : 0;
  return {
    id: row.id,
    code: row.code,
    sourceSiteId: row.sourceSiteId,
    sourceSiteCode: row.sourceSiteCode,
    sourceSiteName: row.sourceSiteName,
    sourceSiteStatus: row.sourceSiteStatus,
    exFactoryFenPerTon: row.exFactoryFenPerTon,
    validUntil: row.validUntil,
    createdAt: row.createdAt,
    status: computeQuoteStatus(
      {
        storedStatus: row.storedStatus,
        sourceSiteStatus: row.sourceSiteStatus,
        validUntil: row.validUntil,
        activeRouteCount,
      },
      nowIso,
    ),
    activeRouteCount,
  };
}

export async function createQuote(db, request, { readOnly = false } = {}) {
  if (readOnly) {
    throw new QuoteError(403, 'READ_ONLY', '当前实例仅供查看。');
  }
  const identity = requireIdentity(db, request.headers.authorization);
  if (identity.role !== 'seller') {
    throw new QuoteError(403, 'FORBIDDEN', '只有卖家身份可以发布报价。');
  }

  const idempotencyKey = parseIdempotencyKey(request);
  const data = await readJsonBody(request);
  checkAllowedFields(data, ['sourceSiteId', 'exFactoryFenPerTon', 'validUntil']);

  const sourceSiteId = typeof data.sourceSiteId === 'string' ? data.sourceSiteId.trim() : '';
  if (!sourceSiteId) invalid('请选择货源地。');

  const exFactoryFenPerTon = data.exFactoryFenPerTon;
  if (
    !Number.isSafeInteger(exFactoryFenPerTon) ||
    exFactoryFenPerTon <= 0 ||
    exFactoryFenPerTon > MAX_EX_FACTORY_FEN_PER_TON
  ) {
    invalid('出厂价请填写大于 0 且不超过 1,000,000.00 元/吨的正整数分。');
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const validUntil = parseValidUntil(data.validUntil, nowMs);
  const today = beijingDay();

  db.exec('BEGIN IMMEDIATE');
  try {
    if (idempotencyKey) {
      const existing = db
        .prepare(
          `
          SELECT q.id, q.code, q.source_site_id AS sourceSiteId,
                 s.code AS sourceSiteCode, s.name AS sourceSiteName, s.status AS sourceSiteStatus,
                 q.ex_factory_fen_per_ton AS exFactoryFenPerTon,
                 q.valid_until AS validUntil, q.created_at AS createdAt,
                 q.status AS storedStatus
            FROM quotes q
            JOIN source_sites s ON s.id = q.source_site_id
           WHERE q.seller_id = ? AND q.idempotency_key = ?
        `,
        )
        .get(identity.subjectId, idempotencyKey);
      if (existing) {
        if (
          existing.sourceSiteId !== sourceSiteId ||
          existing.exFactoryFenPerTon !== exFactoryFenPerTon ||
          existing.validUntil !== validUntil
        ) {
          throw new QuoteError(
            409,
            'CONFLICT',
            '重复的提交标识与原报价内容不一致，请刷新页面后重新发布。',
          );
        }
        const routeCounts = activeRouteCountsBySource(db, identity.subjectId, today);
        db.exec('COMMIT');
        return { created: false, quote: formatSellerQuote(existing, routeCounts, nowIso) };
      }
    }

    const site = db
      .prepare(
        `
        SELECT id, code, name, status
          FROM source_sites
         WHERE id = ? AND seller_id = ?
      `,
      )
      .get(sourceSiteId, identity.subjectId);
    if (!site) {
      throw new QuoteError(404, 'NOT_FOUND', '货源地不存在或不属于当前卖家。');
    }
    if (site.status !== 'ENABLED') {
      throw new QuoteError(
        409,
        'CONFLICT',
        '已停用的货源地不能发布报价，请先启用货源地或选择其他货源地。',
      );
    }

    const maxExpiresAt = latestActiveContractExpiresAt(db, identity.subjectId, today);
    if (!maxExpiresAt) {
      throw new QuoteError(409, 'CONFLICT', '当前没有生效中的购销合同，暂不能发布报价。');
    }
    const contractEndMs = Date.parse(maxExpiresAt + 'T23:59:59.999+08:00');
    if (Date.parse(validUntil) > contractEndMs) {
      invalid('报价有效期不能晚于生效合同到期日（北京时间 ' + maxExpiresAt + ' 23:59）。');
    }

    db.prepare(
      `
      UPDATE quotes
         SET status = 'SUPERSEDED', voided_at = ?
       WHERE seller_id = ? AND source_site_id = ? AND status = 'ACTIVE'
    `,
    ).run(nowIso, identity.subjectId, site.id);

    const id = 'quote-' + randomUUID();
    const code = nextQuoteCode(db);
    db.prepare(
      `
      INSERT INTO quotes (
        id, code, seller_id, source_site_id, ex_factory_fen_per_ton,
        valid_until, status, idempotency_key, created_at
      )
      VALUES (?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?)
    `,
    ).run(
      id,
      code,
      identity.subjectId,
      site.id,
      exFactoryFenPerTon,
      validUntil,
      idempotencyKey,
      nowIso,
    );

    const routeCounts = activeRouteCountsBySource(db, identity.subjectId, today);
    db.exec('COMMIT');

    return {
      created: true,
      quote: formatSellerQuote(
        {
          id,
          code,
          sourceSiteId: site.id,
          sourceSiteCode: site.code,
          sourceSiteName: site.name,
          sourceSiteStatus: site.status,
          exFactoryFenPerTon,
          validUntil,
          createdAt: nowIso,
          storedStatus: 'ACTIVE',
        },
        routeCounts,
        nowIso,
      ),
    };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function readSellerQuotes(db, sellerId) {
  const nowIso = new Date().toISOString();
  const today = beijingDay();
  db.exec('BEGIN');
  try {
    const routeCounts = activeRouteCountsBySource(db, sellerId, today);
    const rows = db
      .prepare(
        `
        SELECT q.id, q.code, q.source_site_id AS sourceSiteId,
               s.code AS sourceSiteCode, s.name AS sourceSiteName, s.status AS sourceSiteStatus,
               q.ex_factory_fen_per_ton AS exFactoryFenPerTon,
               q.valid_until AS validUntil, q.created_at AS createdAt,
               q.status AS storedStatus
          FROM quotes q
          JOIN source_sites s ON s.id = q.source_site_id
         WHERE q.seller_id = ?
         ORDER BY q.created_at DESC, q.id DESC
      `,
      )
      .all(sellerId);
    db.exec('COMMIT');

    return {
      quotes: rows.map((row) => formatSellerQuote(row, routeCounts, nowIso)),
    };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function readBuyerQuotes(db, buyerId, deliveryAddressId) {
  if (!deliveryAddressId) invalid('请选择一个收货站再查询报价。');
  const nowIso = new Date().toISOString();
  const today = beijingDay();

  db.exec('BEGIN');
  try {
    const address = db
      .prepare(
        `
        SELECT id, code, name
          FROM delivery_addresses
         WHERE id = ? AND buyer_id = ? AND status = 'APPROVED'
      `,
      )
      .get(deliveryAddressId, buyerId);
    if (!address) {
      throw new QuoteError(404, 'NOT_FOUND', '收货站不存在或当前买家不可使用。');
    }

    const rows = db
      .prepare(
        `
        SELECT q.id, q.code, q.seller_id AS sellerId, se.name AS sellerName,
               q.source_site_id AS sourceSiteId, s.code AS sourceSiteCode, s.name AS sourceSiteName,
               s.province, s.city, s.district,
               r.id AS routeId, r.code AS routeCode, r.delivery_address_id AS deliveryAddressId,
               q.ex_factory_fen_per_ton AS exFactoryFenPerTon,
               r.freight_fen_per_ton AS freightFenPerTon,
               q.valid_until AS validUntil, q.created_at AS createdAt
          FROM quotes q
          JOIN sellers se ON se.id = q.seller_id
          JOIN source_sites s ON s.id = q.source_site_id AND s.seller_id = q.seller_id
          JOIN routes r ON r.source_site_id = q.source_site_id AND r.delivery_address_id = ?
          JOIN buyers b ON b.id = ?
          JOIN (${currentContracts}) c ON c.buyer_id = b.id AND c.seller_id = q.seller_id
         WHERE q.status = 'ACTIVE'
           AND b.status = 'APPROVED'
           AND c.status = 'ACTIVE'
           AND s.status = 'ENABLED'
           AND r.status = 'ENABLED'
           AND q.valid_until > ?
         ORDER BY (q.ex_factory_fen_per_ton + r.freight_fen_per_ton) ASC, q.created_at DESC, q.id DESC
      `,
      )
      .all(deliveryAddressId, buyerId, today, nowIso);
    db.exec('COMMIT');

    return {
      deliveryAddress: {
        id: address.id,
        code: address.code,
        name: address.name,
      },
      quotes: rows.map((row) => ({
        id: row.id,
        code: row.code,
        sellerId: row.sellerId,
        sellerName: row.sellerName,
        sourceSiteId: row.sourceSiteId,
        sourceSiteCode: row.sourceSiteCode,
        sourceSiteName: row.sourceSiteName,
        sourceRegion: {
          province: row.province,
          city: row.city,
          district: row.district,
        },
        routeId: row.routeId,
        routeCode: row.routeCode,
        deliveryAddressId: row.deliveryAddressId,
        exFactoryFenPerTon: row.exFactoryFenPerTon,
        freightFenPerTon: row.freightFenPerTon,
        deliveredFenPerTon: row.exFactoryFenPerTon + row.freightFenPerTon,
        validUntil: row.validUntil,
        createdAt: row.createdAt,
      })),
    };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function readQuotes(db, request) {
  const identity = requireIdentity(db, request.headers.authorization);
  if (identity.role === 'seller') {
    return readSellerQuotes(db, identity.subjectId);
  }
  if (identity.role === 'buyer') {
    const queryIndex = request.url.indexOf('?');
    const params = new URLSearchParams(queryIndex >= 0 ? request.url.slice(queryIndex) : '');
    const deliveryAddressId = params.get('deliveryAddressId')?.trim() ?? '';
    return readBuyerQuotes(db, identity.subjectId, deliveryAddressId);
  }
  throw new QuoteError(403, 'FORBIDDEN', '当前身份无权查询报价。');
}
