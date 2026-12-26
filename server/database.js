import { mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import { addLocationDirectories } from './migrations/002-location-directories.js';

const defaultDbPath = fileURLToPath(new URL('../data/classroom.sqlite', import.meta.url));
export const classroomSchemaVersion = 8;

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

function initializeDatabase(db) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const { user_version: version } = db.prepare('PRAGMA user_version').get();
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
      if (version < 4) {
        db.exec(readFileSync(new URL('./migrations/004-quotes.sql', import.meta.url), 'utf8'));
      }
      if (version === 4) {
        const columns = new Set(
          db
            .prepare('PRAGMA table_info(quotes)')
            .all()
            .map((col) => col.name),
        );
        if (!columns.has('status')) {
          db.exec(`
            ALTER TABLE quotes ADD COLUMN status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'SUPERSEDED', 'REVOKED'));
            ALTER TABLE quotes ADD COLUMN voided_at TEXT;
            ALTER TABLE quotes ADD COLUMN idempotency_key TEXT;
            CREATE INDEX IF NOT EXISTS idx_quotes_source_valid_status ON quotes (source_site_id, status, valid_until);
            CREATE UNIQUE INDEX IF NOT EXISTS idx_quotes_seller_idempotency
              ON quotes (seller_id, idempotency_key)
              WHERE idempotency_key IS NOT NULL;
          `);
        }
      }
      if (version < 5) {
        db.exec(
          readFileSync(new URL('./migrations/005-deposits-ledger.sql', import.meta.url), 'utf8'),
        );
      }
      if (version < 6) {
        db.exec(readFileSync(new URL('./migrations/006-orders.sql', import.meta.url), 'utf8'));
      }
      if (version < 7) {
        db.exec(
          readFileSync(new URL('./migrations/007-order-fulfillment.sql', import.meta.url), 'utf8'),
        );
      }
      if (version < 8) {
        db.exec(
          readFileSync(new URL('./migrations/008-order-settlement.sql', import.meta.url), 'utf8'),
        );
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
