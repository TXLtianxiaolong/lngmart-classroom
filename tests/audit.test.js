import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findIdentity } from '../server/bootstrap.js';
import { openClassroomDatabase } from '../server/database.js';
import { trade, readTrade } from '../server/trade.js';

const payment = { action: 'deposit', paymentNo: 'P01', buyerId: 'buyer-01', amountFen: 8000000 };
const reversal = { action: 'reverse', paymentNo: 'P01', reason: '付款单金额录入错误' };
function setup(t) {
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  const user = (role) => findIdentity(db, 'Bearer classroom-' + role);
  function write(role, body) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = trade(db, user(role), body);
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  const read = (role = 'ops') => readTrade(db, user(role));
  const balance = () =>
    db.prepare('SELECT total_fen,reserved_fen FROM accounts WHERE buyer_id=?').get(payment.buyerId);
  write('ops', payment);
  function place() {
    const future = new Date(Date.now() + 86400000).toISOString();
    const { id: quoteId } = write('seller', {
      action: 'quote',
      sourceId: 'source-01',
      priceFenPerTon: 380000,
      expiresAt: future,
    });
    const { id: orderId } = write('buyer', {
      action: 'order',
      requestId: 'A01',
      quoteId,
      addressId: 'address-01',
      weightKg: 20000,
      deliveredFenPerTon: 400000,
      arrivalAt: future,
    });
    return orderId;
  }
  return { db, write, read, balance, place };
}

test('只有运营可全额冲正，原流水、原因和操作身份可查，重放不新增流水', (t) => {
  const { write, read, balance } = setup(t);
  for (const role of ['seller', 'buyer']) {
    assert.throws(() => write(role, reversal), { status: 403 });
    assert.equal(read(role).audit, undefined);
  }
  for (const extra of [
    { reason: ' ' },
    { reason: 'x'.repeat(201) },
    { amountFen: 1 },
    { buyerId: 'b2' },
  ]) {
    assert.throws(() => write('ops', { ...reversal, ...extra }), { status: 400 });
  }
  assert.throws(() => write('ops', { ...reversal, paymentNo: 'missing' }), { status: 404 });
  write('ops', reversal);
  assert.throws(() => write('ops', reversal), { status: 409 });
  assert.throws(() => write('ops', payment), { status: 409 });
  const { ledger, audit } = read();
  assert.deepEqual(
    ledger.map((r) => [r.type, r.amountFen, r.paymentNo]),
    [
      ['冲正', 8000000, 'P01'],
      ['到账', 8000000, 'P01'],
    ],
  );
  assert.equal(audit.reversals[0].reason, reversal.reason);
  assert.equal(audit.reversals[0].operatorId, 'user-ops');
  assert.deepEqual(audit.issues, []);
  assert.equal(balance().total_fen, 0);
});

test('写入冲正流水失败时总额和冲正记录同时回滚', (t) => {
  const { db, read, write, balance } = setup(t);
  db.exec(
    "CREATE TRIGGER fail_reverse BEFORE INSERT ON trade_ledger WHEN NEW.type='冲正' BEGIN SELECT RAISE(ABORT,'rollback'); END",
  );
  assert.throws(() => write('ops', reversal), /rollback/);
  assert.equal(balance().total_fen, 8000000);
  assert.equal(read().audit.reversals.length, 0);
  assert.equal(read().ledger.length, 1);
  db.exec('DROP TRIGGER fail_reverse');
  write('ops', reversal);
  assert.equal(balance().total_fen, 0);
});

test('冲正不可动用冻结或已补冻的款项，查账识别错扣和余额异常但不改写', (t) => {
  const { db, read, write, place, balance } = setup(t);
  const orderId = place();
  assert.throws(() => write('ops', reversal), { status: 409 });
  assert.equal(balance().reserved_fen, 8000000);
  const seller = (action, extra = {}) => write('seller', { action, orderId, version: 0, ...extra });
  seller('accept');
  seller('dispatch');
  seller('submit', {
    trip: '01',
    loadProof: 'A',
    unloadProof: 'B',
    loadedKg: 20100,
    unloadedKg: 19900,
  });
  write('buyer', { action: 'confirm', orderId, version: 1 });
  write('ops', { ...payment, paymentNo: 'P02', orderId, version: 1, amountFen: 40000 });
  write('ops', { ...payment, paymentNo: 'P03', amountFen: 50000 });
  assert.throws(() => write('ops', { ...reversal, paymentNo: 'P02' }), /补冻/);
  seller('confirm', { version: 1 });
  const { ledger, audit } = read();
  assert.deepEqual(audit.issues, []);
  assert.deepEqual(
    ledger
      .filter((r) => r.orderId === orderId)
      .reverse()
      .map((r) => r.type),
    ['冻结', '到账', '补冻', '解冻', '扣款'],
  );
  db.exec("UPDATE trade_ledger SET amountFen=1 WHERE type='扣款'");
  const issues = read().audit.issues;
  assert.ok(issues.some((r) => r.orderId === orderId && r.message.includes('扣款')));
  assert.ok(issues.some((r) => r.message.includes('账户')));
  assert.equal(balance().total_fen, 50000);
  assert.equal(read().ledger.find((r) => r.type === '扣款').amountFen, 1);
});

test('快照缺失、流水订单不存在及补冻缺原到账均标记，核验保持只读', (t) => {
  const { db, place, read } = setup(t);
  const orderId = place();
  db.prepare('DELETE FROM order_metering WHERE orderId=?').run(orderId);
  db.exec(`PRAGMA foreign_keys=OFF;
    INSERT INTO trade_ledger(buyerId,orderId,paymentNo,type,amountFen,createdAt)
    VALUES('buyer-01','not-an-order','missing-payment','补冻',100,'2026-01-01T12:00:00.000Z');
    PRAGMA foreign_keys=ON;`);
  const { audit } = read();
  assert.ok(
    audit.issues.some((row) => row.orderId === orderId && row.message.includes('计量约定')),
  );
  assert.ok(
    audit.issues.some((row) => row.orderId === 'not-an-order' && row.message.includes('对应订单')),
  );
  assert.ok(
    audit.issues.some(
      (row) => row.paymentNo === 'missing-payment' && row.message.includes('原到账'),
    ),
  );
  assert.deepEqual(read().audit, audit);
});
