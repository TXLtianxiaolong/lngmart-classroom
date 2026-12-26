import { randomUUID } from 'node:crypto';
import { beijingDay, currentContracts, findIdentity, plannedTons } from './bootstrap.js';
import { CatalogError, fields, readBody } from './catalog.js';

const columns = `q.id, s.id AS sourceSiteId, s.name AS sourceName,
  q.factory_fen_per_ton AS factoryFenPerTon, q.expires_at AS expiresAt`;

function publish(db, seller, data) {
  fields(data, ['sourceSiteId', 'factoryFenPerTon', 'expiresAt']);
  const { sourceSiteId, factoryFenPerTon, expiresAt } = data;
  if (typeof sourceSiteId !== 'string' || !sourceSiteId.trim())
    throw new CatalogError(400, 'INVALID_INPUT', '请选择货源地。');
  if (
    !Number.isSafeInteger(factoryFenPerTon) ||
    factoryFenPerTon <= 0 ||
    !Number.isSafeInteger(factoryFenPerTon * plannedTons)
  )
    throw new CatalogError(400, 'INVALID_INPUT', '请填写大于零且在有效范围内的出厂价。');
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now() || expiresAt > 8640000000000000)
    throw new CatalogError(400, 'INVALID_INPUT', '报价截止时间必须晚于当前时间。');
  const id = randomUUID();
  const result = db
    .prepare(
      `INSERT INTO quotes(id,source_site_id,factory_fen_per_ton,expires_at)
    SELECT ?, id, ?, ? FROM source_sites WHERE id=? AND seller_id=? AND status='ENABLED'`,
    )
    .run(id, factoryFenPerTon, expiresAt, sourceSiteId, seller);
  if (!result.changes)
    throw new CatalogError(409, 'SOURCE_UNAVAILABLE', '货源地不可用，请刷新后重新选择。');
  return { id, sourceSiteId, factoryFenPerTon, expiresAt };
}

export function delivered(db, buyer, address) {
  if (
    !address ||
    !db
      .prepare("SELECT 1 FROM delivery_addresses WHERE id=? AND buyer_id=? AND status='APPROVED'")
      .get(address, buyer)
  )
    throw new CatalogError(400, 'INVALID_ADDRESS', '请选择本企业可用的收货地。');
  return db
    .prepare(
      `SELECT ${columns}, v.name AS sellerName,
    r.freight_fen_per_ton AS freightFenPerTon,
    q.factory_fen_per_ton + r.freight_fen_per_ton AS deliveredFenPerTon
    FROM quotes q JOIN source_sites s ON s.id=q.source_site_id
    JOIN sellers v ON v.id=s.seller_id
    JOIN routes r ON r.source_site_id=s.id
    JOIN delivery_addresses a ON a.id=r.delivery_address_id
    JOIN buyers b ON b.id=a.buyer_id
    JOIN (${currentContracts}) c ON c.buyer_id=b.id AND c.seller_id=s.seller_id
    WHERE a.id=? AND b.id=? AND b.status='APPROVED' AND a.status='APPROVED'
    AND c.status='ACTIVE' AND s.status='ENABLED' AND r.status='ENABLED' AND q.expires_at>?
    ORDER BY deliveredFenPerTon, q.rowid DESC`,
    )
    .all(beijingDay(), address, buyer, Date.now());
}

export async function handleQuotes(db, request, readOnly) {
  const identity = findIdentity(db, request.headers.authorization);
  if (!identity) throw new CatalogError(401, 'UNAUTHORIZED', '请选择有效的课堂身份。');
  const { role, subjectId } = identity;
  if (request.method === 'POST' && role === 'seller' && !readOnly)
    return publish(db, subjectId, await readBody(request));
  if (request.method === 'GET') {
    if (role === 'seller')
      return {
        quotes: db
          .prepare(
            `SELECT ${columns}, s.status AS sourceStatus FROM quotes q
      JOIN source_sites s ON s.id=q.source_site_id WHERE s.seller_id=? ORDER BY q.rowid DESC`,
          )
          .all(subjectId),
      };
    if (role === 'buyer')
      return {
        quotes: delivered(
          db,
          subjectId,
          new URLSearchParams(request.url.split('?')[1]).get('deliveryAddressId'),
        ),
      };
  }
  throw new CatalogError(403, 'FORBIDDEN', '当前身份或实例不允许此操作。');
}
