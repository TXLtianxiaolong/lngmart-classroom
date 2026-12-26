import { roleOnly, check, required, positive, number, future } from './common.js';
export function publish(db, user, b) {
  roleOnly(user, 'seller');
  const site = required(b.sourceSiteId);
  check(
    db
      .prepare("SELECT 1 FROM source_sites WHERE id=? AND seller_id=? AND status='ENABLED'")
      .get(site, user.subjectId),
    '货源已停用或不属于当前卖家。',
  );
  const quoteId = number('Q');
  db.prepare('INSERT INTO trade_quotes VALUES (?,?,?,?)').run(
    quoteId,
    site,
    positive(b.factoryFenPerTon),
    future(b.expiresAt),
  );
  return { quoteId };
}
const fields =
  'q.id quoteId,q.price factoryFenPerTon,q.expires expiresAt,s.id sourceSiteId,s.name sourceName';
export function quotes(db, user, station) {
  const now = new Date().toISOString();
  if (user.role === 'seller')
    return db
      .prepare(
        `SELECT ${fields}, s.status FROM trade_quotes q JOIN source_sites s ON q.source_id=s.id WHERE s.seller_id=? ORDER BY q.rowid DESC`,
      )
      .all(user.subjectId)
      .map(({ status, ...q }) => ({ ...q, active: status === 'ENABLED' && q.expiresAt > now }));
  roleOnly(user, 'buyer');
  const rows = db
    .prepare(
      `SELECT ${fields},r.freight_fen_per_ton freightFenPerTon,s.seller_id sellerId,c.id contractId,c.settlement_basis settlementBasis,a.name addressName,a.address,b.name buyerName
 FROM trade_quotes q JOIN source_sites s ON q.source_id=s.id
 JOIN routes r ON r.source_site_id=s.id JOIN delivery_addresses a ON r.delivery_address_id=a.id
 JOIN buyers b ON b.id=a.buyer_id JOIN contracts c ON c.buyer_id=b.id AND c.seller_id=s.seller_id
 WHERE a.id=? AND b.id=? AND q.expires>? AND s.status='ENABLED' AND r.status='ENABLED' AND a.status='APPROVED' AND b.status='APPROVED'
 AND c.status='ACTIVE' AND date(c.expires_at,'+0 days')=c.expires_at AND c.expires_at>=date('now','+8 hours') AND c.settlement_basis='LOADED_WEIGHT'
 ORDER BY q.rowid DESC`,
    )
    .all(required(station), user.subjectId, now);
  return rows
    .filter((q) => Number.isSafeInteger(q.factoryFenPerTon + q.freightFenPerTon))
    .map((q) => ({
      ...q,
      active: true,
      deliveredFenPerTon: positive(q.factoryFenPerTon + q.freightFenPerTon),
    }));
}
