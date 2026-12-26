import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';

import { readBootstrap, readSetup } from '../server/bootstrap.js';
import { classroomSchemaVersion, openClassroomDatabase } from '../server/database.js';

const buyerView = (db) => readBootstrap(db, 'Bearer classroom-buyer');
const sellerView = (db) => readBootstrap(db, 'Bearer classroom-seller');
const databaseFiles = new WeakMap();

function trackDatabase(t, db) {
  databaseFiles.get(t).connections.add(db);
  return db;
}

function openV1(t) {
  const directory = mkdtempSync(join(tmpdir(), 'lngmart-v1-'));
  const connections = new Set();
  databaseFiles.set(t, { connections });
  t.after(() => {
    // Test hooks run in registration order. Release SQLite before removing its directory.
    for (const connection of connections) if (connection.isOpen) connection.close();
    rmSync(directory, { force: true, recursive: true });
  });
  const path = join(directory, 'classroom.sqlite');
  const db = trackDatabase(t, new DatabaseSync(path));
  db.exec(readFileSync(new URL('../server/schema.sql', import.meta.url), 'utf8'));
  db.exec(`
    INSERT INTO buyers VALUES ('buyer-01', '课堂买家 A', 'APPROVED');
    INSERT INTO sellers VALUES ('seller-01', '课堂卖家 A');
    INSERT INTO identities VALUES ('user-buyer', 'buyer', 'buyer-01', '采购同学', 'classroom-buyer');
    INSERT INTO identities VALUES ('user-seller', 'seller', 'seller-01', '销售同学', 'classroom-seller');
    INSERT INTO contracts VALUES ('contract-01', 'buyer-01', 'seller-01', 'ACTIVE', '2099-12-31');
    INSERT INTO accounts VALUES ('account-01', 'buyer-01', 'ACTIVE', 10000000, 8000000);
    INSERT INTO source_sites VALUES ('source-01', 'seller-01', '课堂货源地 A', '课堂示例区 · 供货点 1', 'ENABLED');
    INSERT INTO delivery_addresses VALUES ('address-01', 'buyer-01', '课堂收货地 A', '课堂示例区 · 收货点 1', 'APPROVED');
    INSERT INTO routes VALUES ('route-01', 'source-01', 'address-01', 20000);
    PRAGMA user_version = 1;
  `);
  return { db, path };
}

function getCanonicalRoute(db) {
  return readSetup(db, 'seller-01').routes.find((route) => route.id === 'route-01');
}

function openV2(t) {
  const fixture = openV1(t);
  fixture.db.exec(
    readFileSync(
      new URL('../server/migrations/002-location-directories.sql', import.meta.url),
      'utf8',
    ),
  );
  fixture.db.exec('PRAGMA user_version = 2');
  return fixture;
}

test('v2 升级只为预置合同补充按装结算，重启保留已明确的其他约定', (t) => {
  const { db: old, path } = openV2(t);
  old.exec(`
    UPDATE contracts SET expires_at='2099-01-23', status='SUSPENDED';
    INSERT INTO buyers VALUES ('buyer-b','其他买家','APPROVED');
    INSERT INTO contracts VALUES ('contract-b','buyer-b','seller-01','ACTIVE','2099-12-31');
  `);
  old.close();
  const db = trackDatabase(t, openClassroomDatabase(path));
  const { contract, account } = buyerView(db);
  assert.deepEqual(
    { ...contract },
    {
      id: 'contract-01',
      status: 'SUSPENDED',
      expiresAt: '2099-01-23',
      settlementBasis: 'LOADED_WEIGHT',
    },
  );
  assert.equal(account.reservedFen, 8000000);
  assert.equal(account.totalFen, 10000000);
  assert.equal(
    db.prepare("SELECT settlement_basis FROM contracts WHERE id='contract-b'").get()
      .settlement_basis,
    null,
  );
  assert.throws(
    () => db.exec("UPDATE contracts SET settlement_basis='INVALID'"),
    /CHECK constraint failed/,
  );
  db.exec("UPDATE contracts SET settlement_basis='UNLOADED_WEIGHT' WHERE id='contract-01'");
  db.close();
  const reopened = trackDatabase(t, openClassroomDatabase(path));

  assert.equal(buyerView(reopened).contract.settlementBasis, 'UNLOADED_WEIGHT');
});

test('合同迁移中断时新增列、版本和原数据一起回滚', (t) => {
  const { db: old, path } = openV2(t);
  old.exec(
    "CREATE TRIGGER block_change BEFORE UPDATE ON contracts BEGIN SELECT RAISE(ABORT,'blocked'); END;",
  );
  old.close();
  assert.throws(() => openClassroomDatabase(path), /blocked/);
  const db = trackDatabase(t, new DatabaseSync(path));
  t.after(() => {
    if (db.isOpen) db.close();
  });
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 2);
  assert.ok(
    !db
      .prepare('PRAGMA table_info(contracts)')
      .all()
      .some((row) => row.name === 'settlement_basis'),
  );
  assert.equal(
    db.prepare("SELECT expires_at FROM contracts WHERE id='contract-01'").get().expires_at,
    '2099-12-31',
  );
});

test('新课堂库提供真实目录和资格数组，主线路金额与两端点位清楚', (t) => {
  const db = openClassroomDatabase(':memory:');
  t.after(() => {
    if (db.isOpen) db.close();
  });
  const seller = sellerView(db);
  const buyer = buyerView(db);
  assert.equal(seller.sourceDirectory.length, 8);
  assert.equal(seller.sourceSites.length, 7);
  assert.equal(seller.routeDirectory.length, 8);
  assert.equal(seller.routes.length, 7);
  assert.deepEqual(
    seller.sourceDirectory.filter(({ status }) => status === 'DISABLED').map(({ id }) => id),
    ['source-08'],
  );
  assert.deepEqual(
    seller.routeDirectory.filter(({ status }) => status === 'DISABLED').map(({ id }) => id),
    ['route-08'],
  );
  assert.deepEqual(
    buyer.deliveryAddresses.map(({ id }) => id),
    ['address-01', 'address-02', 'address-03'],
  );
  assert.equal(buyer.sourceDirectory, undefined);
  assert.equal(buyer.routeDirectory, undefined);
  assert.equal(buyer.account.totalFen, 0);
  assert.equal(seller.routeDestinations, undefined);
  for (const row of [...seller.routes, ...seller.routeDirectory]) {
    assert.deepEqual(Object.keys(row).sort(), [
      'code',
      'freightFenPerTon',
      'id',
      'region',
      'sourceSite',
      'sourceSiteId',
      'sourceSiteName',
      'status',
      'updatedAt',
    ]);
    assert.deepEqual(Object.keys(row.region).sort(), ['city', 'district', 'province']);
  }
  assert.deepEqual(seller.routes[0].region, {
    province: '江苏省',
    city: '苏州市',
    district: '太仓市',
  });
  assert.deepEqual(seller.routes[0].sourceSite, seller.sourceSites[0]);

  const route = getCanonicalRoute(db);
  assert.equal(route.freightFenPerTon, 20000);
  assert.equal(route.code, 'RTE-001');
  assert.equal(route.sourceSiteId, 'source-01');
  assert.equal(route.sourceSite.name, '启海课堂 LNG 接收站');
  assert.equal(route.sourceSite.kind, 'RECEIVING_TERMINAL');
  assert.equal(route.sourceSite.city, '南通市');
  assert.deepEqual(route.sourceSite.location, { latitude: 32.423, longitude: 121.335 });
  assert.equal(route.deliveryAddressId, 'address-01');
  assert.deepEqual(route.deliveryAddress, buyer.deliveryAddresses[0]);
  assert.equal(route.straightDistanceKm, 103.3);

  const address = buyer.deliveryAddresses[0];
  assert.deepEqual(address.location, { latitude: 31.5078, longitude: 121.145 });
  assert.deepEqual(address.wechatLocation, { latitude: 31.506005, longitude: 121.1496 });
});

test('升级旧课堂库时保留账户和 01 标识，重启不会重复写入', (t) => {
  const { db: old, path } = openV1(t);
  old.close();

  const upgraded = trackDatabase(t, openClassroomDatabase(path));
  assert.equal(upgraded.prepare('PRAGMA user_version').get().user_version, classroomSchemaVersion);
  assert.equal(buyerView(upgraded).contract.settlementBasis, 'LOADED_WEIGHT');
  assert.equal(buyerView(upgraded).account.reservedFen, 8000000);
  assert.equal(buyerView(upgraded).account.availableFen, 2000000);
  assert.equal(buyerView(upgraded).deliveryAddresses[0].code, 'DST-JS-001');
  const beforeRestart = sellerView(upgraded);
  upgraded.close();

  const restarted = trackDatabase(t, openClassroomDatabase(path));

  assert.deepEqual(sellerView(restarted), beforeRestart);
  assert.equal(getCanonicalRoute(restarted).freightFenPerTon, 20000);
});

test('改过的旧行保留原值和空定位，示例路线不会链接到自有记录', (t) => {
  const { db: old, path } = openV1(t);
  old.exec(`
    UPDATE source_sites SET address = '学员填写的装车地址' WHERE id = 'source-01';
    UPDATE delivery_addresses SET address = '学员填写的卸车地址' WHERE id = 'address-01';
    UPDATE routes SET freight_fen_per_ton = 23900 WHERE id = 'route-01';
    INSERT INTO sellers VALUES ('seller-student', '学员卖家');
    INSERT INTO source_sites VALUES ('source-02', 'seller-student', '学员仓库', '课堂测试地址', 'ENABLED');
    INSERT INTO delivery_addresses VALUES ('address-02', 'buyer-01', '学员新增收货地', '课堂测试地址', 'APPROVED');
    CREATE TABLE student_orders (id TEXT PRIMARY KEY);
    INSERT INTO student_orders VALUES ('lesson-order');
  `);
  old.close();

  const db = trackDatabase(t, openClassroomDatabase(path));
  t.after(() => {
    if (db.isOpen) db.close();
  });
  const route = getCanonicalRoute(db);
  assert.equal(route.sourceSite.address, '学员填写的装车地址');
  assert.equal(route.sourceSite.location, null);
  assert.equal(route.sourceSite.kind, null);
  assert.equal(route.deliveryAddress.address, '学员填写的卸车地址');
  assert.equal(route.deliveryAddress.location, null);
  assert.equal(route.deliveryAddress.wechatLocation, null);
  assert.equal(route.straightDistanceKm, null);
  assert.equal(route.freightFenPerTon, 23900);
  assert.equal(route.code, null);
  assert.equal(route.status, 'ENABLED');
  assert.equal(buyerView(db).deliveryAddresses[1].name, '学员新增收货地');
  assert.equal(buyerView(db).deliveryAddresses[1].location, null);
  assert.equal(db.prepare('SELECT id FROM student_orders').get().id, 'lesson-order');
  assert.equal(
    db.prepare("SELECT seller_id FROM source_sites WHERE id = 'source-02'").get().seller_id,
    'seller-student',
  );
  assert.equal(
    sellerView(db).sourceDirectory.some(({ id }) => id === 'source-02'),
    false,
  );
  assert.equal(
    sellerView(db).routeDirectory.some(({ id }) => id === 'route-02'),
    false,
  );
});

test('目录只读取有权查看的地点，停用源点不会出现在可选线路', (t) => {
  const db = openClassroomDatabase(':memory:');
  t.after(() => {
    if (db.isOpen) db.close();
  });
  db.exec(`
    INSERT INTO buyers VALUES ('buyer-other', '其他买家', 'APPROVED');
    INSERT INTO sellers VALUES ('seller-other', '其他卖家');
    INSERT INTO source_sites (id, seller_id, name, address, status)
      VALUES ('source-other', 'seller-other', '其他货源', '课堂测试地址', 'ENABLED');
    INSERT INTO delivery_addresses (id, buyer_id, name, address, status, latitude)
      VALUES ('address-other', 'buyer-other', '其他收货地', '课堂测试地址', 'APPROVED', 31);
    INSERT INTO delivery_addresses (id, buyer_id, name, address, status)
      VALUES ('address-pending', 'buyer-01', '待审收货地', '课堂测试地址', 'PENDING');
    INSERT INTO routes (id, source_site_id, delivery_address_id, freight_fen_per_ton)
      VALUES
        ('route-other', 'source-other', 'address-other', 12000),
        ('route-pending', 'source-01', 'address-pending', 12000),
        ('route-disabled-source', 'source-08', 'address-01', 12000),
        ('route-without-coordinate-pair', 'source-01', 'address-other', 12000);
  `);
  const seller = sellerView(db);
  const buyer = buyerView(db);
  assert.equal(
    buyer.deliveryAddresses.some(({ id }) => id === 'address-other' || id === 'address-pending'),
    false,
  );
  assert.equal(
    seller.sourceDirectory.some(({ id }) => id === 'source-other'),
    false,
  );
  assert.equal(
    seller.routeDirectory.some(({ id }) => id === 'route-other' || id === 'route-pending'),
    false,
  );
  assert.ok(seller.routeDirectory.some(({ id }) => id === 'route-disabled-source'));
  assert.equal(
    seller.routes.some(({ id }) => id === 'route-disabled-source'),
    false,
  );
  // A pre-existing route is not enough to authorize reading an unrelated buyer's site.
  assert.ok(!seller.routeDirectory.some(({ id }) => id === 'route-without-coordinate-pair'));
  assert.ok(
    !readSetup(db, 'seller-01').routeDirectory.some(
      ({ id }) => id === 'route-without-coordinate-pair',
    ),
  );
  db.exec(
    "INSERT INTO contracts (id, buyer_id, seller_id, status, expires_at) VALUES ('contract-other', 'buyer-other', 'seller-01', 'ACTIVE', '2099-12-31')",
  );
  const partial = readSetup(db, 'seller-01').routes.find(
    ({ id }) => id === 'route-without-coordinate-pair',
  );
  assert.equal(partial.deliveryAddress.location, null);
  assert.equal(partial.straightDistanceKm, null);
});

test('数据库扩展冲突时会回滚全部迁移步骤和版本记录', (t) => {
  const { db: old, path } = openV1(t);
  old.exec("ALTER TABLE routes ADD COLUMN code TEXT DEFAULT 'student-code'");
  old.close();

  assert.throws(() => openClassroomDatabase(path), /duplicate column name: code/);
  const db = trackDatabase(t, new DatabaseSync(path));
  t.after(() => {
    if (db.isOpen) db.close();
  });
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 1);
  assert.equal(
    db
      .prepare('PRAGMA table_info(source_sites)')
      .all()
      .some(({ name }) => name === 'code'),
    false,
  );
  assert.equal(
    db.prepare("SELECT code FROM routes WHERE id = 'route-01'").get().code,
    'student-code',
  );
  assert.equal(
    db.prepare("SELECT total_fen FROM accounts WHERE id = 'account-01'").get().total_fen,
    10000000,
  );
});
