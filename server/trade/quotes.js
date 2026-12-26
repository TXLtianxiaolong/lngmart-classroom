import { ensure, future, newId, notFound, positive, requiredText } from './core.js';

function address({ db, identity }, id) {
  const row = db
    .prepare(
      "SELECT id,name,address,latitude,longitude,updated_at FROM delivery_addresses WHERE id=? AND buyer_id=? AND status='APPROVED'",
    )
    .get(requiredText(id, '收货地', 100), identity.subjectId);
  if (!row) notFound();
  return row;
}
export function contacts(body) {
  const contactName = requiredText(body.contactName, '联系人', 40);
  const contactPhone = requiredText(body.contactPhone, '联系电话', 24);
  ensure(
    /^\+?[\d ()-]{7,24}$/.test(contactPhone) && /^\d{7,15}$/.test(contactPhone.replace(/\D/g, '')),
    400,
    'INVALID_INPUT',
    '请填写有效的联系电话。',
  );
  return { contactName, contactPhone };
}
function contact(ctx) {
  const id = address(ctx, ctx.params[0]).id;
  if (ctx.body) {
    const { contactName, contactPhone } = contacts(ctx.body);
    ctx.db
      .prepare(
        `INSERT INTO address_contacts(address_id,name,phone) VALUES(?,?,?)
 ON CONFLICT(address_id) DO UPDATE SET name=excluded.name,phone=excluded.phone`,
      )
      .run(id, contactName, contactPhone);
  }
  return (
    ctx.db
      .prepare(
        'SELECT name AS contactName,phone AS contactPhone FROM address_contacts WHERE address_id=?',
      )
      .get(id) ?? { contactName: '', contactPhone: '' }
  );
}
function publish({ db, identity, body, now }) {
  const source = requiredText(body.sourceSiteId, '货源地', 100);
  const price = positive(body.exFactoryFenPerTon, '出厂价（分/吨）');
  const expiry = future(body.expiresAt, now, '报价截止时间');
  const site = db
    .prepare('SELECT name,status FROM source_sites WHERE seller_id=? AND id=?')
    .get(identity.subjectId, source);
  if (!site) notFound();
  ensure(site.status === 'ENABLED', 409, 'DISABLED', '该货源地已停用，请重新选择。');
  const id = newId('Q');
  db.prepare('INSERT INTO quotes VALUES(?,?,?,?,?,?)').run(
    id,
    identity.subjectId,
    source,
    price,
    expiry,
    now,
  );
  return {
    id,
    sourceSiteId: source,
    sourceSiteName: site.name,
    exFactoryFenPerTon: price,
    expiresAt: expiry,
    createdAt: now,
  };
}
const columns = `q.id,q.source_site_id AS sourceSiteId,s.name AS sourceSiteName,
 q.price AS exFactoryFenPerTon,q.expires_at AS expiresAt,q.created_at AS createdAt`;
function quotesFor(ctx, stationId) {
  const today = new Date(Date.parse(ctx.now) + 8 * 3600000).toISOString().slice(0, 10);
  return ctx.db
    .prepare(
      `SELECT ` +
        columns +
        `,r.freight_fen_per_ton AS freightFenPerTon,
 q.seller_id AS sellerId,v.name AS sellerName,c.id AS contractId,c.settlement_basis AS settlementBasis
 FROM quotes q JOIN source_sites s ON s.id=q.source_site_id AND s.seller_id=q.seller_id
 JOIN sellers v ON v.id=q.seller_id JOIN routes r ON r.source_site_id=s.id
 JOIN contracts c ON c.seller_id=s.seller_id JOIN buyers b ON b.id=c.buyer_id
 WHERE c.buyer_id=? AND r.delivery_address_id=? AND s.status='ENABLED' AND r.status='ENABLED'
 AND b.status='APPROVED' AND c.status='ACTIVE' AND date(c.expires_at,'+0 days')=c.expires_at
 AND c.expires_at>=? AND q.expires_at>? ORDER BY q.rowid DESC`,
    )
    .all(ctx.identity.subjectId, stationId, today, ctx.now)
    .map((q) => ({
      ...q,
      priceFenPerTon: positive(q.exFactoryFenPerTon + q.freightFenPerTon, '到站价（分/吨）'),
    }));
}
function list(ctx) {
  const { db, identity, now } = ctx;
  if (identity.role === 'seller') {
    const rows = db
      .prepare(
        'SELECT ' +
          columns +
          `,s.status AS sourceStatus FROM quotes q JOIN source_sites s ON q.source_site_id=s.id WHERE q.seller_id=? ORDER BY q.rowid DESC`,
      )
      .all(identity.subjectId);
    return {
      quotes: rows.map((q) => ({
        ...q,
        active: q.expiresAt > now && q.sourceStatus === 'ENABLED',
      })),
    };
  }
  const id = address(ctx, ctx.query.get('deliveryAddressId')).id;
  return { quotes: quotesFor(ctx, id) };
}
export function confirmedQuote(ctx) {
  const { body } = ctx;
  const {
    id,
    name,
    address: street,
    latitude,
    longitude,
    updated_at,
  } = address(ctx, body.deliveryAddressId);
  ensure(
    body.stationVersion === undefined || body.stationVersion === updated_at,
    409,
    'REQUOTE',
    '收货地已变更，请刷新页面核对地址和价格。',
  );
  const quote = quotesFor(ctx, id).find((q) => q.id === body.quoteId);
  ensure(quote, 409, 'REQUOTE', '报价已失效或线路不可用，请重新查价。');
  ensure(quote.settlementBasis === 'LOADED_WEIGHT', 409, 'BASIS', '仅支持生效的按装结算合同。');
  ensure(
    positive(body.priceFenPerTon, '到站价') === quote.priceFenPerTon,
    409,
    'PRICE_CHANGED',
    '到站价已变为 ' + (quote.priceFenPerTon / 100).toFixed(2) + ' 元/吨，请重新查价确认。',
  );
  const location =
    Number.isFinite(latitude) && Number.isFinite(longitude) ? { latitude, longitude } : null;
  const { id: quoteId, createdAt: quotedAt, ...terms } = quote;
  return {
    ...terms,
    quoteId,
    quotedAt,
    deliveryAddressId: id,
    station: { name, address: street, location },
  };
}
export const routes = [
  { method: 'POST', pattern: /^\/quotes$/, roles: ['seller'], handle: publish },
  { method: 'GET', pattern: /^\/quotes$/, roles: ['seller', 'buyer'], handle: list },
  ...['GET', 'PUT'].map((method) => ({
    method,
    pattern: /^\/delivery-addresses\/([\w-]+)\/contact$/,
    roles: ['buyer'],
    handle: contact,
  })),
];
