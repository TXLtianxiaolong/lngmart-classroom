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

function findIdentity(db, authorization = '') {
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

function readBuyer(db, buyerId) {
  return {
    buyer: db.prepare('SELECT id, name, status FROM buyers WHERE id = ?').get(buyerId),
    contract:
      db
        .prepare(
          `
      SELECT id, status, expires_at AS expiresAt FROM contracts WHERE buyer_id = ?
    `,
        )
        .get(buyerId) ?? null,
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
    account: db.prepare(`${accountQuery} WHERE a.buyer_id = ?`).get(buyerId) ?? null,
  };
}

function readSeller(db, sellerId) {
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
  const routeDirectory = db
    .prepare(
      `
      SELECT r.id AS routeId, r.code AS routeCode, r.status AS routeStatus,
             r.updated_at AS routeUpdatedAt, r.source_site_id AS sourceSiteId,
             r.freight_fen_per_ton AS freightFenPerTon,
             a.id, a.code, a.name, a.address, a.status, a.province, a.city, a.district,
             a.updated_at AS updatedAt, a.latitude, a.longitude,
             a.wechat_latitude AS wechatLatitude, a.wechat_longitude AS wechatLongitude
        FROM routes r
        JOIN source_sites s ON s.id = r.source_site_id
        JOIN delivery_addresses a ON a.id = r.delivery_address_id
       WHERE s.seller_id = ? AND a.status = 'APPROVED' ORDER BY r.id
    `,
    )
    .all(sellerId)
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
        const deliveryAddress = deliveryAddressView(address);
        return {
          id: routeId,
          code: routeCode,
          sourceSiteId,
          sourceSiteName: sourceSite.name,
          deliveryAddressId: deliveryAddress.id,
          deliveryAddressName: deliveryAddress.name,
          freightFenPerTon,
          status: routeStatus,
          updatedAt: routeUpdatedAt,
          sourceSite,
          deliveryAddress,
          straightDistanceKm: straightDistanceKm(sourceSite.location, deliveryAddress.location),
        };
      },
    );
  return {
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
      SELECT b.id, b.name, b.status, c.status AS contractStatus, a.id AS accountId
        FROM buyers b
        LEFT JOIN contracts c ON c.buyer_id = b.id
        LEFT JOIN accounts a ON a.buyer_id = b.id
       ORDER BY b.id
    `,
      )
      .all(),
    accounts: db.prepare(`${accountQuery} ORDER BY a.id`).all(),
  };
}

function readWorkspace(db, authorization) {
  const identity = findIdentity(db, authorization);
  if (!identity) return undefined;

  const common = { identity, scenario: { plannedTons: 20 } };
  if (identity.role === 'buyer') return { ...common, ...readBuyer(db, identity.subjectId) };
  if (identity.role === 'seller') return { ...common, ...readSeller(db, identity.subjectId) };
  return { ...common, ...readOps(db) };
}

export function readBootstrap(db, authorization) {
  db.exec('BEGIN');
  try {
    const workspace = readWorkspace(db, authorization);
    db.exec('COMMIT');
    return workspace;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
