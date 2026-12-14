import { readFileSync } from 'node:fs';

const legacySource = ['source-01', 'seller-01', '课堂货源地 A', '课堂示例区 · 供货点 1', 'ENABLED'];
const legacyAddress = [
  'address-01',
  'buyer-01',
  '课堂收货地 A',
  '课堂示例区 · 收货点 1',
  'APPROVED',
];
const legacyRoute = ['route-01', 'source-01', 'address-01', 20000];

// The classroom points are in mainland China. Convert the approximate WGS84 fixtures
// once for WeChat's GCJ-02 map; web maps continue to use the original WGS84 coordinates.
function wechatPoint({ latitude, longitude }) {
  const x = longitude - 105;
  const y = latitude - 35;
  const sin = Math.sin;
  const pi = Math.PI;
  const shared = ((20 * sin(6 * x * pi) + 20 * sin(2 * x * pi)) * 2) / 3;
  const latitudeOffset =
    -100 +
    2 * x +
    3 * y +
    0.2 * y * y +
    0.1 * x * y +
    0.2 * Math.sqrt(Math.abs(x)) +
    shared +
    ((20 * sin(y * pi) + 40 * sin((y / 3) * pi)) * 2) / 3 +
    ((160 * sin((y / 12) * pi) + 320 * sin((y * pi) / 30)) * 2) / 3;
  const longitudeOffset =
    300 +
    x +
    2 * y +
    0.1 * x * x +
    0.1 * x * y +
    0.1 * Math.sqrt(Math.abs(x)) +
    shared +
    ((20 * sin(x * pi) + 40 * sin((x / 3) * pi)) * 2) / 3 +
    ((150 * sin((x / 12) * pi) + 300 * sin((x / 30) * pi)) * 2) / 3;

  const semiMajorAxis = 6378245;
  const eccentricitySquared = 0.006693421622965943;
  const latitudeRadians = (latitude / 180) * pi;
  const latitudeSine = sin(latitudeRadians);
  const magic = 1 - eccentricitySquared * latitudeSine * latitudeSine;
  const squareRoot = Math.sqrt(magic);
  const latitudeDelta =
    (latitudeOffset * 180) /
    (((semiMajorAxis * (1 - eccentricitySquared)) / (magic * squareRoot)) * pi);
  const longitudeDelta =
    (longitudeOffset * 180) / ((semiMajorAxis / squareRoot) * Math.cos(latitudeRadians) * pi);
  return {
    latitude: Number((latitude + latitudeDelta).toFixed(6)),
    longitude: Number((longitude + longitudeDelta).toFixed(6)),
  };
}

function sourceFields(site) {
  return [
    site.name,
    site.address,
    site.status,
    site.code,
    site.kind,
    site.province,
    site.city,
    site.district,
    site.updatedAt,
    site.location.latitude,
    site.location.longitude,
  ];
}

function addressFields(address) {
  const wechatLocation = wechatPoint(address.location);
  return [
    address.name,
    address.address,
    address.status,
    address.code,
    address.province,
    address.city,
    address.district,
    address.updatedAt,
    address.location.latitude,
    address.location.longitude,
    wechatLocation.latitude,
    wechatLocation.longitude,
  ];
}

function seedLocations(db, seed, fresh) {
  const insertSource = db.prepare(`
    INSERT INTO source_sites (
      id, seller_id, name, address, status, code, kind, province, city, district, updated_at,
      latitude, longitude
    )
    SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM sellers WHERE id = ?)
    ON CONFLICT DO NOTHING
  `);
  const updateSource = db.prepare(`
    UPDATE source_sites
       SET name = ?, address = ?, status = ?, code = ?, kind = ?, province = ?, city = ?,
           district = ?, updated_at = ?, latitude = ?, longitude = ?
     WHERE id = ? AND seller_id = ? AND name = ? AND address = ? AND status = ?
  `);
  for (const site of seed.sourceSites) {
    if (!fresh && site.id === legacySource[0]) {
      updateSource.run(...sourceFields(site), ...legacySource);
    } else {
      insertSource.run(site.id, site.sellerId, ...sourceFields(site), site.sellerId);
    }
  }

  const insertAddress = db.prepare(`
    INSERT INTO delivery_addresses (
      id, buyer_id, name, address, status, code, province, city, district, updated_at,
      latitude, longitude, wechat_latitude, wechat_longitude
    )
    SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM buyers WHERE id = ?)
    ON CONFLICT DO NOTHING
  `);
  const updateAddress = db.prepare(`
    UPDATE delivery_addresses
       SET name = ?, address = ?, status = ?, code = ?, province = ?, city = ?, district = ?,
           updated_at = ?, latitude = ?, longitude = ?, wechat_latitude = ?, wechat_longitude = ?
     WHERE id = ? AND buyer_id = ? AND name = ? AND address = ? AND status = ?
  `);
  for (const address of seed.deliveryAddresses) {
    if (!fresh && address.id === legacyAddress[0]) {
      updateAddress.run(...addressFields(address), ...legacyAddress);
    } else {
      insertAddress.run(address.id, address.buyerId, ...addressFields(address), address.buyerId);
    }
  }
}

function seedRoutes(db, seed, fresh) {
  const insert = db.prepare(`
    INSERT INTO routes (
      id, source_site_id, delivery_address_id, freight_fen_per_ton, code, status, updated_at
    )
    SELECT ?, s.id, a.id, ?, ?, ?, ?
      FROM source_sites s, delivery_addresses a
     WHERE s.id = ? AND s.code = ? AND a.id = ? AND a.code = ?
    ON CONFLICT DO NOTHING
  `);
  const update = db.prepare(`
    UPDATE routes SET code = ?, updated_at = ?
     WHERE id = ? AND source_site_id = ? AND delivery_address_id = ? AND freight_fen_per_ton = ?
  `);
  const sourceById = new Map(seed.sourceSites.map((site) => [site.id, site]));
  const addressById = new Map(seed.deliveryAddresses.map((address) => [address.id, address]));
  for (const route of seed.routes) {
    const { id, sourceSiteId, deliveryAddressId, freightFenPerTon, code, status, updatedAt } =
      route;
    if (!fresh && id === legacyRoute[0]) {
      update.run(code, updatedAt, ...legacyRoute);
      continue;
    }
    // An existing student record may have reused a proposed demo ID. Only link seeded endpoints.
    insert.run(
      id,
      freightFenPerTon,
      code,
      status,
      updatedAt,
      sourceSiteId,
      sourceById.get(sourceSiteId).code,
      deliveryAddressId,
      addressById.get(deliveryAddressId).code,
    );
  }
}

export function addLocationDirectories(db, seed, { fresh }) {
  db.exec(readFileSync(new URL('./002-location-directories.sql', import.meta.url), 'utf8'));
  seedLocations(db, seed, fresh);
  seedRoutes(db, seed, fresh);
}
