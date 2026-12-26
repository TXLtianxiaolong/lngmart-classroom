import { readFileSync } from 'node:fs';

// 联测 2.2：买家视图三值复用资金模块 accountQuery，保证三端同一口径。
import { accountQuery as accountValues } from './trading/funds.js';

export const plannedTons = 20;
// 单车额定载量来自预置场景（U5），下单时快照到订单。
const { scenario: scenarioSeed } = JSON.parse(
  readFileSync(new URL('./seed.json', import.meta.url), 'utf8'),
);
export const truckCapacityKg = scenarioSeed.truckCapacityKg;

const accountQuery = `
  SELECT a.id, a.buyer_id AS buyerId, b.name AS buyerName, a.status,
         a.total_fen AS totalFen, a.reserved_fen AS reservedFen,
         a.total_fen - a.reserved_fen AS availableFen
    FROM accounts a
    JOIN buyers b ON b.id = a.buyer_id
`;

function point(latitude, longitude) {
  if (
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude) ||
    Math.abs(latitude) > 90 ||
    Math.abs(longitude) > 180
  ) {
    return null;
  }
  return { latitude, longitude };
}

function deliveryAddressView({ latitude, longitude, wechatLatitude, wechatLongitude, ...address }) {
  return {
    ...address,
    location: point(latitude, longitude),
    wechatLocation: point(wechatLatitude, wechatLongitude),
  };
}

function straightDistanceKm(start, end) {
  if (!start || !end) return null;
  const radians = (degrees) => (degrees * Math.PI) / 180;
  const latitudeDifference = radians(end.latitude - start.latitude);
  const longitudeDifference = radians(end.longitude - start.longitude);
  const haversine =
    Math.sin(latitudeDifference / 2) ** 2 +
    Math.cos(radians(start.latitude)) *
      Math.cos(radians(end.latitude)) *
      Math.sin(longitudeDifference / 2) ** 2;
  const distance = 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(haversine)));
  return Math.round(distance * 10) / 10;
}

export function findIdentity(db, authorization = '') {
  const token = /^Bearer[ \t]+([^ \t]+)$/i.exec(authorization)?.[1];
  if (!token) return undefined;

  return db
    .prepare(
      `
    SELECT i.id, i.role, i.subject_id AS subjectId, i.display_name AS displayName,
           COALESCE(b.name, s.name, o.name) AS subjectName
      FROM identities i
      LEFT JOIN buyers b ON i.role = 'buyer' AND b.id = i.subject_id
      LEFT JOIN sellers s ON i.role = 'seller' AND s.id = i.subject_id
      LEFT JOIN ops_organizations o ON i.role = 'ops' AND o.id = i.subject_id
     WHERE i.token = ? AND COALESCE(b.name, s.name, o.name) IS NOT NULL
  `,
    )
    .get(token);
}

// 合同到期日按北京时间包含当天。一次目录读取只取一次日期，避免午夜跨日。
function beijingDay() {
  return new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

// 保留原始状态和日期，仅在查询中计算当前状态。日期需能还原为同一个日历日。
const currentContracts = `
  SELECT id, buyer_id, seller_id, expires_at, settlement_basis,
         CASE
           WHEN status <> 'ACTIVE' THEN status
           WHEN expires_at IS NULL OR date(expires_at, '+0 days') IS NOT expires_at THEN 'INVALID'
           WHEN expires_at < ? THEN 'EXPIRED'
           ELSE 'ACTIVE'
         END AS status
    FROM contracts
`;

function readBuyer(db, buyerId) {
  return {
    buyer: db.prepare('SELECT id, name, status FROM buyers WHERE id = ?').get(buyerId),
    contract:
      db
        .prepare(
          `
      SELECT id, status, expires_at AS expiresAt, settlement_basis AS settlementBasis
        FROM (${currentContracts}) WHERE buyer_id = ?
    `,
        )
        .get(beijingDay(), buyerId) ?? null,
    deliveryAddresses: db
      .prepare(
        `
      SELECT id, code, name, address, status, province, city, district, updated_at AS updatedAt,
             latitude, longitude, wechat_latitude AS wechatLatitude,
             wechat_longitude AS wechatLongitude
        FROM delivery_addresses
       WHERE buyer_id = ? AND status = 'APPROVED' ORDER BY id
    `,
      )
      .all(buyerId)
      .map(deliveryAddressView),
    account: (() => {
      const row = db.prepare(`${accountQuery} WHERE a.buyer_id = ?`).get(buyerId);
      // 身份/状态字段沿用本查询，三值以资金模块 accountQuery 为准（可用为派生值）。
      return row ? { ...row, ...accountValues(db, row.id) } : null;
    })(),
    // 在途冻结明细：未 COMPLETED/REJECTED/CANCELLED 订单的逐单冻结，合计 = reservedFen。
    frozenOrders: db
      .prepare(
        `
      SELECT id, order_no AS orderNo, status, frozen_fen AS frozenFen
        FROM orders
       WHERE buyer_id = ? AND status NOT IN ('COMPLETED', 'REJECTED', 'CANCELLED')
       ORDER BY created_at, id
    `,
      )
      .all(buyerId)
      .map((row) => ({ ...row })),
  };
}

const eligibleAddresses = `
  SELECT a.*, b.name AS buyerName
    FROM delivery_addresses a
    JOIN buyers b ON b.id = a.buyer_id
    JOIN (${currentContracts}) c ON c.buyer_id = b.id
   WHERE c.seller_id = ? AND c.status = 'ACTIVE'
     AND b.status = 'APPROVED' AND a.status = 'APPROVED'
`;

export function routeDestinations(db, sellerId, today = beijingDay()) {
  return db
    .prepare(
      `
    SELECT id, code, name, address, buyerName FROM (${eligibleAddresses})
    ORDER BY buyerName, name, id
  `,
    )
    .all(today, sellerId);
}

export function readDirectory(db, sellerId, setup = false) {
  const today = beijingDay();
  const sourceDirectory = db
    .prepare(
      `
      SELECT id, code, name, address, status, kind, province, city, district, updated_at AS updatedAt,
             latitude, longitude
        FROM source_sites
       WHERE seller_id = ? ORDER BY id
    `,
    )
    .all(sellerId)
    .map(({ latitude, longitude, ...site }) => ({ ...site, location: point(latitude, longitude) }));
  const sourceById = new Map(sourceDirectory.map((site) => [site.id, site]));
  // Read precise destinations only for the separate classroom configuration page.
  const destinationFields = setup
    ? `
    , a.id, a.code, a.name, a.address, a.status, a.updated_at AS updatedAt,
      a.latitude, a.longitude, a.wechat_latitude AS wechatLatitude,
      a.wechat_longitude AS wechatLongitude`
    : '';
  const routeDirectory = db
    .prepare(
      `
      SELECT r.id AS routeId, r.code AS routeCode, r.status AS routeStatus,
             r.updated_at AS routeUpdatedAt, r.source_site_id AS sourceSiteId,
             r.freight_fen_per_ton AS freightFenPerTon,
             a.province, a.city, a.district ${destinationFields}
        FROM routes r
        JOIN source_sites s ON s.id = r.source_site_id
        JOIN (${eligibleAddresses}) a ON a.id = r.delivery_address_id
       WHERE s.seller_id = ? ORDER BY r.id
    `,
    )
    .all(today, sellerId, sellerId)
    .map(
      ({
        routeId,
        routeCode,
        routeStatus,
        routeUpdatedAt,
        sourceSiteId,
        freightFenPerTon,
        ...address
      }) => {
        const sourceSite = sourceById.get(sourceSiteId);
        const common = {
          id: routeId,
          code: routeCode,
          status: routeStatus,
          updatedAt: routeUpdatedAt,
          sourceSiteId,
          sourceSiteName: sourceSite.name,
          sourceSite,
          freightFenPerTon,
          region: { province: address.province, city: address.city, district: address.district },
        };
        if (!setup) return common;
        const deliveryAddress = deliveryAddressView(address);
        return {
          ...common,
          deliveryAddressId: deliveryAddress.id,
          deliveryAddressName: deliveryAddress.name,
          deliveryAddress,
          straightDistanceKm: straightDistanceKm(sourceSite.location, deliveryAddress.location),
        };
      },
    );
  return {
    ...(setup ? { routeDestinations: routeDestinations(db, sellerId, today) } : {}),
    sourceSites: sourceDirectory.filter((site) => site.status === 'ENABLED'),
    routes: routeDirectory.filter(
      (route) => route.status === 'ENABLED' && route.sourceSite.status === 'ENABLED',
    ),
    sourceDirectory,
    routeDirectory,
  };
}

function readOps(db) {
  return {
    buyers: db
      .prepare(
        `
      SELECT b.id, b.name, b.status, c.status AS contractStatus,
             c.settlement_basis AS settlementBasis, a.id AS accountId
        FROM buyers b
        LEFT JOIN (${currentContracts}) c ON c.buyer_id = b.id
        LEFT JOIN accounts a ON a.buyer_id = b.id
       ORDER BY b.id
    `,
      )
      .all(beijingDay()),
    accounts: db
      .prepare(`${accountQuery} ORDER BY a.id`)
      .all()
      .map((row) => ({ ...row })),
  };
}

function readWorkspace(db, authorization) {
  const identity = findIdentity(db, authorization);
  if (!identity) return undefined;

  const common = { identity, scenario: { plannedTons, truckCapacityKg } };
  if (identity.role === 'buyer') return { ...common, ...readBuyer(db, identity.subjectId) };
  if (identity.role === 'seller') return { ...common, ...readDirectory(db, identity.subjectId) };
  return { ...common, ...readOps(db) };
}

function readSnapshot(db, read) {
  db.exec('BEGIN');
  try {
    const workspace = read();
    db.exec('COMMIT');
    return workspace;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function readBootstrap(db, authorization) {
  return readSnapshot(db, () => readWorkspace(db, authorization));
}

export function readSetup(db, sellerId) {
  return readSnapshot(db, () => readDirectory(db, sellerId, true));
}
