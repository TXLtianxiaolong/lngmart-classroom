import { randomUUID } from 'node:crypto';
import { beijingDay, currentContracts, findIdentity } from './bootstrap.js';

const MAX_BODY_BYTES = 16384;
const ALLOWED_CREATE_FIELDS = ['quoteId', 'deliveryAddressId', 'plannedTons', 'requiredArrivalAt'];
const ALLOWED_START_FIELDS = ['vehiclePlate', 'sealNo'];
const ALLOWED_FULFILL_FIELDS = [
  'loadedTons',
  'unloadedTons',
  'loadingVoucherNo',
  'unloadingVoucherNo',
  'vehiclePlate',
  'sealNo',
  'fulfillmentNote',
];
const DECIMAL_TONS = /^(\d+)(?:\.(\d{1,2}))?$/;
const ISO_DATETIME_WITH_TZ =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(?:Z|[+-]\d{2}:\d{2})$/;
const wholeYuan = new Intl.NumberFormat('zh-CN');

const ORDER_SELECT = `
  SELECT o.id, o.order_no AS orderNo, o.status,
         o.buyer_id AS buyerId, b.name AS buyerName,
         o.seller_id AS sellerId, se.name AS sellerName,
         o.account_id AS accountId,
         o.quote_id AS quoteId, q.code AS quoteCode,
         o.source_site_id AS sourceSiteId, s.code AS sourceSiteCode, s.name AS sourceSiteName,
         o.delivery_address_id AS deliveryAddressId, a.code AS deliveryAddressCode,
         a.name AS deliveryAddressName, a.address AS deliveryAddress,
         o.route_id AS routeId, r.code AS routeCode,
         o.settlement_basis AS settlementBasis,
         o.ex_factory_fen_per_ton AS exFactoryFenPerTon,
         o.freight_fen_per_ton AS freightFenPerTon,
         o.delivered_fen_per_ton AS deliveredFenPerTon,
         o.planned_tons_hundredths AS plannedTonsHundredths,
         o.estimated_fen AS estimatedFen,
         o.frozen_fen AS frozenFen,
         o.required_arrival_at AS requiredArrivalAt,
         o.created_at AS createdAt,
         o.accepted_at AS acceptedAt,
         o.started_at AS startedAt,
         o.fulfilled_at AS fulfilledAt,
         o.buyer_confirmed_at AS buyerConfirmedAt,
         o.seller_confirmed_at AS sellerConfirmedAt,
         o.loaded_tons_hundredths AS loadedTonsHundredths,
         o.unloaded_tons_hundredths AS unloadedTonsHundredths,
         o.settlement_tons_hundredths AS settlementTonsHundredths,
         o.settlement_fen AS settlementFen,
         o.loading_voucher_no AS loadingVoucherNo,
         o.unloading_voucher_no AS unloadingVoucherNo,
         o.vehicle_plate AS vehiclePlate,
         o.seal_no AS sealNo,
         o.fulfillment_note AS fulfillmentNote
    FROM orders o
    JOIN buyers b ON b.id = o.buyer_id
    JOIN sellers se ON se.id = o.seller_id
    JOIN quotes q ON q.id = o.quote_id
    JOIN source_sites s ON s.id = o.source_site_id
    JOIN delivery_addresses a ON a.id = o.delivery_address_id
    JOIN routes r ON r.id = o.route_id
`;

export class OrderError extends Error {
  constructor(status, code, message, headers) {
    super(message);
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

function invalid(message) {
  throw new OrderError(400, 'INVALID_INPUT', message);
}

function formatFenYuan(fen) {
  const cents = BigInt(fen);
  const absolute = cents < 0n ? -cents : cents;
  const fraction = String(absolute % 100n).padStart(2, '0');
  return (cents < 0n ? '-' : '') + wholeYuan.format(absolute / 100n) + '.' + fraction;
}

export function parsePlannedTonsToHundredths(raw) {
  let text;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0 || raw > 500) return null;
    text = String(raw);
  } else if (typeof raw === 'string') {
    text = raw.trim();
  } else {
    return null;
  }

  const match = DECIMAL_TONS.exec(text);
  if (!match) return null;

  const whole = Number(match[1]);
  const fraction = Number((match[2] ?? '').padEnd(2, '0'));
  if (!Number.isSafeInteger(whole) || whole > 500) return null;

  const hundredths = whole * 100 + fraction;
  if (!Number.isSafeInteger(hundredths) || hundredths < 10 || hundredths > 50000) return null;
  return hundredths;
}

export function estimateOrderFen(deliveredFenPerTon, plannedTonsHundredths) {
  if (
    !Number.isSafeInteger(deliveredFenPerTon) ||
    deliveredFenPerTon <= 0 ||
    !Number.isSafeInteger(plannedTonsHundredths) ||
    plannedTonsHundredths <= 0
  ) {
    throw new RangeError(
      'deliveredFenPerTon and plannedTonsHundredths must be positive safe integers.',
    );
  }
  const estimatedBigInt = (BigInt(deliveredFenPerTon) * BigInt(plannedTonsHundredths) + 50n) / 100n;
  const estimatedFen = Number(estimatedBigInt);
  if (
    !Number.isSafeInteger(estimatedFen) ||
    BigInt(estimatedFen) !== estimatedBigInt ||
    estimatedFen <= 0
  ) {
    throw new OrderError(400, 'INVALID_INPUT', '预计货款超出可计算范围。');
  }
  return estimatedFen;
}

function requireIdentity(db, authorization) {
  const identity = findIdentity(db, authorization);
  if (!identity) {
    throw new OrderError(401, 'UNAUTHORIZED', '请选择有效的课堂身份。', {
      'WWW-Authenticate': 'Bearer',
    });
  }
  return identity;
}

async function readRequestBuffer(request) {
  let size = 0;
  const chunks = [];
  for await (const part of request) {
    size += part.length;
    if (size > MAX_BODY_BYTES) {
      throw new OrderError(413, 'TOO_LARGE', '提交的订单资料过长。');
    }
    chunks.push(part);
  }
  return Buffer.concat(chunks);
}

async function readJsonBody(request) {
  if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new OrderError(415, 'UNSUPPORTED_MEDIA_TYPE', '请提交 JSON 格式的订单资料。');
  }
  const buffer = await readRequestBuffer(request);
  try {
    return JSON.parse(buffer.toString('utf8'));
  } catch {
    invalid('无法读取提交的 JSON。');
  }
}

async function readOptionalJsonBody(request) {
  const buffer = await readRequestBuffer(request);
  const rawText = buffer.toString('utf8');
  if (rawText.trim() === '') {
    return {};
  }
  if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new OrderError(415, 'UNSUPPORTED_MEDIA_TYPE', '请提交 JSON 格式的订单资料。');
  }
  try {
    return JSON.parse(rawText);
  } catch {
    invalid('无法读取提交的 JSON。');
  }
}

function hasControlChar(text, { allowNewline = false } = {}) {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (allowNewline && (code === 10 || code === 13)) continue;
    if (code < 32 || code === 127) return true;
  }
  return false;
}

function parseOptionalTextField(data, fieldName, label, maxLength, { allowNewline = false } = {}) {
  if (!Object.hasOwn(data, fieldName)) {
    return { provided: false, value: null };
  }
  const raw = data[fieldName];
  if (typeof raw !== 'string') {
    invalid(`${label}必须为文本字符串。`);
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { provided: true, value: null };
  }
  if (trimmed.length > maxLength || hasControlChar(trimmed, { allowNewline })) {
    invalid(`${label}请填写不超过 ${maxLength} 个有效字符。`);
  }
  return { provided: true, value: trimmed };
}

function parseRequiredVoucherNo(raw, label) {
  if (typeof raw !== 'string') {
    invalid(`${label}必须为非空文本字符串。`);
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 64 || hasControlChar(trimmed)) {
    invalid(`${label}请填写 1 至 64 个有效字符。`);
  }
  return trimmed;
}

function checkAllowedFields(data, allowed) {
  if (
    !data ||
    typeof data !== 'object' ||
    Array.isArray(data) ||
    Object.keys(data).some((key) => !allowed.includes(key))
  ) {
    invalid('提交的订单字段不正确。');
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

function parseRequiredArrivalAt(value, nowMs) {
  if (typeof value !== 'string') invalid('请填写有效的要求到站时间。');
  const trimmed = value.trim();
  const match = ISO_DATETIME_WITH_TZ.exec(trimmed);
  if (!match) invalid('请填写包含时区的有效 ISO 8601 要求到站时间。');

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
  if (!Number.isFinite(timestamp)) invalid('请填写有效的要求到站时间。');
  if (timestamp <= nowMs) invalid('要求到站时间必须晚于当前时间。');
  return new Date(timestamp).toISOString();
}

function nextOrderCode(db) {
  const row = db
    .prepare(
      `
      SELECT COALESCE(MAX(CAST(SUBSTR(order_no, 5) AS INTEGER)), 0) AS maxNumber
        FROM orders
       WHERE order_no GLOB 'ORD-[0-9]*'
    `,
    )
    .get();
  return 'ORD-' + String(row.maxNumber + 1).padStart(3, '0');
}

function formatOrder(row) {
  return {
    id: row.id,
    orderNo: row.orderNo,
    status: row.status,
    buyerId: row.buyerId,
    buyerName: row.buyerName,
    sellerId: row.sellerId,
    sellerName: row.sellerName,
    quoteId: row.quoteId,
    quoteCode: row.quoteCode,
    sourceSiteId: row.sourceSiteId,
    sourceSiteCode: row.sourceSiteCode,
    sourceSiteName: row.sourceSiteName,
    deliveryAddressId: row.deliveryAddressId,
    deliveryAddressCode: row.deliveryAddressCode,
    deliveryAddressName: row.deliveryAddressName,
    deliveryAddress: row.deliveryAddress,
    routeId: row.routeId,
    routeCode: row.routeCode,
    settlementBasis: row.settlementBasis,
    exFactoryFenPerTon: row.exFactoryFenPerTon,
    freightFenPerTon: row.freightFenPerTon,
    deliveredFenPerTon: row.deliveredFenPerTon,
    plannedTons: row.plannedTonsHundredths / 100,
    plannedTonsHundredths: row.plannedTonsHundredths,
    estimatedFen: row.estimatedFen,
    frozenFen: row.frozenFen,
    requiredArrivalAt: row.requiredArrivalAt,
    createdAt: row.createdAt,
    acceptedAt: row.acceptedAt ?? null,
    startedAt: row.startedAt ?? null,
    fulfilledAt: row.fulfilledAt ?? null,
    buyerConfirmedAt: row.buyerConfirmedAt ?? null,
    sellerConfirmedAt: row.sellerConfirmedAt ?? null,
    settledFen: row.status === 'COMPLETED' ? row.settlementFen : null,
    loadedTons: row.loadedTonsHundredths == null ? null : row.loadedTonsHundredths / 100,
    loadedTonsHundredths: row.loadedTonsHundredths ?? null,
    unloadedTons: row.unloadedTonsHundredths == null ? null : row.unloadedTonsHundredths / 100,
    unloadedTonsHundredths: row.unloadedTonsHundredths ?? null,
    settlementTons:
      row.settlementTonsHundredths == null ? null : row.settlementTonsHundredths / 100,
    settlementTonsHundredths: row.settlementTonsHundredths ?? null,
    settlementFen: row.settlementFen ?? null,
    loadingVoucherNo: row.loadingVoucherNo ?? null,
    unloadingVoucherNo: row.unloadingVoucherNo ?? null,
    vehiclePlate: row.vehiclePlate ?? null,
    sealNo: row.sealNo ?? null,
    fulfillmentNote: row.fulfillmentNote ?? null,
  };
}

function formatAccount(row) {
  return {
    id: row.id,
    buyerId: row.buyerId,
    buyerName: row.buyerName,
    status: row.status,
    totalFen: row.totalFen,
    reservedFen: row.reservedFen,
    availableFen: row.totalFen - row.reservedFen,
  };
}

export async function createOrder(db, request, { readOnly = false } = {}) {
  if (readOnly) {
    throw new OrderError(403, 'READ_ONLY', '当前实例仅供查看。');
  }
  const identity = requireIdentity(db, request.headers.authorization);
  if (identity.role !== 'buyer') {
    throw new OrderError(403, 'FORBIDDEN', '只有买家身份可以提交采购订单。');
  }

  const idempotencyKey = parseIdempotencyKey(request);
  const data = await readJsonBody(request);
  checkAllowedFields(data, ALLOWED_CREATE_FIELDS);

  const quoteId = typeof data.quoteId === 'string' ? data.quoteId.trim() : '';
  if (!quoteId) invalid('请选择有效报价。');

  const deliveryAddressId =
    typeof data.deliveryAddressId === 'string' ? data.deliveryAddressId.trim() : '';
  if (!deliveryAddressId) invalid('请选择收货站。');

  const plannedTonsHundredths = parsePlannedTonsToHundredths(data.plannedTons);
  if (plannedTonsHundredths === null) {
    invalid('采购吨数请填写 0.1 至 500 吨之间、最多两位小数的正数。');
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const requiredArrivalAt = parseRequiredArrivalAt(data.requiredArrivalAt, nowMs);
  const today = beijingDay();

  db.exec('BEGIN IMMEDIATE');
  try {
    if (idempotencyKey) {
      const existing = db
        .prepare(`${ORDER_SELECT} WHERE o.buyer_id = ? AND o.idempotency_key = ?`)
        .get(identity.subjectId, idempotencyKey);
      if (existing) {
        if (
          existing.quoteId === quoteId &&
          existing.deliveryAddressId === deliveryAddressId &&
          existing.plannedTonsHundredths === plannedTonsHundredths &&
          existing.requiredArrivalAt === requiredArrivalAt
        ) {
          const currentAccount = db
            .prepare(
              `
              SELECT a.id, a.buyer_id AS buyerId, b.name AS buyerName, a.status,
                     a.total_fen AS totalFen, a.reserved_fen AS reservedFen
                FROM accounts a
                JOIN buyers b ON b.id = a.buyer_id
               WHERE a.id = ?
            `,
            )
            .get(existing.accountId);
          db.exec('COMMIT');
          return {
            created: false,
            order: formatOrder(existing),
            account: formatAccount(currentAccount),
          };
        }
        throw new OrderError(409, 'CONFLICT', '重复的提交标识与原订单内容不一致，请刷新后重试。');
      }
    }

    const address = db
      .prepare(
        `
        SELECT id, code, name, address
          FROM delivery_addresses
         WHERE id = ? AND buyer_id = ? AND status = 'APPROVED'
      `,
      )
      .get(deliveryAddressId, identity.subjectId);
    if (!address) {
      throw new OrderError(404, 'NOT_FOUND', '收货站不存在或当前买家不可使用。');
    }

    const buyer = db
      .prepare('SELECT id, name, status FROM buyers WHERE id = ?')
      .get(identity.subjectId);
    if (!buyer || buyer.status !== 'APPROVED') {
      throw new OrderError(409, 'CONFLICT', '当前买家企业未审核通过，不能提交订单。');
    }

    const accountRow = db
      .prepare(
        `
        SELECT id, buyer_id AS buyerId, status,
               total_fen AS totalFen, reserved_fen AS reservedFen
          FROM accounts
         WHERE buyer_id = ?
      `,
      )
      .get(buyer.id);
    if (!accountRow) {
      throw new OrderError(409, 'CONFLICT', '当前买家尚未开立资金账户，不能提交订单。');
    }
    if (accountRow.status !== 'ACTIVE') {
      throw new OrderError(409, 'CONFLICT', '当前买家资金账户状态异常，不能提交订单。');
    }

    const quote = db
      .prepare(
        `
        SELECT q.id, q.code, q.seller_id AS sellerId, se.name AS sellerName,
               q.source_site_id AS sourceSiteId,
               q.ex_factory_fen_per_ton AS exFactoryFenPerTon,
               q.valid_until AS validUntil, q.status
          FROM quotes q
          JOIN sellers se ON se.id = q.seller_id
         WHERE q.id = ?
      `,
      )
      .get(quoteId);
    if (!quote) {
      throw new OrderError(404, 'NOT_FOUND', '报价不存在。');
    }
    if (quote.status !== 'ACTIVE' || quote.validUntil <= nowIso) {
      throw new OrderError(409, 'CONFLICT', '该报价已失效或已过期，请刷新后重新选价。');
    }

    const sourceSite = db
      .prepare(
        `
        SELECT id, code, name
          FROM source_sites
         WHERE id = ? AND seller_id = ? AND status = 'ENABLED'
      `,
      )
      .get(quote.sourceSiteId, quote.sellerId);
    if (!sourceSite) {
      throw new OrderError(409, 'CONFLICT', '该报价对应货源地已停用，不能下单。');
    }

    const route = db
      .prepare(
        `
        SELECT id, code, freight_fen_per_ton AS freightFenPerTon
          FROM routes
         WHERE source_site_id = ? AND delivery_address_id = ? AND status = 'ENABLED'
      `,
      )
      .get(sourceSite.id, address.id);
    if (!route) {
      throw new OrderError(409, 'CONFLICT', '该货源地没有通往所选收货站的可用线路，不能下单。');
    }

    const contract = db
      .prepare(
        `
        SELECT id, settlement_basis AS settlementBasis
          FROM (${currentContracts})
         WHERE buyer_id = ? AND seller_id = ? AND status = 'ACTIVE'
      `,
      )
      .get(today, buyer.id, quote.sellerId);
    if (!contract) {
      throw new OrderError(409, 'CONFLICT', '当前与该卖家没有生效中的购销合同，不能下单。');
    }

    const deliveredFenPerTon = quote.exFactoryFenPerTon + route.freightFenPerTon;
    if (!Number.isSafeInteger(deliveredFenPerTon) || deliveredFenPerTon <= 0) {
      invalid('到站单价超出可计算范围。');
    }
    const estimatedFen = estimateOrderFen(deliveredFenPerTon, plannedTonsHundredths);
    const newReservedFen = accountRow.reservedFen + estimatedFen;
    if (
      !Number.isSafeInteger(accountRow.totalFen) ||
      !Number.isSafeInteger(accountRow.reservedFen) ||
      !Number.isSafeInteger(newReservedFen)
    ) {
      invalid('冻结后账户余额超出可计算范围。');
    }

    const availableFen = accountRow.totalFen - accountRow.reservedFen;
    if (availableFen < estimatedFen) {
      throw new OrderError(
        409,
        'INSUFFICIENT_BALANCE',
        '可用余额不足：本单预计货款 ' +
          formatFenYuan(estimatedFen) +
          ' 元，当前可用余额 ' +
          formatFenYuan(availableFen) +
          ' 元，还差 ' +
          formatFenYuan(estimatedFen - availableFen) +
          ' 元。',
      );
    }

    const id = 'order-' + randomUUID();
    const orderNo = nextOrderCode(db);
    const ledgerId = 'ledger-' + randomUUID();

    db.prepare(
      `
      INSERT INTO orders (
        id, order_no, buyer_id, seller_id, account_id, contract_id, quote_id,
        source_site_id, delivery_address_id, route_id, settlement_basis,
        ex_factory_fen_per_ton, freight_fen_per_ton, delivered_fen_per_ton,
        planned_tons_hundredths, estimated_fen, frozen_fen, required_arrival_at,
        status, idempotency_key, created_by, created_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_ACCEPTANCE', ?, ?, ?)
    `,
    ).run(
      id,
      orderNo,
      buyer.id,
      quote.sellerId,
      accountRow.id,
      contract.id,
      quote.id,
      sourceSite.id,
      address.id,
      route.id,
      contract.settlementBasis ?? null,
      quote.exFactoryFenPerTon,
      route.freightFenPerTon,
      deliveredFenPerTon,
      plannedTonsHundredths,
      estimatedFen,
      estimatedFen,
      requiredArrivalAt,
      idempotencyKey,
      identity.id,
      nowIso,
    );

    db.prepare('UPDATE accounts SET reserved_fen = reserved_fen + ? WHERE id = ?').run(
      estimatedFen,
      accountRow.id,
    );

    db.prepare(
      `
      INSERT INTO ledger_entries (
        id, account_id, buyer_id, entry_type, reference_type, reference_id, reference_no,
        amount_fen, balance_total_fen, balance_reserved_fen, created_by, created_at
      )
      VALUES (?, ?, ?, 'FREEZE', 'ORDER', ?, ?, ?, ?, ?, ?, ?)
    `,
    ).run(
      ledgerId,
      accountRow.id,
      buyer.id,
      id,
      orderNo,
      estimatedFen,
      accountRow.totalFen,
      newReservedFen,
      identity.id,
      nowIso,
    );

    db.exec('COMMIT');

    return {
      created: true,
      order: formatOrder({
        id,
        orderNo,
        status: 'PENDING_ACCEPTANCE',
        buyerId: buyer.id,
        buyerName: buyer.name,
        sellerId: quote.sellerId,
        sellerName: quote.sellerName,
        quoteId: quote.id,
        quoteCode: quote.code,
        sourceSiteId: sourceSite.id,
        sourceSiteCode: sourceSite.code,
        sourceSiteName: sourceSite.name,
        deliveryAddressId: address.id,
        deliveryAddressCode: address.code,
        deliveryAddressName: address.name,
        deliveryAddress: address.address,
        routeId: route.id,
        routeCode: route.code,
        settlementBasis: contract.settlementBasis ?? null,
        exFactoryFenPerTon: quote.exFactoryFenPerTon,
        freightFenPerTon: route.freightFenPerTon,
        deliveredFenPerTon,
        plannedTonsHundredths,
        estimatedFen,
        frozenFen: estimatedFen,
        requiredArrivalAt,
        createdAt: nowIso,
      }),
      account: formatAccount({
        id: accountRow.id,
        buyerId: buyer.id,
        buyerName: buyer.name,
        status: accountRow.status,
        totalFen: accountRow.totalFen,
        reservedFen: newReservedFen,
      }),
    };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function readOrders(db, request, { readOnly = false } = {}) {
  const identity = requireIdentity(db, request.headers.authorization);
  if (identity.role !== 'buyer' && identity.role !== 'seller') {
    throw new OrderError(403, 'FORBIDDEN', '当前身份无权查询订单。');
  }

  db.exec('BEGIN');
  try {
    const column = identity.role === 'buyer' ? 'o.buyer_id' : 'o.seller_id';
    const rows = db
      .prepare(`${ORDER_SELECT} WHERE ${column} = ? ORDER BY o.created_at DESC, o.id DESC`)
      .all(identity.subjectId);
    db.exec('COMMIT');
    return {
      orders: rows.map(formatOrder),
      writable: !readOnly,
    };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function requireWritableRole(db, request, readOnly, role, forbiddenMessage) {
  if (readOnly) {
    throw new OrderError(403, 'READ_ONLY', '当前实例仅供查看。');
  }
  const identity = requireIdentity(db, request.headers.authorization);
  if (identity.role !== role) {
    throw new OrderError(403, 'FORBIDDEN', forbiddenMessage);
  }
  return identity;
}

function requireSellerWritable(db, request, readOnly, forbiddenMessage) {
  return requireWritableRole(db, request, readOnly, 'seller', forbiddenMessage);
}

export async function acceptOrder(db, request, orderId, { readOnly = false } = {}) {
  const identity = requireSellerWritable(db, request, readOnly, '只有卖家身份可以接单。');
  const data = await readOptionalJsonBody(request);
  checkAllowedFields(data, []);

  const normalizedOrderId = typeof orderId === 'string' ? orderId.trim() : '';
  const nowIso = new Date().toISOString();

  db.exec('BEGIN IMMEDIATE');
  try {
    const existing = normalizedOrderId
      ? db
          .prepare('SELECT id, status FROM orders WHERE id = ? AND seller_id = ?')
          .get(normalizedOrderId, identity.subjectId)
      : null;
    if (!existing) {
      throw new OrderError(404, 'NOT_FOUND', '订单不存在或当前卖家无权操作。');
    }
    if (existing.status !== 'PENDING_ACCEPTANCE') {
      throw new OrderError(409, 'CONFLICT', '只有待接单状态的订单可以接单。');
    }

    db.prepare("UPDATE orders SET status = 'ACCEPTED', accepted_at = ? WHERE id = ?").run(
      nowIso,
      existing.id,
    );

    const updated = db.prepare(`${ORDER_SELECT} WHERE o.id = ?`).get(existing.id);
    db.exec('COMMIT');
    return { order: formatOrder(updated) };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export async function startOrderFulfillment(db, request, orderId, { readOnly = false } = {}) {
  const identity = requireSellerWritable(db, request, readOnly, '只有卖家身份可以开始配送。');
  const data = await readOptionalJsonBody(request);
  checkAllowedFields(data, ALLOWED_START_FIELDS);

  const vehiclePlateField = parseOptionalTextField(data, 'vehiclePlate', '车牌号', 32);
  const sealNoField = parseOptionalTextField(data, 'sealNo', '铅封号', 64);

  const normalizedOrderId = typeof orderId === 'string' ? orderId.trim() : '';
  const nowIso = new Date().toISOString();

  db.exec('BEGIN IMMEDIATE');
  try {
    const existing = normalizedOrderId
      ? db
          .prepare(
            `
            SELECT id, status, vehicle_plate AS vehiclePlate, seal_no AS sealNo
              FROM orders
             WHERE id = ? AND seller_id = ?
          `,
          )
          .get(normalizedOrderId, identity.subjectId)
      : null;
    if (!existing) {
      throw new OrderError(404, 'NOT_FOUND', '订单不存在或当前卖家无权操作。');
    }
    if (existing.status !== 'ACCEPTED') {
      throw new OrderError(409, 'CONFLICT', '只有已接单状态的订单可以开始配送。');
    }

    const nextVehiclePlate = vehiclePlateField.provided
      ? vehiclePlateField.value
      : existing.vehiclePlate;
    const nextSealNo = sealNoField.provided ? sealNoField.value : existing.sealNo;

    db.prepare(
      `
      UPDATE orders
         SET status = 'IN_FULFILLMENT',
             started_at = ?,
             vehicle_plate = ?,
             seal_no = ?
       WHERE id = ?
    `,
    ).run(nowIso, nextVehiclePlate, nextSealNo, existing.id);

    const updated = db.prepare(`${ORDER_SELECT} WHERE o.id = ?`).get(existing.id);
    db.exec('COMMIT');
    return { order: formatOrder(updated) };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

async function writeOrderFulfillment(
  db,
  request,
  orderId,
  { readOnly = false, mode = 'create' } = {},
) {
  const isUpdate = mode === 'update';
  const identity = requireSellerWritable(
    db,
    request,
    readOnly,
    isUpdate ? '只有卖家身份可以修改装卸凭证。' : '只有卖家身份可以提交装卸凭证。',
  );
  const data = await readJsonBody(request);
  checkAllowedFields(data, ALLOWED_FULFILL_FIELDS);

  const loadedTonsHundredths = parsePlannedTonsToHundredths(data.loadedTons);
  if (loadedTonsHundredths === null) {
    invalid('实际装货净重请填写 0.1 至 500 吨之间、最多两位小数的正数。');
  }
  const unloadedTonsHundredths = parsePlannedTonsToHundredths(data.unloadedTons);
  if (unloadedTonsHundredths === null) {
    invalid('实际卸货净重请填写 0.1 至 500 吨之间、最多两位小数的正数。');
  }

  const loadingVoucherNo = parseRequiredVoucherNo(data.loadingVoucherNo, '装货凭证号');
  const unloadingVoucherNo = parseRequiredVoucherNo(data.unloadingVoucherNo, '卸货凭证号');
  const vehiclePlateField = parseOptionalTextField(data, 'vehiclePlate', '车牌号', 32);
  const sealNoField = parseOptionalTextField(data, 'sealNo', '铅封号', 64);
  const fulfillmentNoteField = parseOptionalTextField(data, 'fulfillmentNote', '履约备注', 200, {
    allowNewline: true,
  });

  const normalizedOrderId = typeof orderId === 'string' ? orderId.trim() : '';
  const nowIso = new Date().toISOString();
  const expectedStatus = isUpdate ? 'PENDING_BUYER_CONFIRM' : 'IN_FULFILLMENT';
  const conflictMessage = isUpdate
    ? '只有待买家确认状态的订单可以修改装卸凭证。'
    : '只有履约中状态的订单可以提交装卸凭证。';

  db.exec('BEGIN IMMEDIATE');
  try {
    const existing = normalizedOrderId
      ? db
          .prepare(
            `
            SELECT id, status, settlement_basis AS settlementBasis,
                   delivered_fen_per_ton AS deliveredFenPerTon,
                   vehicle_plate AS vehiclePlate, seal_no AS sealNo,
                   fulfillment_note AS fulfillmentNote
              FROM orders
             WHERE id = ? AND seller_id = ?
          `,
          )
          .get(normalizedOrderId, identity.subjectId)
      : null;
    if (!existing) {
      throw new OrderError(404, 'NOT_FOUND', '订单不存在或当前卖家无权操作。');
    }
    if (existing.status !== expectedStatus) {
      throw new OrderError(409, 'CONFLICT', conflictMessage);
    }

    let settlementTonsHundredths;
    if (existing.settlementBasis === 'LOADED_WEIGHT') {
      settlementTonsHundredths = loadedTonsHundredths;
    } else if (existing.settlementBasis === 'UNLOADED_WEIGHT') {
      settlementTonsHundredths = unloadedTonsHundredths;
    } else {
      throw new OrderError(409, 'CONFLICT', '合同未明确约定结算方式，无法确定本单结算量。');
    }

    const settlementFen = estimateOrderFen(existing.deliveredFenPerTon, settlementTonsHundredths);
    const nextVehiclePlate = vehiclePlateField.provided
      ? vehiclePlateField.value
      : existing.vehiclePlate;
    const nextSealNo = sealNoField.provided ? sealNoField.value : existing.sealNo;
    const nextFulfillmentNote = fulfillmentNoteField.provided
      ? fulfillmentNoteField.value
      : existing.fulfillmentNote;

    db.prepare(
      `
      UPDATE orders
         SET status = 'PENDING_BUYER_CONFIRM',
             fulfilled_at = ?,
             loaded_tons_hundredths = ?,
             unloaded_tons_hundredths = ?,
             settlement_tons_hundredths = ?,
             settlement_fen = ?,
             loading_voucher_no = ?,
             unloading_voucher_no = ?,
             vehicle_plate = ?,
             seal_no = ?,
             fulfillment_note = ?
       WHERE id = ?
    `,
    ).run(
      nowIso,
      loadedTonsHundredths,
      unloadedTonsHundredths,
      settlementTonsHundredths,
      settlementFen,
      loadingVoucherNo,
      unloadingVoucherNo,
      nextVehiclePlate,
      nextSealNo,
      nextFulfillmentNote,
      existing.id,
    );

    const updated = db.prepare(`${ORDER_SELECT} WHERE o.id = ?`).get(existing.id);
    db.exec('COMMIT');
    return { order: formatOrder(updated) };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function fulfillOrder(db, request, orderId, { readOnly = false } = {}) {
  return writeOrderFulfillment(db, request, orderId, { readOnly, mode: 'create' });
}

export function updateOrderFulfillment(db, request, orderId, { readOnly = false } = {}) {
  return writeOrderFulfillment(db, request, orderId, { readOnly, mode: 'update' });
}

function withConfirmation(db, orderId, apply) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = apply(new Date().toISOString());
    const order = formatOrder(db.prepare(`${ORDER_SELECT} WHERE o.id = ?`).get(orderId));
    db.exec('COMMIT');
    return { ...result, order };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export async function buyerConfirmOrder(db, request, orderId, { readOnly = false } = {}) {
  const buyer = requireWritableRole(db, request, readOnly, 'buyer', '只有买家可以确认收货记录。');
  checkAllowedFields(await readOptionalJsonBody(request), []);
  return withConfirmation(db, orderId, (now) => {
    const order = db
      .prepare('SELECT status FROM orders WHERE id = ? AND buyer_id = ?')
      .get(orderId, buyer.subjectId);
    if (!order) throw new OrderError(404, 'NOT_FOUND', '订单不存在或当前买家无权操作。');
    if (order.status !== 'PENDING_BUYER_CONFIRM') {
      throw new OrderError(409, 'CONFLICT', '订单已不在待买家确认状态，请刷新查看。');
    }
    db.prepare(
      "UPDATE orders SET status = 'PENDING_SELLER_CONFIRM', buyer_confirmed_at = ? WHERE id = ?",
    ).run(now, orderId);
  });
}

function settleOrderFunds(db, order, seller, now) {
  const account = db
    .prepare(
      `
    SELECT status, total_fen AS totalFen, reserved_fen AS reservedFen
      FROM accounts WHERE id = ? AND buyer_id = ?
  `,
    )
    .get(order.accountId, order.buyerId);
  if (account?.status !== 'ACTIVE' || account.reservedFen < order.frozenFen) {
    throw new OrderError(409, 'CONFLICT', '买家账户或冻结金额异常，请联系运营核对。');
  }

  const reserved = account.reservedFen - order.frozenFen;
  const total = account.totalFen - order.settlementFen;
  if (total < reserved) {
    throw new OrderError(409, 'INSUFFICIENT_BALANCE', '买家可用余额不足，请联系买家补款后重试。');
  }

  db.prepare('UPDATE accounts SET total_fen = ?, reserved_fen = ? WHERE id = ?').run(
    total,
    reserved,
    order.accountId,
  );
  const insert = db.prepare(`
    INSERT INTO ledger_entries (
      id, account_id, buyer_id, entry_type, reference_type, reference_id, reference_no,
      amount_fen, balance_total_fen, balance_reserved_fen, created_by, created_at
    ) VALUES (?, ?, ?, ?, 'ORDER', ?, ?, ?, ?, ?, ?, ?)
  `);
  // Each entry records the balance immediately after its own movement.
  for (const [type, amount, balance] of [
    ['UNFREEZE', order.frozenFen, account.totalFen],
    ['DEDUCT', order.settlementFen, total],
  ]) {
    insert.run(
      'ledger-' + randomUUID(),
      order.accountId,
      order.buyerId,
      type,
      order.id,
      order.orderNo,
      amount,
      balance,
      reserved,
      seller.id,
      now,
    );
  }
}

export async function sellerConfirmOrder(db, request, orderId, { readOnly = false } = {}) {
  const seller = requireSellerWritable(db, request, readOnly, '只有卖家可以确认结算。');
  const key = parseIdempotencyKey(request);
  checkAllowedFields(await readOptionalJsonBody(request), []);
  return withConfirmation(db, orderId, (now) => {
    const order = db
      .prepare(
        `
      SELECT id, order_no AS orderNo, status, buyer_id AS buyerId, account_id AS accountId,
             frozen_fen AS frozenFen, settlement_fen AS settlementFen, confirm_idempotency_key AS confirmKey
        FROM orders WHERE id = ? AND seller_id = ?
    `,
      )
      .get(orderId, seller.subjectId);
    if (!order) throw new OrderError(404, 'NOT_FOUND', '订单不存在或当前卖家无权操作。');
    if (order.status === 'COMPLETED') {
      if (key && key === order.confirmKey) return { duplicate: true };
      throw new OrderError(409, 'CONFLICT', '该订单已完成结算，请刷新查看。');
    }
    if (order.status !== 'PENDING_SELLER_CONFIRM') {
      throw new OrderError(409, 'CONFLICT', '请等待买家确认收货记录后再结算。');
    }
    if (
      key &&
      db
        .prepare('SELECT 1 FROM orders WHERE seller_id = ? AND confirm_idempotency_key = ?')
        .get(seller.subjectId, key)
    ) {
      throw new OrderError(409, 'CONFLICT', '该提交标识已用于其他订单，请重新打开结算窗口。');
    }

    settleOrderFunds(db, order, seller, now);
    db.prepare(
      `
      UPDATE orders SET status = 'COMPLETED', frozen_fen = 0,
                        seller_confirmed_at = ?, confirm_idempotency_key = ?
       WHERE id = ?
    `,
    ).run(now, key, orderId);
    return { duplicate: false };
  });
}
