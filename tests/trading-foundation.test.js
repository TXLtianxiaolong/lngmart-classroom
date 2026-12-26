import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, test } from 'node:test';

import { readBootstrap } from '../server/bootstrap.js';
import { classroomSchemaVersion, openClassroomDatabase } from '../server/database.js';
import { createClassroomServer } from '../server/index.js';
import { createTradingRouter, dispatchTrading } from '../server/trading/router.js';
import {
  TradingError,
  appendOrderEvent,
  assertTransition,
  idempotentReply,
  moneyFen,
  overTolerance,
  transitionOrReplay,
  withinLoadCap,
  writeTransaction,
} from '../server/trading/helpers.js';

const tempDirectories = [];
// Windows keeps SQLite files locked until close; remove temp dirs after all test hooks ran.
after(() => {
  for (const directory of tempDirectories) {
    rmSync(directory, { force: true, recursive: true, maxRetries: 10, retryDelay: 100 });
  }
});

function tempDbPath(prefix) {
  const directory = mkdtempSync(join(tmpdir(), prefix));
  tempDirectories.push(directory);
  return join(directory, 'classroom.sqlite');
}

// 构造真实 version=3 旧课堂库：基线 + 002 + 003，保留学员自建数据。
function openV3() {
  const path = tempDbPath('lngmart-v3-');
  const db = new DatabaseSync(path);
  db.exec(readFileSync(new URL('../server/schema.sql', import.meta.url), 'utf8'));
  db.exec(`
    INSERT INTO buyers VALUES ('buyer-01', '课堂买家 A', 'APPROVED');
    INSERT INTO sellers VALUES ('seller-01', '课堂卖家 A');
    INSERT INTO ops_organizations VALUES ('ops-01', '课堂运营');
    INSERT INTO identities VALUES ('user-buyer', 'buyer', 'buyer-01', '采购同学', 'classroom-buyer');
    INSERT INTO identities VALUES ('user-seller', 'seller', 'seller-01', '销售同学', 'classroom-seller');
    INSERT INTO identities VALUES ('user-ops', 'ops', 'ops-01', '运营同学', 'classroom-ops');
    INSERT INTO contracts VALUES ('contract-01', 'buyer-01', 'seller-01', 'ACTIVE', '2099-12-31');
    INSERT INTO accounts VALUES ('account-01', 'buyer-01', 'ACTIVE', 10000000, 8000000);
    INSERT INTO source_sites VALUES ('source-01', 'seller-01', '课堂货源地 A', '课堂示例区 · 供货点 1', 'ENABLED');
    INSERT INTO delivery_addresses VALUES ('address-01', 'buyer-01', '课堂收货地 A', '课堂示例区 · 收货点 1', 'APPROVED');
    INSERT INTO routes VALUES ('route-01', 'source-01', 'address-01', 20000);
    INSERT INTO buyers VALUES ('buyer-b', '其他买家', 'APPROVED');
    INSERT INTO contracts VALUES ('contract-b', 'buyer-b', 'seller-01', 'ACTIVE', '2099-12-31');
    CREATE TABLE student_orders (id TEXT PRIMARY KEY);
    INSERT INTO student_orders VALUES ('lesson-order');
  `);
  db.exec(
    readFileSync(
      new URL('../server/migrations/002-location-directories.sql', import.meta.url),
      'utf8',
    ),
  );
  db.exec(
    readFileSync(
      new URL('../server/migrations/003-contract-settlement.sql', import.meta.url),
      'utf8',
    ),
  );
  db.exec("UPDATE contracts SET settlement_basis = 'LOADED_WEIGHT' WHERE id = 'contract-01'");
  db.exec('PRAGMA user_version = 3');
  return { db, path };
}

const tradingTables = [
  'quotes',
  'deposits',
  'orders',
  'fulfillments',
  'ledger_entries',
  'order_events',
  'disputes',
  'dispute_evidence',
  'account_events',
];

// 课堂订单夹具：4,000 元/吨到站价、20 吨、按装、30bp。
function seedOrder(db, { id = 'order-01', requestId = 'req-01', status = 'PENDING_ACCEPT' } = {}) {
  const now = '2026-12-26T08:00:00Z';
  db.prepare(
    `INSERT OR IGNORE INTO quotes
       (id, seller_id, source_site_id, ex_works_fen_per_ton, supply_kg, remaining_kg,
        pickup_modes, expires_at, status, created_at)
     VALUES ('quote-01', 'seller-01', 'source-01', 380000, 40000, 40000, 'BOTH',
             '2099-12-31T00:00:00Z', 'ACTIVE', ?)`,
  ).run(now);
  db.prepare(
    `INSERT INTO orders
       (id, order_no, buyer_id, seller_id, quote_id, contract_id, request_id,
        source_site_id, delivery_address_id, pickup_mode, quantity_kg, required_arrival_at,
        ex_works_fen_per_ton, freight_fen_per_ton, unit_price_fen_per_ton, truck_capacity_kg,
        estimated_fen, frozen_fen, settlement_basis, tolerance_bp, status, created_at, updated_at)
     VALUES (?, ?, 'buyer-01', 'seller-01', 'quote-01', 'contract-01', ?,
             'source-01', 'address-01', 'DELIVERY', 20000, '2026-12-27T08:00:00Z',
             380000, 20000, 400000, 22000, 8000000, 8000000, 'LOADED_WEIGHT', 30, ?, ?, ?)`,
  ).run(id, 'LNG-20261226-' + id.slice(-2), requestId, status, now, now);
  return db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
}

let ledgerSeq = 0;
function insertLedger(db, overrides = {}) {
  const row = {
    id: 'ledger-' + ++ledgerSeq,
    account_id: 'account-01',
    buyer_id: 'buyer-01',
    type: 'FREEZE',
    amount_fen: 8000000,
    balance_after_fen: 10000000,
    payment_ref: null,
    order_id: 'order-01',
    reversal_of_id: null,
    operator_id: 'user-ops',
    created_at: '2026-12-26T08:00:00Z',
    ...overrides,
  };
  db.prepare(
    `INSERT INTO ledger_entries
       (id, account_id, buyer_id, type, amount_fen, balance_after_fen,
        payment_ref, order_id, reversal_of_id, operator_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    row.id,
    row.account_id,
    row.buyer_id,
    row.type,
    row.amount_fen,
    row.balance_after_fen,
    row.payment_ref,
    row.order_id,
    row.reversal_of_id,
    row.operator_id,
    row.created_at,
  );
  return row.id;
}

test('新空库 0→4：全部交易表就绪，预置允差与单车载量正确', (t) => {
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  assert.equal(classroomSchemaVersion, 4);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 4);
  assert.equal(
    db.prepare("SELECT tolerance_bp FROM contracts WHERE id = 'contract-01'").get().tolerance_bp,
    30,
  );
  const names = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all()
    .map(({ name }) => name);
  for (const table of tradingTables) assert.ok(names.includes(table), table);
  const indexes = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND sql LIKE '%UNIQUE%'")
    .all()
    .map(({ name }) => name);
  for (const index of [
    'ledger_one_freeze_per_order',
    'ledger_one_deduct_per_order',
    'ledger_one_release_per_order',
    'ledger_one_deposit_per_ref',
    'ledger_one_reversal_per_deposit',
  ])
    assert.ok(indexes.includes(index), index);
  for (const role of ['buyer', 'seller', 'ops']) {
    const { scenario } = readBootstrap(db, 'Bearer classroom-' + role);
    assert.equal(scenario.truckCapacityKg, 22000);
    assert.equal(scenario.plannedTons, 20);
  }
});

test('新空库文件路径初始化后重启不重复迁移', (t) => {
  const path = tempDbPath('lngmart-fresh-');
  const first = openClassroomDatabase(path);
  first.close();
  const db = openClassroomDatabase(path);
  t.after(() => db.close());
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 4);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM contracts').get().n, 1);
  assert.equal(
    db.prepare("SELECT tolerance_bp FROM contracts WHERE id = 'contract-01'").get().tolerance_bp,
    30,
  );
});

test('旧课堂库 3→4 仅执行 004：旧数据保留、允差幂等回填', (t) => {
  const { db: old, path } = openV3();
  old.close();
  const db = openClassroomDatabase(path);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 4);
  assert.equal(
    db.prepare("SELECT tolerance_bp FROM contracts WHERE id = 'contract-01'").get().tolerance_bp,
    30,
  );
  // 其他合同不强行回填。
  assert.equal(
    db.prepare("SELECT tolerance_bp FROM contracts WHERE id = 'contract-b'").get().tolerance_bp,
    null,
  );
  assert.equal(db.prepare('SELECT id FROM student_orders').get().id, 'lesson-order');
  const account = db.prepare("SELECT * FROM accounts WHERE id = 'account-01'").get();
  assert.equal(account.total_fen, 10000000);
  assert.equal(account.reserved_fen, 8000000);
  assert.equal(
    db.prepare("SELECT settlement_basis FROM contracts WHERE id = 'contract-01'").get()
      .settlement_basis,
    'LOADED_WEIGHT',
  );
  assert.equal(readBootstrap(db, 'Bearer classroom-buyer').buyer.id, 'buyer-01');
  db.close();

  // 已明确的允差不被重启覆盖（WHERE IS NULL 守卫）。
  const writer = new DatabaseSync(path);
  writer.exec("UPDATE contracts SET tolerance_bp = 50 WHERE id = 'contract-01'");
  writer.close();
  const reopened = openClassroomDatabase(path);
  t.after(() => reopened.close());
  assert.equal(
    reopened.prepare("SELECT tolerance_bp FROM contracts WHERE id = 'contract-01'").get()
      .tolerance_bp,
    50,
  );
});

test('004 迁移失败时新表、回填与版本一起回滚', (t) => {
  const { db: old, path } = openV3();
  old.exec(
    "CREATE TRIGGER block_change BEFORE UPDATE ON contracts BEGIN SELECT RAISE(ABORT,'blocked'); END;",
  );
  old.close();
  assert.throws(() => openClassroomDatabase(path), /blocked/);
  const db = new DatabaseSync(path);
  t.after(() => db.close());
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 3);
  assert.ok(
    !db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'orders'").get(),
  );
  assert.ok(
    !db
      .prepare('PRAGMA table_info(contracts)')
      .all()
      .some(({ name }) => name === 'tolerance_bp'),
  );
});

test('部分唯一索引与 CHECK：每单一冻结一扣款一释放、一笔到账一冲正', (t) => {
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  seedOrder(db);
  seedOrder(db, { id: 'order-02', requestId: 'req-02' });

  insertLedger(db, { type: 'FREEZE' });
  assert.throws(() => insertLedger(db, { type: 'FREEZE' }), /UNIQUE constraint failed/);
  insertLedger(db, { type: 'DEDUCT' });
  assert.throws(() => insertLedger(db, { type: 'DEDUCT' }), /UNIQUE constraint failed/);
  insertLedger(db, { type: 'RELEASE', order_id: 'order-02' });
  assert.throws(
    () => insertLedger(db, { type: 'RELEASE', order_id: 'order-02' }),
    /UNIQUE constraint failed/,
  );

  const depositId = insertLedger(db, {
    type: 'DEPOSIT',
    payment_ref: 'PAY-001',
    order_id: null,
  });
  assert.throws(
    () => insertLedger(db, { type: 'DEPOSIT', payment_ref: 'PAY-001', order_id: null }),
    /UNIQUE constraint failed/,
  );
  db.prepare(
    `INSERT INTO deposits (id, payment_ref, buyer_id, account_id, amount_fen, operator_id, created_at)
     VALUES (?, 'PAY-001', 'buyer-01', 'account-01', 8000000, 'user-ops', '2026-12-26T08:00:00Z')`,
  ).run(depositId);
  insertLedger(db, {
    type: 'REVERSAL',
    payment_ref: 'PAY-001',
    order_id: null,
    reversal_of_id: depositId,
  });
  assert.throws(
    () =>
      insertLedger(db, {
        type: 'REVERSAL',
        payment_ref: 'PAY-001',
        order_id: null,
        reversal_of_id: depositId,
      }),
    /UNIQUE constraint failed/,
  );

  // CHECK：DEPOSIT 不得挂订单；FREEZE 必须挂订单；金额恒正。
  assert.throws(
    () => insertLedger(db, { type: 'DEPOSIT', payment_ref: 'PAY-002' }),
    /CHECK constraint failed/,
  );
  assert.throws(
    () => insertLedger(db, { type: 'FREEZE', order_id: null }),
    /CHECK constraint failed/,
  );
  assert.throws(
    () => insertLedger(db, { type: 'REVERSAL', order_id: null }),
    /CHECK constraint failed/,
  );
  assert.throws(
    () => insertLedger(db, { type: 'FREEZE', order_id: 'order-02', amount_fen: 0 }),
    /CHECK constraint failed/,
  );
});

test('表级 CHECK 与唯一约束：允差、可供量、幂等键、每单一次异议、履约版本', (t) => {
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  seedOrder(db);
  assert.throws(
    () => db.exec("UPDATE contracts SET tolerance_bp = -1 WHERE id = 'contract-01'"),
    /CHECK constraint failed/,
  );
  assert.throws(
    () => db.exec("UPDATE quotes SET remaining_kg = 40001 WHERE id = 'quote-01'"),
    /CHECK constraint failed/,
  );
  assert.throws(() => seedOrder(db, { id: 'order-09' }), /UNIQUE constraint failed/);
  // order_no 与 order-01 相同尾号 → UNIQUE 拒绝。
  assert.throws(
    () => seedOrder(db, { id: 'other-01', requestId: 'req-10' }),
    /UNIQUE constraint failed/,
  );
  db.prepare(
    `INSERT INTO disputes (id, order_id, raised_by, reason, status, created_at)
     VALUES ('dispute-01', 'order-01', 'user-buyer', '计量异议', 'OPEN', '2026-12-26T08:00:00Z')`,
  ).run();
  assert.throws(
    () =>
      db
        .prepare(
          `INSERT INTO disputes (id, order_id, raised_by, reason, status, created_at)
           VALUES ('dispute-02', 'order-01', 'user-buyer', '再次异议', 'OPEN', '2026-12-26T08:00:00Z')`,
        )
        .run(),
    /UNIQUE constraint failed/,
  );
  const insertFulfillment = db.prepare(
    "INSERT INTO fulfillments (order_id, version, created_at) VALUES ('order-01', 1, '2026-12-26T08:00:00Z')",
  );
  insertFulfillment.run();
  assert.throws(() => insertFulfillment.run(), /UNIQUE constraint failed/);
});

test('U3：下单与结算金额同式，非整吨无假性补差，四舍五入到分', () => {
  assert.equal(moneyFen(400000, 19950), 7980000);
  assert.equal(moneyFen(400000, 20000), 8000000);
  assert.equal(moneyFen(400000, 19900), 7960000);
  // 下单冻结与按装结算同式一致。
  assert.equal(moneyFen(400000, 19950), moneyFen(400000, 19950));
  assert.equal(moneyFen(1, 500), 1); // 恰好 0.5 分进位
  assert.equal(moneyFen(1, 499), 0);
  assert.equal(moneyFen(3, 1000), 3);
  assert.throws(() => moneyFen(400000.5, 20000), TradingError);
  assert.throws(() => moneyFen(400000, 19950.5), TradingError);
  assert.throws(() => moneyFen(-1, 20000), TradingError);
});

test('U4：整数交叉相乘，恰好等于阈值算偏差内、恰好等于上限放行', () => {
  // 装 20,000 / 收 19,900，按装基准 30bp：差 100kg > 60kg 超差。
  assert.equal(overTolerance(20000, 19900, 20000, 30), true);
  // 差恰好 60kg = 阈值，偏差内。
  assert.equal(overTolerance(20000, 19940, 20000, 30), false);
  assert.equal(overTolerance(20000, 19941, 20000, 30), false);
  assert.equal(overTolerance(20000, 19939, 20000, 30), true);
  // 按卸基准 19,900kg：阈值 59.7kg 非整数，59kg 内、60kg 超，无浮点分歧。
  assert.equal(overTolerance(20000, 19941, 19900, 30), false);
  assert.equal(overTolerance(20000, 19940, 19900, 30), true);
  // 装货上限 20,000 × 1.003 = 20,060kg：恰好放行，超 1kg 拒绝。
  assert.equal(withinLoadCap(20060, 20000, 30), true);
  assert.equal(withinLoadCap(20061, 20000, 30), false);
  assert.equal(withinLoadCap(20000, 20000, 30), true);
  assert.throws(() => withinLoadCap(20060.5, 20000, 30), TradingError);
});

// §6.3 动作 × 角色 × 状态 × 后置状态全表（配送模式）。
const transitionTable = [
  ['create', 'buyer', null, 'PENDING_ACCEPT'],
  ['accept', 'seller', 'PENDING_ACCEPT', 'ACCEPTED'],
  ['reject', 'seller', 'PENDING_ACCEPT', 'REJECTED'],
  ['cancel', 'buyer', 'PENDING_ACCEPT', 'CANCELLED'],
  ['register-vehicle', 'seller', 'ACCEPTED', 'ACCEPTED'],
  ['modify-vehicle', 'seller', 'ACCEPTED', 'ACCEPTED'],
  ['dispatch', 'seller', 'ACCEPTED', 'FULFILLING'],
  ['load', 'seller', 'FULFILLING', 'FULFILLING'],
  ['unload', 'buyer', 'FULFILLING', 'FULFILLING'],
  ['submit-fulfillment', 'seller', 'FULFILLING', 'PENDING_BUYER_CONFIRM'],
  ['resubmit', 'seller', 'PENDING_BUYER_CONFIRM', 'PENDING_BUYER_CONFIRM'],
  ['confirm-receipt', 'buyer', 'PENDING_BUYER_CONFIRM', 'PENDING_SELLER_CONFIRM'],
  ['proxy-confirm', 'ops', 'PENDING_BUYER_CONFIRM', 'PENDING_SELLER_CONFIRM'],
  ['dispute', 'buyer', 'PENDING_BUYER_CONFIRM', 'DISPUTED'],
  ['add-evidence', 'seller', 'DISPUTED', 'DISPUTED'],
  ['add-evidence', 'buyer', 'DISPUTED', 'DISPUTED'],
  ['resolve', 'ops', 'DISPUTED', 'PENDING_BUYER_CONFIRM'],
  ['confirm-settlement', 'seller', 'PENDING_SELLER_CONFIRM', 'COMPLETED'],
  ['force-settle', 'ops', 'PENDING_SELLER_CONFIRM', 'COMPLETED'],
];

test('状态机放行 §6.3 表内每条迁移，事件含前后状态与版本引用', (t) => {
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  const order = seedOrder(db);
  for (const [action, role, from, to] of transitionTable) {
    const current = from === null ? null : { ...order, status: from };
    const transition = assertTransition(current, action, role);
    assert.equal(transition.fromStatus, from, action);
    assert.equal(transition.toStatus, to, action);
    appendOrderEvent(db, {
      orderId: order.id,
      actorId: 'user-' + role,
      actorRole: role,
      action: transition.event,
      fromStatus: transition.fromStatus,
      toStatus: transition.toStatus,
      detail: { fulfillmentVersion: 2 },
    });
  }
  const events = db
    .prepare('SELECT * FROM order_events WHERE order_id = ? ORDER BY created_at, rowid')
    .all(order.id);
  assert.equal(events.length, transitionTable.length);
  assert.equal(events[0].action, 'CREATE');
  assert.equal(events[0].from_status, null);
  assert.equal(events[0].to_status, 'PENDING_ACCEPT');
  const last = events.at(-1);
  assert.equal(last.action, 'FORCE_SETTLE');
  assert.equal(last.from_status, 'PENDING_SELLER_CONFIRM');
  assert.equal(last.to_status, 'COMPLETED');
  assert.deepEqual(JSON.parse(last.detail_json), { fulfillmentVersion: 2 });
  assert.equal(last.actor_role, 'ops');
  // 自提：报备角色切换为买家。
  const selfPickup = { ...order, status: 'ACCEPTED', pickup_mode: 'SELF_PICKUP' };
  assert.equal(assertTransition(selfPickup, 'register-vehicle', 'buyer').toStatus, 'ACCEPTED');
  assert.throws(() => assertTransition(selfPickup, 'register-vehicle', 'seller'), TradingError);
});

test('表外动作、错误角色与终态一律 409 INVALID_STATE', (t) => {
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  const order = seedOrder(db);
  const cases = [
    [{ ...order, status: 'PENDING_ACCEPT' }, 'confirm-settlement', 'seller'],
    [{ ...order, status: 'ACCEPTED' }, 'cancel', 'buyer'],
    [{ ...order, status: 'PENDING_ACCEPT' }, 'accept', 'buyer'],
    [{ ...order, status: 'FULFILLING' }, 'unload', 'seller'],
    [{ ...order, status: 'DISPUTED' }, 'confirm-receipt', 'buyer'],
    [{ ...order, status: 'ACCEPTED' }, 'force-settle', 'ops'],
    [{ ...order, status: 'FULFILLING', pickup_mode: 'SELF_PICKUP' }, 'unload', 'buyer'],
    [order, 'teleport', 'ops'],
  ];
  for (const [current, action, role] of cases) {
    assert.throws(
      () => assertTransition(current, action, role),
      (error) =>
        error instanceof TradingError && error.status === 409 && error.code === 'INVALID_STATE',
      action + '/' + role + '/' + current.status,
    );
  }
  // 终态拒绝一切后续动作。
  const allActions = [...new Set(transitionTable.map(([action]) => action))];
  for (const status of ['COMPLETED', 'REJECTED', 'CANCELLED'])
    for (const action of allActions)
      for (const role of ['buyer', 'seller', 'ops'])
        assert.throws(
          () => assertTransition({ ...order, status }, action, role),
          TradingError,
          status + '/' + action + '/' + role,
        );
  // 事件表不因被拒动作增长。
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM order_events').get().n, 0);
});

test('幂等：归属 404 → 载荷 409 IDEMPOTENCY_CONFLICT → 一致 200 返回首次结果', () => {
  const first = { payload: { quantityKg: 20000, quoteId: 'quote-01' }, result: { id: 'order-01' } };
  assert.equal(idempotentReply(null, first.payload, true), null);
  assert.equal(idempotentReply(undefined, first.payload, true), null);
  assert.throws(
    () => idempotentReply(first, first.payload, false),
    (error) => error instanceof TradingError && error.status === 404 && error.code === 'NOT_FOUND',
  );
  assert.throws(
    () => idempotentReply(first, { quantityKg: 19950, quoteId: 'quote-01' }, true),
    (error) =>
      error instanceof TradingError &&
      error.status === 409 &&
      error.code === 'IDEMPOTENCY_CONFLICT',
  );
  // 键序不同视为同载荷。
  assert.deepEqual(idempotentReply(first, { quoteId: 'quote-01', quantityKg: 20000 }, true), {
    status: 200,
    body: { id: 'order-01' },
  });
});

test('并发重复提交只入账一次：事务 + 幂等回放 + 部分唯一索引兜底', async (t) => {
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  const payload = { paymentRef: 'PAY-001', buyerId: 'buyer-01', amountFen: 8000000 };
  function registerDeposit() {
    return writeTransaction(db, () => {
      const existing = db
        .prepare('SELECT * FROM deposits WHERE payment_ref = ?')
        .get(payload.paymentRef);
      const replay = idempotentReply(
        existing && {
          payload: {
            paymentRef: existing.payment_ref,
            buyerId: existing.buyer_id,
            amountFen: existing.amount_fen,
          },
          result: { id: existing.id, amountFen: existing.amount_fen },
        },
        payload,
        existing?.buyer_id === payload.buyerId,
      );
      if (replay) return replay;
      const id = 'deposit-01';
      db.prepare(
        `INSERT INTO deposits (id, payment_ref, buyer_id, account_id, amount_fen, operator_id, created_at)
         VALUES (?, ?, ?, 'account-01', ?, 'user-ops', '2026-12-26T08:00:00Z')`,
      ).run(id, payload.paymentRef, payload.buyerId, payload.amountFen);
      db.prepare("UPDATE accounts SET total_fen = total_fen + ? WHERE id = 'account-01'").run(
        payload.amountFen,
      );
      insertLedger(db, {
        type: 'DEPOSIT',
        payment_ref: payload.paymentRef,
        order_id: null,
        amount_fen: payload.amountFen,
        balance_after_fen: 8000000,
      });
      return { status: 201, body: { id, amountFen: payload.amountFen } };
    });
  }
  const results = await Promise.all([registerDeposit(), registerDeposit()]);
  assert.deepEqual(
    results.map(({ status }) => status),
    [201, 200],
  );
  assert.deepEqual(results[0].body, results[1].body);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM deposits').get().n, 1);
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM ledger_entries WHERE type = 'DEPOSIT'").get().n,
    1,
  );
  assert.equal(
    db.prepare("SELECT total_fen FROM accounts WHERE id = 'account-01'").get().total_fen,
    8000000,
  );
  // 同键改载荷 → 409。
  await assert.rejects(
    async () => {
      payload.amountFen = 7000000;
      registerDeposit();
    },
    (error) => error instanceof TradingError && error.code === 'IDEMPOTENCY_CONFLICT',
  );
  //  UNIQUE(buyer_id, request_id) 直接兜底并发下单。
  seedOrder(db);
  assert.throws(() => seedOrder(db, { id: 'order-05' }), /UNIQUE constraint failed/);
});

test('状态动作重放：目标状态 200 当前订单，其他状态 409，均不重复生效', (t) => {
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  const order = seedOrder(db);
  const accepted = { ...order, status: 'ACCEPTED' };
  assert.equal(transitionOrReplay(accepted, 'accept', 'seller').replay, true);
  assert.equal(transitionOrReplay(order, 'accept', 'seller').replay, false);
  assert.throws(
    () => transitionOrReplay({ ...order, status: 'COMPLETED' }, 'accept', 'seller'),
    (error) => error instanceof TradingError && error.code === 'INVALID_STATE',
  );
  assert.throws(() => transitionOrReplay(accepted, 'accept', 'buyer'), TradingError);
  // 不改状态的动作不适用重放，正常按表校验。
  const fulfilling = { ...order, status: 'FULFILLING' };
  assert.equal(transitionOrReplay(fulfilling, 'load', 'seller').replay, false);
});

// 路由器横切测试用探针模块：认领 /api/probe，回显身份。
function probeModule() {
  return [
    (path) => path === '/api/probe',
    (context) => {
      context.sendJson(201, { role: context.identity.role, subjectId: context.identity.subjectId });
      return true;
    },
  ];
}

function probeContext(db, { method = 'POST', token, readOnly = false, path = '/api/probe' } = {}) {
  const calls = [];
  return {
    calls,
    context: {
      db,
      request: { method, headers: token === undefined ? {} : { authorization: token } },
      response: {},
      path,
      query: new URLSearchParams(),
      settings: { readOnly },
      sendJson: (status, payload) => calls.push({ kind: 'json', status, payload }),
      sendError: (status, code, message, headers) =>
        calls.push({ kind: 'error', status, code, message, headers }),
    },
  };
}

test('分发器横切：写方法 READ_ONLY 403、无/坏 token 401、错误统一格式', async (t) => {
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  const dispatch = createTradingRouter([probeModule()]);

  // 只读实例：写方法先于鉴权被 403 拦截。
  const readOnly = probeContext(db, { readOnly: true });
  assert.equal(await dispatch(readOnly.context), true);
  assert.deepEqual(readOnly.calls[0], {
    kind: 'error',
    status: 403,
    code: 'READ_ONLY',
    message: '当前实例仅供查看。',
    headers: undefined,
  });

  // 只读实例的 GET 读接口不受影响。
  const readOnlyGet = probeContext(db, {
    method: 'GET',
    readOnly: true,
    token: 'Bearer classroom-buyer',
  });
  assert.equal(await dispatch(readOnlyGet.context), true);
  assert.equal(readOnlyGet.calls[0].status, 201);

  // 无 token / 坏 token → 401，带 WWW-Authenticate。
  for (const token of [undefined, 'Bearer wrong-token', 'Basic classroom-buyer']) {
    const attempt = probeContext(db, { token });
    assert.equal(await dispatch(attempt.context), true);
    assert.equal(attempt.calls[0].status, 401);
    assert.equal(attempt.calls[0].code, 'UNAUTHORIZED');
    assert.deepEqual(attempt.calls[0].headers, { 'WWW-Authenticate': 'Bearer' });
  }

  // 有效身份：模块拿到 identity 与完整上下文。
  const ok = probeContext(db, { token: 'Bearer classroom-seller' });
  assert.equal(await dispatch(ok.context), true);
  assert.deepEqual(ok.calls[0].payload, { role: 'seller', subjectId: 'seller-01' });

  // 未认领路径返回 null，落底座 404。
  const unclaimed = probeContext(db, { token: 'Bearer classroom-buyer', path: '/api/other' });
  assert.equal(await dispatch(unclaimed.context), null);
  assert.equal(unclaimed.calls.length, 0);

  // TradingError / CatalogError 由分发器统一转 { error: { code, message } }。
  const failing = createTradingRouter([
    [
      () => true,
      () => {
        throw new TradingError(409, 'INVALID_STATE', '当前状态不允许。');
      },
    ],
  ]);
  const boom = probeContext(db, { token: 'Bearer classroom-buyer' });
  assert.equal(await failing(boom.context), true);
  assert.equal(boom.calls[0].status, 409);
  assert.equal(boom.calls[0].code, 'INVALID_STATE');

  // 其他异常原样上抛，由底座 500 兜底。
  const crashing = createTradingRouter([
    [
      () => true,
      () => {
        throw new Error('意外');
      },
    ],
  ]);
  await assert.rejects(
    crashing(probeContext(db, { token: 'Bearer classroom-buyer' }).context),
    /意外/,
  );
});

test('桩阶段真实分发器不认领任何路径，底座既有语义保持', async (t) => {
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  for (const path of [
    '/api/orders',
    '/api/quotes',
    '/api/deposits',
    '/api/bootstrap',
    '/api/health',
  ])
    for (const method of ['GET', 'POST']) {
      const attempt = probeContext(db, { method, path });
      assert.equal(await dispatchTrading(attempt.context), null, method + ' ' + path);
      assert.equal(attempt.calls.length, 0);
    }
});

async function withServer(options, run) {
  const server = createClassroomServer(options);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    await run(origin);
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
}

test('HTTP：桩模块不新增端点，未知 API 仍 404，只读实例底座行为不变', async () => {
  await withServer({ dbPath: ':memory:' }, async (origin) => {
    const noToken = await fetch(origin + '/api/orders');
    assert.equal(noToken.status, 404);
    assert.equal((await noToken.json()).error.code, 'NOT_FOUND');
    const withToken = await fetch(origin + '/api/orders', {
      method: 'POST',
      headers: { Authorization: 'Bearer classroom-buyer', 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(withToken.status, 404);
    const bootstrap = await fetch(origin + '/api/bootstrap', {
      headers: { Authorization: 'Bearer classroom-buyer' },
    });
    assert.equal(bootstrap.status, 200);
    assert.equal((await bootstrap.json()).scenario.truckCapacityKg, 22000);
  });
  await withServer({ dbPath: ':memory:', readOnly: true }, async (origin) => {
    const health = await fetch(origin + '/api/health');
    assert.equal(health.status, 200);
    const unauthenticated = await fetch(origin + '/api/bootstrap');
    assert.equal(unauthenticated.status, 401);
  });
});

test('静态白名单：features/buyer 下任意 .js 可服务，缺文件 404，数据文件不可访问', async () => {
  const probeFile = new URL('../web/features/foundation-probe.js', import.meta.url);
  const buyerProbe = new URL('../web/buyer/foundation-probe.js', import.meta.url);
  writeFileSync(probeFile, 'export const probe = "features";\n');
  writeFileSync(buyerProbe, 'export const probe = "buyer";\n');
  try {
    await withServer({ dbPath: ':memory:' }, async (origin) => {
      const existing = await fetch(origin + '/features/sources.js');
      assert.equal(existing.status, 200);
      assert.match(existing.headers.get('content-type'), /text\/javascript/);
      const feature = await fetch(origin + '/features/foundation-probe.js');
      assert.equal(feature.status, 200);
      assert.equal(await feature.text(), 'export const probe = "features";\n');
      const buyer = await fetch(origin + '/buyer/foundation-probe.js');
      assert.equal(buyer.status, 200);
      assert.equal(await buyer.text(), 'export const probe = "buyer";\n');
      for (const path of [
        '/features/absent-module.js',
        '/buyer/absent-module.js',
        '/features/%2e%2e/server/seed.json',
        '/buyer/%2e%2e%2fserver%2fseed.json',
        '/features/..%2fseed.json',
        '/server/seed.json',
        '/data/classroom.sqlite',
        '/features/foundation-probe.json',
      ]) {
        const missing = await fetch(origin + path);
        assert.equal(missing.status, 404, path);
        assert.equal((await missing.json()).error.code, 'NOT_FOUND', path);
      }
      // 白名单只放行 GET。
      const write = await fetch(origin + '/features/foundation-probe.js', { method: 'POST' });
      assert.equal(write.status, 405);
    });
  } finally {
    unlinkSync(probeFile);
    unlinkSync(buyerProbe);
  }
});
