import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openClassroomDatabase, classroomSchemaVersion } from '../server/database.js';
import { addLocationDirectories } from '../server/migrations/002-location-directories.js';
import * as trade from '../server/trade.js';

function fixture(t, version) {
  const dir = mkdtempSync(join(tmpdir(), 'lng-trade-migration-')),
    path = join(dir, 'test.sqlite'),
    connections = [];
  const track = (db) => {
    connections.push(db);
    return db;
  };
  t.after(() => {
    for (const db of connections) if (db.isOpen) db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  if (version === 0) return { path, track };
  const db = track(new DatabaseSync(path));
  db.exec(readFileSync(new URL('../server/schema.sql', import.meta.url), 'utf8'));
  db.exec(
    `INSERT INTO buyers VALUES('buyer-01','课堂买家 A','APPROVED');INSERT INTO sellers VALUES('seller-01','课堂卖家 A');INSERT INTO ops_organizations VALUES('ops-01','课堂运营');INSERT INTO identities VALUES('buyer-user','buyer','buyer-01','买家','classroom-buyer');INSERT INTO identities VALUES('seller-user','seller','seller-01','卖家','classroom-seller');INSERT INTO identities VALUES('ops-user','ops','ops-01','运营','classroom-ops');INSERT INTO contracts VALUES('contract-01','buyer-01','seller-01','ACTIVE','2099-12-31');INSERT INTO accounts VALUES('account-01','buyer-01','ACTIVE',10000000,100000);INSERT INTO source_sites VALUES('source-01','seller-01','课堂货源地 A','课堂示例区 · 供货点 1','ENABLED');INSERT INTO delivery_addresses VALUES('address-01','buyer-01','课堂收货地 A','课堂示例区 · 收货点 1','APPROVED');INSERT INTO routes VALUES('route-01','source-01','address-01',20000);INSERT INTO source_sites VALUES('custom','seller-01','自定义','保留地址','DISABLED');`,
  );
  if (version >= 2)
    addLocationDirectories(
      db,
      JSON.parse(readFileSync(new URL('../server/seed.json', import.meta.url), 'utf8')),
      { fresh: false },
    );
  if (version >= 3) {
    db.exec(
      readFileSync(
        new URL('../server/migrations/003-contract-settlement.sql', import.meta.url),
        'utf8',
      ),
    );
    db.exec(`UPDATE contracts SET settlement_basis='UNLOADED_WEIGHT'`);
  }
  db.exec('PRAGMA user_version=' + version);
  db.close();
  return { path, track };
}
for (const version of [0, 1, 2, 3])
  test('v' + version + ' 升级版本4保留业务ID/余额/自定义及重启不重放', (t) => {
    const f = fixture(t, version),
      db = f.track(openClassroomDatabase(f.path));
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, classroomSchemaVersion);
    assert.equal(db.prepare('SELECT count(*) n FROM orders').get().n, 0);
    if (version) {
      assert.equal(db.prepare('SELECT total_fen FROM accounts').get().total_fen, 10000000);
      assert.equal(db.prepare('SELECT reserved_fen FROM accounts').get().reserved_fen, 100000);
      assert.equal(
        db.prepare('SELECT address FROM source_sites WHERE id=?').get('custom').address,
        '保留地址',
      );
    }
    if (version === 3)
      assert.equal(
        db.prepare('SELECT settlement_basis FROM contracts').get().settlement_basis,
        'UNLOADED_WEIGHT',
      );
    db.close();
    const again = f.track(openClassroomDatabase(f.path));
    assert.equal(again.prepare('SELECT count(*) n FROM orders').get().n, 0);
    if (version)
      assert.equal(again.prepare('SELECT reserved_fen FROM accounts').get().reserved_fen, 100000);
  });
test('迁移中途失败表结构数据和版本均回滚，修复后可重试', (t) => {
  const f = fixture(t, 3),
    old = f.track(new DatabaseSync(f.path));
  old.exec('CREATE TABLE fund_entries(blocked TEXT)');
  old.close();
  assert.throws(() => openClassroomDatabase(f.path), /already exists/);
  const check = f.track(new DatabaseSync(f.path));
  assert.equal(check.prepare('PRAGMA user_version').get().user_version, 3);
  assert.equal(
    check.prepare('SELECT count(*) n FROM sqlite_master WHERE name=?').get('quotes').n,
    0,
  );
  assert.equal(check.prepare('SELECT total_fen FROM accounts').get().total_fen, 10000000);
  check.exec('DROP TABLE fund_entries');
  check.close();
  assert.equal(
    f.track(openClassroomDatabase(f.path)).prepare('PRAGMA user_version').get().user_version,
    4,
  );
});
test('报价、订单、附件、状态和资金关闭重启后保持一致', (t) => {
  const f = fixture(t, 0),
    db = f.track(openClassroomDatabase(f.path)),
    seller = trade.identity(db, 'Bearer classroom-seller'),
    buyer = trade.identity(db, 'Bearer classroom-buyer'),
    ops = trade.identity(db, 'Bearer classroom-ops');
  trade.deposit(db, ops, {
    buyerId: 'buyer-01',
    paymentReference: 'RESTART',
    amountYuan: '100000',
  });
  const quote = trade.publishQuote(db, seller, {
    sourceSiteId: 'source-01',
    factoryPriceYuanPerTon: '3800',
    validUntil: '2099-12-31T00:00Z',
  }).quote;
  const order = trade.createOrder(db, buyer, {
    quoteId: quote.id,
    deliveryAddressId: 'address-01',
    quantityTons: '20',
    requestedArrivalAt: '2026-01-01T00:00Z',
    requestId: 'RESTART',
  }).order;
  trade.orderAction(db, seller, order.id, 'accept');
  trade.orderAction(db, seller, order.id, 'start-delivery');
  const content = Buffer.from('%PDF-1.4 classroom receipt'),
    ids = ['loading', 'unloading'].map(
      (kind) =>
        trade.uploadAttachment(db, seller, order.id, kind, '单据.pdf', 'application/pdf', content)
          .attachment.id,
    );
  const saved = trade.saveFulfillment(db, seller, order.id, {
    draftVersion: trade.readOrder(db, seller, order.id).order.draftVersion,
    loadedTons: '20',
    unloadedTons: '19.9',
    settlementTons: '20',
    attachmentIds: ids,
  });
  trade.orderAction(db, seller, order.id, 'submit-fulfillment', {
    draftVersion: saved.order.draftVersion,
  });
  db.close();
  const again = f.track(openClassroomDatabase(f.path)),
    result = trade.readOrder(again, buyer, order.id).order;
  assert.equal(result.status, 'AWAITING_BUYER_CONFIRMATION');
  assert.equal(result.settlementKg, 20000);
  assert.equal(result.attachments.length, 2);
  assert.deepEqual(
    Buffer.from(trade.readAttachment(again, buyer, order.id, ids[0]).content),
    content,
  );
  assert.equal(trade.account(again, 'buyer-01').reservedFen, 8000000);
  assert.equal(trade.listQuotes(again, seller, new URLSearchParams()).quotes.length, 1);
});
