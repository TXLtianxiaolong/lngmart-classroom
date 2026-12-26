import assert from 'node:assert/strict';
import { test } from 'node:test';

import { openClassroomDatabase } from '../server/database.js';
import { readLedger } from '../server/ledger.js';

function openLedger(t) {
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  return db;
}

function seedPendingOrder(db) {
  // A payment and an order can independently use the same number and primary key.
  db.exec(`
    INSERT INTO quotes (id, code, seller_id, source_site_id, ex_factory_fen_per_ton, valid_until, created_at)
    VALUES ('q', 'QTE-001', 'seller-01', 'source-01', 480000, '2099-12-01', '2026-12-01');
    INSERT INTO deposits (id, buyer_id, account_id, payment_no, amount_fen, recorded_by, created_at)
    VALUES ('doc', 'buyer-01', 'account-01', 'ORD-001', 12000000, 'user-ops', '2026-12-01');
    INSERT INTO orders (
      id, order_no, buyer_id, seller_id, account_id, contract_id, quote_id,
      source_site_id, delivery_address_id, route_id, settlement_basis,
      ex_factory_fen_per_ton, freight_fen_per_ton, delivered_fen_per_ton,
      planned_tons_hundredths, estimated_fen, frozen_fen, required_arrival_at,
      status, created_by, created_at, settlement_tons_hundredths, settlement_fen
    ) VALUES (
      'doc', 'ORD-001', 'buyer-01', 'seller-01', 'account-01', 'contract-01', 'q',
      'source-01', 'address-01', 'route-01', 'LOADED_WEIGHT',
      480000, 20000, 500000, 2000, 10000000, 10000000, '2026-12-03',
      'PENDING_SELLER_CONFIRM', 'user-buyer', '2026-12-02', 1990, 9950000
    );
    UPDATE accounts SET total_fen = 12000000, reserved_fen = 10000000;
    INSERT INTO ledger_entries (
      id, account_id, buyer_id, entry_type, reference_type, reference_id, reference_no,
      amount_fen, balance_total_fen, balance_reserved_fen, created_by, created_at
    ) VALUES
      ('freeze', 'account-01', 'buyer-01', 'FREEZE', 'ORDER', 'doc', 'ORD-001',
       10000000, 12000000, 10000000, 'user-buyer', '2026-12-02'),
      ('payment', 'account-01', 'buyer-01', 'DEPOSIT', 'DEPOSIT', 'doc', 'ORD-001',
       12000000, 12000000, 0, 'user-ops', '2026-12-01');
  `);
}

test('空库返回空流水，查询可以在只读连接上运行', (t) => {
  const db = openLedger(t);
  db.exec('PRAGMA query_only = ON');
  assert.deepEqual(readLedger(db), { entries: [] });
});

test('付款单与订单同号时按单据种类关联，组合条件按字面值匹配', (t) => {
  const db = openLedger(t);
  seedPendingOrder(db);
  db.exec('PRAGMA query_only = ON');
  const { entries } = readLedger(db, { referenceNo: 'ORD-001' });
  assert.deepEqual(
    entries.map((entry) => entry.id),
    ['freeze', 'payment'],
  );
  assert.deepEqual(
    readLedger(db, { referenceNo: '', entryType: '', buyerId: '' }).entries,
    entries,
  );
  assert.equal(entries[0].orderFrozenFen, 10_000_000);
  assert.equal(entries[0].orderSettledFen, null);
  assert.deepEqual(
    { ...entries[1] },
    {
      id: 'payment',
      buyerId: 'buyer-01',
      buyerName: '课堂买家 A',
      entryType: 'DEPOSIT',
      referenceType: 'DEPOSIT',
      referenceId: 'doc',
      referenceNo: 'ORD-001',
      createdAt: '2026-12-01',
      createdByName: '运营同学',
      amountFen: 12_000_000,
      balanceTotalFen: 12_000_000,
      balanceReservedFen: 0,
      balanceAvailableFen: 12_000_000,
      orderFrozenFen: null,
      orderSettledFen: null,
    },
  );
  const filters = { buyerId: 'buyer-01', referenceNo: 'ORD-001', entryType: 'DEPOSIT' };
  assert.deepEqual(readLedger(db, filters).entries, [entries[1]]);
  for (const mismatch of [
    { buyerId: 'buyer-02' },
    { referenceNo: 'ORD-%' },
    { entryType: 'OTHER' },
  ]) {
    assert.deepEqual(readLedger(db, { ...filters, ...mismatch }).entries, []);
  }
});

test('结算后保留逐笔历史余额和当前订单结果，同刻流水按写入倒序显示', (t) => {
  const db = openLedger(t);
  seedPendingOrder(db);
  db.exec(`
    UPDATE orders SET status = 'COMPLETED', frozen_fen = 0;
    UPDATE accounts SET total_fen = 2050000, reserved_fen = 0;
    INSERT INTO ledger_entries (
      id, account_id, buyer_id, entry_type, reference_type, reference_id, reference_no,
      amount_fen, balance_total_fen, balance_reserved_fen, created_by, created_at
    ) VALUES
      ('unfreeze', 'account-01', 'buyer-01', 'UNFREEZE', 'ORDER', 'doc', 'ORD-001',
       10000000, 12000000, 0, 'user-seller', '2026-12-03'),
      ('deduct', 'account-01', 'buyer-01', 'DEDUCT', 'ORDER', 'doc', 'ORD-001',
       9950000, 2050000, 0, 'user-seller', '2026-12-03');
    PRAGMA query_only = ON;
  `);
  const { entries } = readLedger(db);
  assert.deepEqual(
    entries.map((e) => [
      e.entryType,
      e.balanceTotalFen,
      e.balanceReservedFen,
      e.balanceAvailableFen,
      e.orderFrozenFen,
      e.orderSettledFen,
    ]),
    [
      ['DEDUCT', 2_050_000, 0, 2_050_000, 0, 9_950_000],
      ['UNFREEZE', 12_000_000, 0, 12_000_000, 0, 9_950_000],
      ['FREEZE', 12_000_000, 10_000_000, 2_000_000, 0, 9_950_000],
      ['DEPOSIT', 12_000_000, 0, 12_000_000, null, null],
    ],
  );
});
