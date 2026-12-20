import assert from 'node:assert/strict';
import test from 'node:test';

import { readBootstrap, readSetup, routeDestinations } from '../server/bootstrap.js';
import { openClassroomDatabase } from '../server/database.js';
import { toBuyerView } from '../web/buyer/profile.js';

function classroom(t, expiresAt, status = 'ACTIVE') {
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  if (expiresAt === null) db.exec('DELETE FROM contracts');
  else
    db.prepare('UPDATE contracts SET expires_at=?, status=? WHERE id=?').run(
      expiresAt,
      status,
      'contract-01',
    );
  db.exec('UPDATE accounts SET total_fen = 10000000, reserved_fen = 8000000');
  // 只允许上面的测试准备写入。后续任一查询意外写回会立即报错。
  db.exec('PRAGMA query_only=ON');
  return db;
}

function verify(db, status, label) {
  const buyer = readBootstrap(db, 'Bearer classroom-buyer');
  const ops = readBootstrap(db, 'Bearer classroom-ops');
  const seller = readBootstrap(db, 'Bearer classroom-seller');
  const setup = readSetup(db, 'seller-01');
  const view = toBuyerView(buyer);
  const eligible = status === 'ACTIVE';

  assert.equal(ops.buyers[0].contractStatus, status);
  if (status === null) {
    assert.equal(buyer.contract, null);
    assert.equal(view.contract, null);
  } else {
    assert.equal(buyer.contract.status, status);
    assert.equal(view.contract.status, label);
    assert.equal(view.contract.active, eligible);
  }

  assert.equal(view.deliveryAddresses.length, 3);
  assert.equal(view.account.total, '100,000.00');
  assert.equal(view.account.reserved, '80,000.00');
  assert.equal(view.account.available, '20,000.00');
  assert.deepEqual(ops.accounts[0], buyer.account);
  assert.equal(setup.routeDestinations.length, eligible ? 3 : 0);
  assert.deepEqual(routeDestinations(db, 'seller-01'), setup.routeDestinations);
  for (const { routes, routeDirectory } of [seller, setup]) {
    assert.equal(routes.length, eligible ? 7 : 0);
    assert.equal(routeDirectory.length, eligible ? 8 : 0);
  }
  return view.contract;
}

for (const [when, expiresAt, status, label] of [
  ['昨天', '2026-12-17', 'EXPIRED', '已过期'],
  ['今天', '2026-12-18', 'ACTIVE', '生效中'],
  ['明天', '2026-12-19', 'ACTIVE', '生效中'],
]) {
  test('合同到期日为' + when + '，买家、运营、线路和配置资格一致', (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-17T16:00:00Z') });
    const db = classroom(t, expiresAt);
    assert.equal(verify(db, status, label).expiresOn, expiresAt);
  });
}

test('北京时间到期日 23:59:59.999 仍有效，次日 00:00 立即过期，查询不改写存量记录', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-31T15:59:59.999Z') });
  const db = classroom(t, '2026-12-31');
  const original = () => ({
    contracts: db.prepare('SELECT * FROM contracts').all(),
    accounts: db.prepare('SELECT * FROM accounts').all(),
    routes: db.prepare('SELECT * FROM routes ORDER BY id').all(),
  });
  const before = original();
  verify(db, 'ACTIVE', '生效中');
  t.mock.timers.tick(1);
  verify(db, 'EXPIRED', '已过期');
  assert.deepEqual(original(), before);
});

test('无合同、显式到期、暂停和停用均保持原状态，不允许配线', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-18T04:00:00Z') });
  verify(classroom(t, null), null);
  verify(classroom(t, '2099-12-31', 'EXPIRED'), 'EXPIRED', '已过期');
  verify(classroom(t, '2000-01-01', 'SUSPENDED'), 'SUSPENDED', '已暂停');
  verify(classroom(t, '2099-12-31', 'DISABLED'), 'DISABLED', '已停用');
});

test('无法确认到期日的历史合同不开放配线，保留企业和账户资料', (t) => {
  for (const expiresAt of ['', 'not-a-date', '2099-02-30']) {
    assert.equal(verify(classroom(t, expiresAt), 'INVALID', '待核对').expiresOn, '待核对');
  }
});

test('一个买家的合同过期不影响其他买家的可配站点及线路', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-17T16:00:00Z') });
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  db.exec(`
    UPDATE contracts SET expires_at='2026-12-17';
    INSERT INTO buyers VALUES ('buyer-02','课堂买家 B','APPROVED');
    INSERT INTO contracts (id, buyer_id, seller_id, status, expires_at)
      VALUES ('contract-02','buyer-02','seller-01','ACTIVE','2026-12-18');
    INSERT INTO delivery_addresses (id, buyer_id, name, address, status)
      VALUES ('address-04','buyer-02','新站','课堂地址','APPROVED');
    INSERT INTO routes (id, source_site_id, delivery_address_id,freight_fen_per_ton)
      VALUES ('route-09','source-01','address-04',20000);
    PRAGMA query_only=ON;
  `);
  const ops = readBootstrap(db, 'Bearer classroom-ops');
  assert.deepEqual(
    ops.buyers.map((buyer) => buyer.settlementBasis),
    ['LOADED_WEIGHT', null],
  );
  assert.deepEqual(
    ops.buyers.map(({ id, contractStatus }) => [id, contractStatus]),
    [
      ['buyer-01', 'EXPIRED'],
      ['buyer-02', 'ACTIVE'],
    ],
  );
  const setup = readSetup(db, 'seller-01');
  assert.deepEqual(
    setup.routeDestinations.map(({ id }) => id),
    ['address-04'],
  );
  assert.deepEqual(
    setup.routes.map(({ id }) => id),
    ['route-09'],
  );
  const seller = readBootstrap(db, 'Bearer classroom-seller');
  assert.deepEqual(
    seller.routeDirectory.map(({ id }) => id),
    ['route-09'],
  );
});
