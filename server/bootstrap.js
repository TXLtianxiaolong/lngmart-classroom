const accountQuery = `
  SELECT a.id, a.buyer_id AS buyerId, b.name AS buyerName, a.status,
         a.total_fen AS totalFen, a.reserved_fen AS reservedFen,
         a.total_fen - a.reserved_fen AS availableFen
    FROM accounts a
    JOIN buyers b ON b.id = a.buyer_id
`;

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
      SELECT id, name, address, status FROM delivery_addresses
       WHERE buyer_id = ? AND status = 'APPROVED' ORDER BY id
    `,
      )
      .all(buyerId),
    account: db.prepare(`${accountQuery} WHERE a.buyer_id = ?`).get(buyerId) ?? null,
  };
}

function readSeller(db, sellerId) {
  return {
    sourceSites: db
      .prepare(
        `
      SELECT id, name, address, status FROM source_sites
       WHERE seller_id = ? AND status = 'ENABLED' ORDER BY id
    `,
      )
      .all(sellerId),
    routes: db
      .prepare(
        `
      SELECT r.id, s.id AS sourceSiteId, s.name AS sourceSiteName,
             a.id AS deliveryAddressId, a.name AS deliveryAddressName,
             r.freight_fen_per_ton AS freightFenPerTon
        FROM routes r
        JOIN source_sites s ON s.id = r.source_site_id
        JOIN delivery_addresses a ON a.id = r.delivery_address_id
       WHERE s.seller_id = ? AND s.status = 'ENABLED' AND a.status = 'APPROVED' ORDER BY r.id
    `,
      )
      .all(sellerId),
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

export function readBootstrap(db, authorization) {
  const identity = findIdentity(db, authorization);
  if (!identity) return undefined;

  const common = { identity, scenario: { plannedTons: 20 } };
  if (identity.role === 'buyer') return { ...common, ...readBuyer(db, identity.subjectId) };
  if (identity.role === 'seller') return { ...common, ...readSeller(db, identity.subjectId) };
  return { ...common, ...readOps(db) };
}
