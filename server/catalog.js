import { randomUUID } from 'node:crypto';
import { findIdentity, plannedTons, routeDestinations } from './bootstrap.js';

export const setupSeller = 'seller-01';

export class CatalogError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function invalid(message) {
  throw new CatalogError(400, 'INVALID_INPUT', message);
}

function unavailable() {
  throw new CatalogError(404, 'NOT_FOUND', '资料不存在或当前身份无权编辑。请刷新后重试。');
}

function conflict(message) {
  throw new CatalogError(409, 'CONFLICT', message);
}

async function readBody(request) {
  if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new CatalogError(415, 'UNSUPPORTED_MEDIA_TYPE', '请提交 JSON 格式的资料。');
  }
  let size = 0;
  const chunks = [];
  for await (const part of request) {
    size += part.length;
    if (size > 16384) throw new CatalogError(413, 'TOO_LARGE', '提交的资料过长。');
    chunks.push(part);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString());
  } catch {
    invalid('无法读取提交的 JSON。');
  }
}

function fields(data, allowed) {
  if (
    !data ||
    typeof data !== 'object' ||
    Array.isArray(data) ||
    Object.keys(data).some((k) => !allowed.includes(k))
  )
    invalid('提交的资料字段不正确。');
}

function text(value, label, limit = 60) {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.trim().length > limit ||
    value.includes(String.fromCharCode(0))
  )
    invalid(label + '请填写 1 至 ' + limit + ' 个字符。');
  return value.trim();
}

function enabled(value, previousStatus = 'ENABLED') {
  const status = value === undefined ? previousStatus : value;
  if (!['ENABLED', 'DISABLED'].includes(status)) invalid('请选择有效的启用状态。');
  return status;
}

function siteFields(data, source, previousStatus) {
  fields(data, [
    'name',
    'address',
    'province',
    'city',
    'district',
    'location',
    ...(source ? ['kind', 'status'] : []),
  ]);
  const result = {
    name: text(data.name, '名称'),
    address: text(data.address, '详细地址', 200),
    province: text(data.province, '省份'),
    city: text(data.city, '城市'),
    district: text(data.district, '区县'),
    latitude: null,
    longitude: null,
  };
  if (data.location != null) {
    fields(data.location, ['latitude', 'longitude']);
    const { latitude, longitude } = data.location;
    if (
      !Number.isFinite(latitude) ||
      Math.abs(latitude) > 90 ||
      !Number.isFinite(longitude) ||
      Math.abs(longitude) > 180
    )
      invalid('请填写一组有效的经纬度。');
    Object.assign(result, { latitude, longitude });
  }
  if (source) {
    if (!['RECEIVING_TERMINAL', 'LIQUEFACTION_PLANT', 'DISTRIBUTION_DEPOT'].includes(data.kind))
      invalid('请选择货源地类型。');
    result.kind = data.kind;
    result.status = enabled(data.status, previousStatus);
  } else result.status = 'APPROVED';
  return result;
}

function savePlace(db, owner, id, data, source) {
  const table = source ? 'source_sites' : 'delivery_addresses';
  const column = source ? 'seller_id' : 'buyer_id';
  const old =
    id && db.prepare('SELECT * FROM ' + table + ' WHERE id=? AND ' + column + '=?').get(id, owner);
  if (id && (!old || (!source && old.status !== 'APPROVED'))) unavailable();
  const record = siteFields(data, source, old?.status);
  if (old && !source && (record.latitude !== old.latitude || record.longitude !== old.longitude)) {
    record.wechat_latitude = null;
    record.wechat_longitude = null;
  }
  if (
    db
      .prepare(
        'SELECT id FROM ' + table + ' WHERE ' + column + '=? AND name=? AND address=? AND id<>?',
      )
      .get(owner, record.name, record.address, id ?? '')
  )
    conflict('已存在同名同地址的站点，请直接编辑原记录。');
  const saved = persist(db, table, id, source ? 'SRC' : 'DST', { ...record, [column]: owner });
  if (source && id && record.status === 'DISABLED') {
    db.prepare(
      `
      UPDATE quotes
         SET status = 'REVOKED', voided_at = ?
       WHERE source_site_id = ? AND seller_id = ? AND status = 'ACTIVE'
    `,
    ).run(new Date().toISOString(), id, owner);
  }
  return saved;
}

function saveRoute(db, sellerId, id, data) {
  const destinations = new Set(routeDestinations(db, sellerId).map(({ id }) => id));
  const old =
    id &&
    db
      .prepare(
        `
    SELECT r.status, r.source_site_id AS sourceSiteId, r.delivery_address_id AS deliveryAddressId,
           r.freight_fen_per_ton AS freightFenPerTon
      FROM routes r JOIN source_sites s ON s.id = r.source_site_id
     WHERE r.id = ? AND s.seller_id = ?
  `,
      )
      .get(id, sellerId);
  if (id && (!old || !destinations.has(old.deliveryAddressId))) unavailable();
  fields(data, ['sourceSiteId', 'deliveryAddressId', 'freightFenPerTon', 'status']);
  const { sourceSiteId, deliveryAddressId, freightFenPerTon } = data;
  const status = enabled(data.status, old?.status);
  if (!Number.isSafeInteger(freightFenPerTon) || freightFenPerTon < 0)
    invalid('每吨运费必须是非负整数分。');
  if (!Number.isSafeInteger(freightFenPerTon * plannedTons))
    invalid('每车运费超出可计算范围，请降低每吨运费。');
  if (typeof sourceSiteId !== 'string' || typeof deliveryAddressId !== 'string')
    invalid('请选择货源地和收货地。');
  const site = db
    .prepare('SELECT status FROM source_sites WHERE id=? AND seller_id=?')
    .get(sourceSiteId, sellerId);
  // A blocked route can still be explicitly switched off before its source reopens.
  if (site?.status === 'DISABLED' && old?.sourceSiteId === sourceSiteId) {
    if (
      status !== 'DISABLED' ||
      old.deliveryAddressId !== deliveryAddressId ||
      old.freightFenPerTon !== freightFenPerTon
    )
      invalid('货源地已停用，只能保留原收货地和运费并停用线路。');
    return old.status === 'DISABLED' ? { id } : persist(db, 'routes', id, 'RTE', { status });
  }
  if (!site || site.status !== 'ENABLED') invalid('货源地不可用，请选择已启用的货源地。');
  if (!destinations.has(deliveryAddressId)) invalid('收货地不可用，请重新选择。');
  if (
    db
      .prepare('SELECT id FROM routes WHERE source_site_id=? AND delivery_address_id=? AND id<>?')
      .get(sourceSiteId, deliveryAddressId, id ?? '')
  )
    conflict('这两个站点之间已有线路，请编辑已有线路的运费。');
  return persist(db, 'routes', id, 'RTE', {
    source_site_id: sourceSiteId,
    delivery_address_id: deliveryAddressId,
    freight_fen_per_ton: freightFenPerTon,
    status,
  });
}

// Only server-defined table and column names enter SQL. User values are always bound.
function persist(db, table, id, prefix, record) {
  record.updated_at = new Date().toISOString();
  if (id) {
    const changes = Object.keys(record)
      .map((key) => key + '=?')
      .join(', ');
    db.prepare('UPDATE ' + table + ' SET ' + changes + ' WHERE id=?').run(
      ...Object.values(record),
      id,
    );
    return { id };
  }
  const existing = db.prepare('SELECT 1 FROM ' + table + ' WHERE code=? OR id=?');
  do {
    const uid = randomUUID();
    record.id = prefix.toLowerCase() + '-' + uid;
    record.code = prefix + '-' + uid.slice(0, 8).toUpperCase();
  } while (existing.get(record.code, record.id));
  const columns = Object.keys(record);
  db.prepare(
    'INSERT INTO ' +
      table +
      ' (' +
      columns.join(',') +
      ') VALUES (' +
      columns.map(() => '?').join(',') +
      ')',
  ).run(...Object.values(record));
  return { id: record.id };
}

export async function writeCatalog(db, request, resource, id, setupKey) {
  const data = await readBody(request);
  db.exec('BEGIN IMMEDIATE');
  try {
    const identity =
      resource === 'routes' && setupKey && request.headers.authorization === 'Bearer ' + setupKey
        ? { role: 'setup', subjectId: setupSeller }
        : findIdentity(db, request.headers.authorization);
    if (!identity) throw new CatalogError(401, 'UNAUTHORIZED', '请选择有效的课堂身份。');
    if (
      identity.role !==
      { 'delivery-addresses': 'buyer', 'source-sites': 'seller', routes: 'setup' }[resource]
    )
      throw new CatalogError(403, 'FORBIDDEN', '当前角色无权维护这项资料。');
    const result =
      resource === 'routes'
        ? saveRoute(db, identity.subjectId, id, data)
        : savePlace(db, identity.subjectId, id, data, resource === 'source-sites');
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
