import { mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import { addLocationDirectories } from './migrations/002-location-directories.js';
import { initTrade } from './trade.js';
import { initProofs } from './proofs.js';
import { initAudit } from './audit.js';

const defaultDbPath = fileURLToPath(new URL('../data/classroom.sqlite', import.meta.url));
export const classroomSchemaVersion = 5;

function insertFoundationSeed(db, { buyer, seller, ops, identities, contract, account }) {
  db.prepare('INSERT INTO buyers (id, name, status) VALUES (?, ?, ?)').run(
    buyer.id,
    buyer.name,
    buyer.status,
  );
  db.prepare('INSERT INTO sellers (id, name) VALUES (?, ?)').run(seller.id, seller.name);
  db.prepare('INSERT INTO ops_organizations (id, name) VALUES (?, ?)').run(ops.id, ops.name);

  const insertIdentity = db.prepare(`
    INSERT INTO identities (id, role, subject_id, display_name, token) VALUES (?, ?, ?, ?, ?)
  `);
  for (const identity of identities) {
    insertIdentity.run(
      identity.id,
      identity.role,
      identity.subjectId,
      identity.displayName,
      identity.token,
    );
  }

  db.prepare(
    `
    INSERT INTO contracts (id, buyer_id, seller_id, status, expires_at) VALUES (?, ?, ?, ?, ?)
  `,
  ).run(contract.id, contract.buyerId, contract.sellerId, contract.status, contract.expiresAt);

  db.prepare(
    `
    INSERT INTO accounts (id, buyer_id, status, total_fen, reserved_fen) VALUES (?, ?, ?, ?, ?)
  `,
  ).run(account.id, account.buyerId, account.status, account.totalFen, account.reservedFen);
}

// An older classroom database may contain a partial classroom trade schema.
// SQLite's IF NOT EXISTS does not validate an existing table, constraint or index.
function sqlTokens(sql) {
  // Treat incidental formatting as equivalent without changing quoted SQL literals.
  return JSON.stringify(
    (sql.match(/'(?:''|[^'])*'|\w+|[^\s]/gu) ?? []).map((token) =>
      token.startsWith("'") ? token : token.toLowerCase(),
    ),
  );
}

function addTradeSchema(db) {
  const old = new Map(
    db
      .prepare(
        "SELECT lower(name) AS name, sql FROM sqlite_schema WHERE lower(name) GLOB 'trade_*'",
      )
      .all()
      .map(({ name, sql }) => [name, sql]),
  );
  initTrade(db);
  if (!old.size) return;

  // Reuse the exact schema supplied by the migration, including unique indexes and checks.
  const reference = new DatabaseSync(':memory:');
  try {
    initTrade(reference);
    const objects = reference
      .prepare("SELECT type, name, sql FROM sqlite_schema WHERE name GLOB 'trade_*'")
      .all();
    for (const { type, name, sql } of objects) {
      if (!old.has(name)) continue;
      if (sqlTokens(old.get(name)) !== sqlTokens(sql)) {
        throw new Error(`交易迁移冲突：${name} 与当前结构不兼容，已保留原数据。`);
      }
      if (
        type === 'table' &&
        db.prepare('SELECT 1 FROM pragma_foreign_key_check(?) LIMIT 1').get(name)
      ) {
        throw new Error(`交易迁移冲突：${name} 存在缺失的关联记录，已保留原数据。`);
      }
    }
  } finally {
    reference.close();
  }
}

function initializeDatabase(db) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const { user_version: version } = db.prepare('PRAGMA user_version').get();
    if (version > classroomSchemaVersion)
      throw new Error('数据库版本高于当前应用支持的版本，未做更改。');
    if (version < classroomSchemaVersion) {
      const seed = JSON.parse(readFileSync(new URL('./seed.json', import.meta.url), 'utf8'));
      if (version === 0) {
        db.exec(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));
        insertFoundationSeed(db, seed);
      }
      // Keep the schema changes, fixture enrichment and version marker in one transaction.
      if (version < 2) addLocationDirectories(db, seed, { fresh: version === 0 });
      if (version < 3) {
        db.exec(
          readFileSync(
            new URL('./migrations/003-contract-settlement.sql', import.meta.url),
            'utf8',
          ),
        );
        // The classroom example has an explicit agreement. Other contracts may have none.
        const { id, buyerId, sellerId, settlementBasis } = seed.contract;
        db.prepare(
          `
          UPDATE contracts SET settlement_basis = ?
           WHERE id = ? AND buyer_id = ? AND seller_id = ? AND settlement_basis IS NULL
        `,
        ).run(settlementBasis, id, buyerId, sellerId);
      }
      if (version < 4) addTradeSchema(db);
      if (version < 5) {
        // All pre-v5 orders used loaded weight, even if today's contract differs.
        db.exec(`CREATE TABLE order_metering (
          orderId TEXT PRIMARY KEY REFERENCES trade_orders(id),
          settlementBasis TEXT NOT NULL CHECK(settlementBasis IN ('LOADED_WEIGHT','UNLOADED_WEIGHT'))
        ) STRICT;
        INSERT INTO order_metering SELECT id,'LOADED_WEIGHT' FROM trade_orders;`);
        initAudit(db);
        initProofs(db);
      }
      db.exec(`PRAGMA user_version = ${classroomSchemaVersion}`);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function openClassroomDatabase(dbPath = process.env.CLASSROOM_DB_PATH || defaultDbPath) {
  if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000');
    initializeDatabase(db);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
