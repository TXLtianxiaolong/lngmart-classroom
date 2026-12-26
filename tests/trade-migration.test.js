import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openClassroomDatabase, classroomSchemaVersion } from '../server/database.js';

function file(t) {
  const folder = mkdtempSync(join(tmpdir(), 'lng-migrate-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return join(folder, 'lesson.sqlite');
}
function old(path) {
  const db = new DatabaseSync(path);
  for (const name of [
    'schema.sql',
    'migrations/002-location-directories.sql',
    'migrations/003-contract-settlement.sql',
  ]) {
    db.exec(readFileSync(new URL('../server/' + name, import.meta.url), 'utf8'));
  }
  db.exec(`INSERT INTO buyers VALUES ('custom','原企业','APPROVED');
 INSERT INTO accounts VALUES ('id','custom','ACTIVE',300000,200000);
 PRAGMA user_version=3;`);
  return db;
}
test('空库、已有 v3 库和同库重启只增加一次交易结构，保留原冻结', (t) => {
  for (const v3 of [false, true]) {
    const path = file(t);
    if (v3) old(path).close();
    for (let i = 0; i < 2; i++) {
      const db = openClassroomDatabase(path);
      try {
        assert.equal(db.prepare('PRAGMA user_version').get().user_version, classroomSchemaVersion);
        const [record] = db.prepare('SELECT * FROM accounts').all();
        assert.equal(record.buyer_id, v3 ? 'custom' : 'buyer-01');
        assert.equal(record.reserved_fen, v3 ? 200000 : 0);
        assert.equal(
          db.prepare('SELECT sum(amount_fen) AS n FROM opening_reserves').get().n,
          v3 ? 200000 : null,
        );
        for (const table of ['orders', 'ledger_entries', 'command_results'])
          assert.equal(db.prepare('SELECT count(*) AS n FROM ' + table).get().n, 0);
      } finally {
        db.close();
      }
    }
  }
});
test('迁移失败回滚全组，不覆盖课堂已有同名表', (t) => {
  const path = file(t);
  const db = old(path);
  db.exec('CREATE TABLE settlements (original TEXT)');
  db.close();
  assert.throws(() => openClassroomDatabase(path), /already exists/);
  const check = new DatabaseSync(path);
  assert.equal(check.prepare('PRAGMA user_version').get().user_version, 3);
  assert.throws(() => check.prepare('SELECT * FROM orders'), /no such table/);
  assert.equal(check.prepare('SELECT reserved_fen FROM accounts').get().reserved_fen, 200000);
  check.close();
});
