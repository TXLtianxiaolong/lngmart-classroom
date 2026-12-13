import { mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const defaultDbPath = fileURLToPath(new URL('../data/classroom.sqlite', import.meta.url));

function insertSeed(db) {
  const seed = JSON.parse(readFileSync(new URL('./seed.json', import.meta.url), 'utf8'));
  const { buyer, seller, ops, identities, sourceSite, deliveryAddress, contract, route, account } =
    seed;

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
    INSERT INTO source_sites (id, seller_id, name, address, status) VALUES (?, ?, ?, ?, ?)
  `,
  ).run(sourceSite.id, sourceSite.sellerId, sourceSite.name, sourceSite.address, sourceSite.status);

  db.prepare(
    `
    INSERT INTO delivery_addresses (id, buyer_id, name, address, status) VALUES (?, ?, ?, ?, ?)
  `,
  ).run(
    deliveryAddress.id,
    deliveryAddress.buyerId,
    deliveryAddress.name,
    deliveryAddress.address,
    deliveryAddress.status,
  );

  db.prepare(
    `
    INSERT INTO contracts (id, buyer_id, seller_id, status, expires_at) VALUES (?, ?, ?, ?, ?)
  `,
  ).run(contract.id, contract.buyerId, contract.sellerId, contract.status, contract.expiresAt);

  db.prepare(
    `
    INSERT INTO routes (id, source_site_id, delivery_address_id, freight_fen_per_ton) VALUES (?, ?, ?, ?)
  `,
  ).run(route.id, route.sourceSiteId, route.deliveryAddressId, route.freightFenPerTon);

  db.prepare(
    `
    INSERT INTO accounts (id, buyer_id, status, total_fen, reserved_fen) VALUES (?, ?, ?, ?, ?)
  `,
  ).run(account.id, account.buyerId, account.status, account.totalFen, account.reservedFen);
}

function initializeDatabase(db) {
  db.exec('BEGIN IMMEDIATE');
  try {
    // Mark the initial seed in the same transaction so a restart preserves student data.
    if (db.prepare('PRAGMA user_version').get().user_version === 0) {
      db.exec(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));
      insertSeed(db);
      db.exec('PRAGMA user_version = 1');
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
