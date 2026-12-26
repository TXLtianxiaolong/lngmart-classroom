import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';

import { classroomSchemaVersion, openClassroomDatabase } from '../server/database.js';
import { initTrade } from '../server/trade.js';

function using(db, inspect) {
  try {
    return inspect(db);
  } finally {
    db.close();
  }
}

// Isolated fixtures only: no connection to the repository's data/classroom.sqlite.
function versionThree(t) {
  const directory = mkdtempSync(join(tmpdir(), 'lng-schema-'));
  const path = join(directory, 'fixture.sqlite');
  t.after(() => {
    rmSync(path, { force: true });
    rmdirSync(directory);
  });
  using(new DatabaseSync(path), (db) => {
    for (const file of [
      'schema.sql',
      'migrations/002-location-directories.sql',
      'migrations/003-contract-settlement.sql',
    ]) {
      db.exec(readFileSync(new URL('../server/' + file, import.meta.url), 'utf8'));
    }
    db.exec(`
      INSERT INTO buyers VALUES ('b', '旧买家', 'APPROVED');
      INSERT INTO sellers VALUES ('s', '旧卖家');
      INSERT INTO contracts VALUES ('c', 'b', 's', 'ACTIVE', '2099-12-31', 'LOADED_WEIGHT');
      INSERT INTO accounts VALUES ('a', 'b', 'ACTIVE', 12000, 3000);
      INSERT INTO source_sites (id,seller_id,name,address,status) VALUES ('site','s','旧货源','地址','ENABLED');
      CREATE TABLE classroom_history (memo TEXT);
      INSERT INTO classroom_history VALUES ('旧流水');
      PRAGMA user_version = 3;
    `);
  });
  return path;
}

test('v3 升级及重启均保留账户、合同、课堂历史与已有的兼容交易记录', (t) => {
  const path = versionThree(t);
  // Pre-release fixture: trade tables and rows exist, but the v4 indexes/marker do not.
  const tables = using(openClassroomDatabase(':memory:'), (db) =>
    db
      .prepare(
        "SELECT sql FROM sqlite_schema WHERE type='table' AND name GLOB 'trade_*' ORDER BY rowid",
      )
      .all(),
  );
  using(new DatabaseSync(path), (db) => {
    for (const { sql } of tables) db.exec(sql);
    db.exec("INSERT INTO trade_quotes VALUES ('q','site',380000,'2099-01-01T00:00:00.000Z')");
    db.exec(
      "INSERT INTO trade_ledger (buyerId,paymentNo,type,amountFen,createdAt) VALUES ('b','P-old','到账',12000,'2026-01-01T00:00:00.000Z')",
    );
  });
  for (let startup = 0; startup < 2; startup++) {
    using(openClassroomDatabase(path), (db) => {
      assert.equal(db.prepare('PRAGMA user_version').get().user_version, classroomSchemaVersion);
      assert.deepEqual(
        { ...db.prepare('SELECT id,total_fen,reserved_fen FROM accounts').get() },
        { id: 'a', total_fen: 12000, reserved_fen: 3000 },
      );
      assert.equal(
        db.prepare("SELECT settlement_basis FROM contracts WHERE id='c'").get().settlement_basis,
        'LOADED_WEIGHT',
      );
      assert.equal(db.prepare('SELECT memo FROM classroom_history').get().memo, '旧流水');
      assert.deepEqual(
        db
          .prepare('SELECT id FROM trade_quotes')
          .all()
          .map((r) => r.id),
        ['q'],
      );
      assert.deepEqual(
        db
          .prepare('SELECT buyerId,paymentNo,type,amountFen FROM trade_ledger')
          .all()
          .map((r) => ({ ...r })),
        [{ buyerId: 'b', paymentNo: 'P-old', type: '到账', amountFen: 12000 }],
      );
      assert.equal(
        db
          .prepare(
            "SELECT count(*) AS n FROM sqlite_schema WHERE type='index' AND name IN ('trade_payment','trade_once')",
          )
          .get().n,
        2,
      );
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    });
  }
});

test('v3 同名但不兼容的交易表不会被认可，已新建的表、索引和版本一并回滚', (t) => {
  const path = versionThree(t);
  using(new DatabaseSync(path), (db) => {
    db.exec("CREATE TABLE trade_quotes (memo TEXT); INSERT INTO trade_quotes VALUES ('旧结构')");
  });
  assert.throws(() => openClassroomDatabase(path), /交易迁移冲突.*trade_quotes/);
  using(new DatabaseSync(path), (db) => {
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 3);
    assert.deepEqual(
      db
        .prepare("SELECT name FROM sqlite_schema WHERE name GLOB 'trade_*'")
        .all()
        .map((r) => r.name),
      ['trade_quotes'],
    );
    assert.equal(db.prepare('SELECT memo FROM trade_quotes').get().memo, '旧结构');
    assert.equal(db.prepare('SELECT total_fen FROM accounts').get().total_fen, 12000);
  });
});

test('旧交易结构正确但历史报价引用缺失货源时回滚，不删除旧行', (t) => {
  const path = versionThree(t);
  const quoteSql = using(
    openClassroomDatabase(':memory:'),
    (db) => db.prepare("SELECT sql FROM sqlite_schema WHERE name='trade_quotes'").get().sql,
  );
  using(new DatabaseSync(path), (db) => {
    db.exec('PRAGMA foreign_keys=OFF');
    db.exec(quoteSql);
    db.exec(
      "INSERT INTO trade_quotes VALUES ('orphan','missing',380000,'2099-01-01T00:00:00.000Z')",
    );
  });
  assert.throws(() => openClassroomDatabase(path), /交易迁移冲突.*trade_quotes.*关联记录/);
  using(new DatabaseSync(path), (db) => {
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 3);
    assert.equal(
      db.prepare("SELECT sourceId FROM trade_quotes WHERE id='orphan'").get().sourceId,
      'missing',
    );
    assert.equal(
      db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name='trade_ledger'").get().n,
      0,
    );
  });
});

test('v4 存量订单按原按装约定升级，不套用后来更改的合同，重启不重复写入', (t) => {
  const path = versionThree(t);
  using(new DatabaseSync(path), (db) => {
    initTrade(db);
    db.exec(`INSERT INTO delivery_addresses(id,buyer_id,name,address,status) VALUES('d','b','收货站','地址','APPROVED');
    INSERT INTO trade_quotes VALUES ('q','site',380000,'2099-01-01T00:00:00.000Z');
    INSERT INTO trade_orders(id,requestId,buyerId,sellerId,quoteId,addressId,sourceName,addressName,weightKg,arrivalAt,deliveredFenPerTon,estimatedFen,reservedFen)
    VALUES('old','r','b','s','q','d','旧货源','收货站',1000,'2099-01-01T00:00:00.000Z',3000,3000,3000);
    UPDATE contracts SET settlement_basis='UNLOADED_WEIGHT';
    PRAGMA user_version=4;`);
  });
  for (let i = 0; i < 2; i++)
    using(openClassroomDatabase(path), (db) => {
      assert.deepEqual(
        db
          .prepare('SELECT settlementBasis FROM order_metering')
          .all()
          .map((r) => r.settlementBasis),
        ['LOADED_WEIGHT'],
      );
      assert.equal(
        db.prepare('SELECT settlement_basis FROM contracts').get().settlement_basis,
        'UNLOADED_WEIGHT',
      );
      assert.equal(db.prepare('SELECT reservedFen FROM trade_orders').get().reservedFen, 3000);
    });
});

test('遇到高于当前应用的数据库版本时拒绝启动，不改写原版本', (t) => {
  const path = versionThree(t);
  const newer = classroomSchemaVersion + 1;
  using(new DatabaseSync(path), (db) => db.exec(`PRAGMA user_version = ${newer}`));
  assert.throws(() => openClassroomDatabase(path), /数据库版本高于/);
  using(new DatabaseSync(path), (db) => {
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, newer);
    assert.equal(db.prepare('SELECT memo FROM classroom_history').get().memo, '旧流水');
  });
});
