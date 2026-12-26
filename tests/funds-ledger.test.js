// 任务 02 资金模块测试：到账登记、幂等并发、疑似重复、红字冲正、三值一致，
// 以及供下游复用的 accountQuery / appendLedger 助手。
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

import { openClassroomDatabase } from '../server/database.js';
import { createClassroomServer } from '../server/index.js';
import { accountQuery, appendLedger, owns } from '../server/trading/funds.js';
import { TradingError, writeTransaction } from '../server/trading/helpers.js';

const tempDirectories = [];
// Windows 下 SQLite 文件关闭后才解锁，全部测试结束后再清理临时目录。
after(() => {
  for (const directory of tempDirectories)
    rmSync(directory, { force: true, recursive: true, maxRetries: 10, retryDelay: 100 });
});

function tempDbPath() {
  const directory = mkdtempSync(join(tmpdir(), 'lngmart-funds-'));
  tempDirectories.push(directory);
  return join(directory, 'classroom.sqlite');
}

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

async function api(origin, method, path, { token = 'classroom-ops', body } = {}) {
  const response = await fetch(origin + path, {
    method,
    headers: {
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

function depositBody(overrides = {}) {
  return { buyerId: 'buyer-01', paymentRef: 'PAY-001', amountFen: 8000000, ...overrides };
}

// 课堂订单夹具（与 trading-foundation 测试同构）：仅供 appendLedger 订单类流水使用。
function seedOrder(db, { id = 'order-01', requestId = 'req-01' } = {}) {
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
             380000, 20000, 400000, 22000, 8000000, 8000000, 'LOADED_WEIGHT', 30,
             'PENDING_ACCEPT', ?, ?)`,
  ).run(id, 'LNG-20261226-' + id.slice(-2), requestId, now, now);
}

test('owns：只认领本模块三个端点，不认领底座路径', () => {
  assert.equal(owns('/api/deposits', 'POST'), true);
  assert.equal(owns('/api/deposits', 'GET'), true);
  assert.equal(owns('/api/deposits', 'DELETE'), false);
  assert.equal(owns('/api/deposits/dep-01/reverse', 'POST'), true);
  assert.equal(owns('/api/deposits/dep-01/reverse', 'GET'), false);
  assert.equal(owns('/api/deposits/dep-01', 'GET'), false);
  assert.equal(owns('/api/bootstrap', 'GET'), false);
  assert.equal(owns('/api/orders', 'POST'), false);
});

test('登记到账：201 入账、流水快照、按单号查回、买家与运营三值一致', async () => {
  const path = tempDbPath();
  await withServer({ dbPath: path }, async (origin) => {
    const created = await api(origin, 'POST', '/api/deposits', {
      body: depositBody({ receiptRef: 'RCPT-001', note: '12 月货款' }),
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.deposit.paymentRef, 'PAY-001');
    assert.equal(created.body.deposit.amountFen, 8000000);
    assert.equal(created.body.deposit.receiptRef, 'RCPT-001');
    assert.equal(created.body.deposit.reversedById, null);
    assert.deepEqual(created.body.account, {
      totalFen: 8000000,
      reservedFen: 0,
      availableFen: 8000000,
    });
    assert.equal(created.body.reversal, null);

    // A3 按付款单号查回该笔到账。
    const found = await api(origin, 'GET', '/api/deposits?paymentRef=PAY-001');
    assert.equal(found.status, 200);
    assert.deepEqual(found.body.deposit, created.body.deposit);

    // R2.3 买家端与运营端三值一致（同一 accountQuery 口径）。
    const buyer = await api(origin, 'GET', '/api/bootstrap', { token: 'classroom-buyer' });
    const ops = await api(origin, 'GET', '/api/bootstrap');
    const buyerAccount = buyer.body.account;
    const opsAccount = ops.body.accounts.find((row) => row.id === 'account-01');
    for (const key of ['totalFen', 'reservedFen', 'availableFen']) {
      assert.equal(buyerAccount[key], 8000000 - (key === 'reservedFen' ? 8000000 : 0));
      assert.equal(opsAccount[key], buyerAccount[key]);
    }
  });
  const db = openClassroomDatabase(path);
  try {
    const ledger = db.prepare("SELECT * FROM ledger_entries WHERE type = 'DEPOSIT'").all();
    assert.equal(ledger.length, 1);
    assert.equal(ledger[0].amount_fen, 8000000);
    assert.equal(ledger[0].balance_after_fen, 8000000);
    assert.equal(ledger[0].payment_ref, 'PAY-001');
    assert.equal(ledger[0].operator_id, 'user-ops');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM deposits').get().n, 1);
  } finally {
    db.close();
  }
});

test('输入校验：金额 ≤ 0 / 非整数分 422，格式类 400，企业不存在 404，账户停用 409', async () => {
  const path = tempDbPath();
  await withServer({ dbPath: path }, async (origin) => {
    for (const amountFen of [0, -100, 1.5, '8000000', null]) {
      const bad = await api(origin, 'POST', '/api/deposits', { body: depositBody({ amountFen }) });
      assert.equal(bad.status, 422, String(amountFen));
      assert.equal(bad.body.error.code, 'VALIDATION_FAILED');
    }
    const noRef = await api(origin, 'POST', '/api/deposits', {
      body: { buyerId: 'buyer-01', amountFen: 8000000 },
    });
    assert.equal(noRef.status, 400);
    assert.equal(noRef.body.error.code, 'INVALID_INPUT');
    const extra = await api(origin, 'POST', '/api/deposits', {
      body: depositBody({ hack: true }),
    });
    assert.equal(extra.status, 400);
    const missingBuyer = await api(origin, 'POST', '/api/deposits', {
      body: depositBody({ buyerId: 'buyer-x' }),
    });
    assert.equal(missingBuyer.status, 404);
    assert.equal(missingBuyer.body.error.code, 'NOT_FOUND');

    // 账户停用后拒绝登记（R2.4）。
    const writer = openClassroomDatabase(path);
    writer.exec("UPDATE accounts SET status = 'DISABLED' WHERE id = 'account-01'");
    writer.close();
    const disabled = await api(origin, 'POST', '/api/deposits', { body: depositBody() });
    assert.equal(disabled.status, 409);
    assert.equal(disabled.body.error.code, 'ACCOUNT_DISABLED');
  });
  const db = openClassroomDatabase(path);
  try {
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM deposits').get().n, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ledger_entries').get().n, 0);
    assert.equal(
      db.prepare("SELECT total_fen FROM accounts WHERE id = 'account-01'").get().total_fen,
      0,
    );
  } finally {
    db.close();
  }
});

test('幂等与并发：同单号 Promise.all 只入账一次，改金额/改企业 409 并提示原金额', async () => {
  const path = tempDbPath();
  await withServer({ dbPath: path }, async (origin) => {
    const results = await Promise.all([
      api(origin, 'POST', '/api/deposits', { body: depositBody() }),
      api(origin, 'POST', '/api/deposits', { body: depositBody() }),
    ]);
    assert.deepEqual(results.map(({ status }) => status).sort(), [200, 201]);
    assert.equal(results[0].body.deposit.id, results[1].body.deposit.id);

    // 同键同载荷重放 → 200 原结果。
    const replay = await api(origin, 'POST', '/api/deposits', { body: depositBody() });
    assert.equal(replay.status, 200);
    assert.equal(replay.body.deposit.id, results[0].body.deposit.id);

    // 同键改金额 → 409 并提示原金额 80000 元。
    const changed = await api(origin, 'POST', '/api/deposits', {
      body: depositBody({ amountFen: 7000000 }),
    });
    assert.equal(changed.status, 409);
    assert.equal(changed.body.error.code, 'IDEMPOTENCY_CONFLICT');
    assert.match(changed.body.error.message, /80000/);
    // 同键改企业 → 同样按载荷冲突 409（幂等比对先于企业存在性校验）。
    const otherBuyer = await api(origin, 'POST', '/api/deposits', {
      body: depositBody({ buyerId: 'buyer-x' }),
    });
    assert.equal(otherBuyer.status, 409);
    assert.equal(otherBuyer.body.error.code, 'IDEMPOTENCY_CONFLICT');
  });
  const db = openClassroomDatabase(path);
  try {
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM deposits').get().n, 1);
    assert.equal(
      db.prepare("SELECT COUNT(*) AS n FROM ledger_entries WHERE type = 'DEPOSIT'").get().n,
      1,
    );
    assert.equal(
      db.prepare("SELECT total_fen FROM accounts WHERE id = 'account-01'").get().total_fen,
      8000000,
    );
  } finally {
    db.close();
  }
});

test('疑似重复：同企业同金额 10 分钟内警示确认，确认后放行，不同金额不警示', async () => {
  await withServer({ dbPath: ':memory:' }, async (origin) => {
    const first = await api(origin, 'POST', '/api/deposits', {
      body: depositBody({ paymentRef: 'PAY-A' }),
    });
    assert.equal(first.status, 201);
    const suspect = await api(origin, 'POST', '/api/deposits', {
      body: depositBody({ paymentRef: 'PAY-B' }),
    });
    assert.equal(suspect.status, 200);
    assert.equal(suspect.body.requiresConfirmation, true);
    assert.equal(suspect.body.suspectedDuplicate.paymentRef, 'PAY-A');
    // 警示阶段不入账。
    assert.equal((await api(origin, 'GET', '/api/deposits?paymentRef=PAY-B')).status, 404);
    // 运营确认后放行（不同单号是不同笔）。
    const confirmed = await api(origin, 'POST', '/api/deposits', {
      body: depositBody({ paymentRef: 'PAY-B', confirmDuplicate: true }),
    });
    assert.equal(confirmed.status, 201);
    assert.equal(confirmed.body.account.totalFen, 16000000);
    // 不同金额不触发警示。
    const other = await api(origin, 'POST', '/api/deposits', {
      body: depositBody({ paymentRef: 'PAY-C', amountFen: 7000000 }),
    });
    assert.equal(other.status, 201);
  });
});

test('疑似重复窗口：超过 10 分钟的旧登记不再触发警示', async () => {
  const path = tempDbPath();
  await withServer({ dbPath: path }, async (origin) => {
    assert.equal(
      (await api(origin, 'POST', '/api/deposits', { body: depositBody({ paymentRef: 'PAY-A' }) }))
        .status,
      201,
    );
    const writer = openClassroomDatabase(path);
    writer
      .prepare('UPDATE deposits SET created_at = ? WHERE payment_ref = ?')
      .run(new Date(Date.now() - 11 * 60 * 1000).toISOString(), 'PAY-A');
    writer.close();
    const later = await api(origin, 'POST', '/api/deposits', {
      body: depositBody({ paymentRef: 'PAY-B' }),
    });
    assert.equal(later.status, 201);
  });
});

test('冲正：等额反向、理由留痕、原流水保留、可重新登记、重复冲正 409', async () => {
  const path = tempDbPath();
  let depositId;
  await withServer({ dbPath: path }, async (origin) => {
    const created = await api(origin, 'POST', '/api/deposits', { body: depositBody() });
    assert.equal(created.status, 201);
    depositId = created.body.deposit.id;

    // 理由必填。
    const noReason = await api(origin, 'POST', `/api/deposits/${depositId}/reverse`, { body: {} });
    assert.equal(noReason.status, 400);
    assert.equal(noReason.body.error.code, 'INVALID_INPUT');

    const reversed = await api(origin, 'POST', `/api/deposits/${depositId}/reverse`, {
      body: { reason: '金额录入错误' },
    });
    assert.equal(reversed.status, 200);
    assert.deepEqual(reversed.body.account, { totalFen: 0, reservedFen: 0, availableFen: 0 });
    assert.equal(reversed.body.reversal.amountFen, 8000000);
    assert.equal(reversed.body.reversal.reason, '金额录入错误');
    assert.equal(reversed.body.deposit.reversedById, reversed.body.reversal.id);

    // A4 按单号查回：原到账与冲正关联均可查。
    const found = await api(origin, 'GET', '/api/deposits?paymentRef=PAY-001');
    assert.equal(found.status, 200);
    assert.equal(found.body.deposit.amountFen, 8000000);
    assert.equal(found.body.reversal.id, reversed.body.reversal.id);

    // 重复冲正 → 409，账户与流水不变。
    const again = await api(origin, 'POST', `/api/deposits/${depositId}/reverse`, {
      body: { reason: '再次冲正' },
    });
    assert.equal(again.status, 409);
    assert.equal(again.body.error.code, 'ALREADY_REVERSED');

    // 冲正后可用新单号重新登记（同金额需确认疑似重复）。
    const redo = await api(origin, 'POST', '/api/deposits', {
      body: depositBody({ paymentRef: 'PAY-002', confirmDuplicate: true }),
    });
    assert.equal(redo.status, 201);
    assert.equal(redo.body.account.totalFen, 8000000);

    // 不存在的到账 → 404。
    assert.equal(
      (await api(origin, 'POST', '/api/deposits/absent/reverse', { body: { reason: '无' } }))
        .status,
      404,
    );
  });
  const db = openClassroomDatabase(path);
  try {
    const rows = db
      .prepare('SELECT type, amount_fen, balance_after_fen FROM ledger_entries ORDER BY created_at')
      .all();
    // 原 DEPOSIT 流水保留不动，REVERSAL 追加，重新登记再追加一条 DEPOSIT。
    assert.deepEqual(
      rows.map(({ type }) => type),
      ['DEPOSIT', 'REVERSAL', 'DEPOSIT'],
    );
    assert.equal(rows[0].balance_after_fen, 8000000);
    assert.equal(rows[1].balance_after_fen, 0);
    assert.equal(rows[2].balance_after_fen, 8000000);
    const reversal = db.prepare("SELECT * FROM ledger_entries WHERE type = 'REVERSAL'").get();
    assert.equal(reversal.reversal_of_id, depositId);
    assert.equal(reversal.note, '金额录入错误');
    const event = db.prepare("SELECT * FROM account_events WHERE action = 'REVERSAL'").get();
    assert.equal(event.reason, '金额录入错误');
    assert.equal(event.operator_id, 'user-ops');
  } finally {
    db.close();
  }
});

test('冲正被拒与豁免：可用不足 409，停用账户仍可冲正', async () => {
  const path = tempDbPath();
  await withServer({ dbPath: path }, async (origin) => {
    const created = await api(origin, 'POST', '/api/deposits', { body: depositBody() });
    const depositId = created.body.deposit.id;
    // 模拟订单模块冻结 5,000,000 分 → 可用 3,000,000 < 冲正额。
    const writer = openClassroomDatabase(path);
    writer.exec("UPDATE accounts SET reserved_fen = 5000000 WHERE id = 'account-01'");
    writer.close();
    const blocked = await api(origin, 'POST', `/api/deposits/${depositId}/reverse`, {
      body: { reason: '误登冲正' },
    });
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.error.code, 'REVERSAL_INSUFFICIENT');
    const unchanged = await api(origin, 'GET', '/api/deposits?paymentRef=PAY-001');
    assert.equal(unchanged.body.deposit.reversedById, null);
    assert.equal(unchanged.body.reversal, null);
    assert.equal(unchanged.body.account.totalFen, 8000000);

    // 释放冻结并停用账户：冲正不受停用限制（纠错优先）。
    const writer2 = openClassroomDatabase(path);
    writer2.exec(
      "UPDATE accounts SET reserved_fen = 0, status = 'DISABLED' WHERE id = 'account-01'",
    );
    writer2.close();
    const reversed = await api(origin, 'POST', `/api/deposits/${depositId}/reverse`, {
      body: { reason: '误登冲正' },
    });
    assert.equal(reversed.status, 200);
    assert.equal(reversed.body.account.totalFen, 0);
  });
});

test('权限与横切：非运营 403、无 token 401、只读 403、路径细节不匹配落 404', async () => {
  await withServer({ dbPath: ':memory:' }, async (origin) => {
    for (const token of ['classroom-buyer', 'classroom-seller']) {
      const denied = await api(origin, 'POST', '/api/deposits', { token, body: depositBody() });
      assert.equal(denied.status, 403);
      assert.equal(denied.body.error.code, 'FORBIDDEN');
      assert.equal((await api(origin, 'GET', '/api/deposits?paymentRef=X', { token })).status, 403);
    }
    assert.equal(
      (await api(origin, 'POST', '/api/deposits', { token: null, body: depositBody() })).status,
      401,
    );
    // 缺少 paymentRef / 未知子路径 → 400 / 404。
    assert.equal((await api(origin, 'GET', '/api/deposits')).status, 400);
    assert.equal((await api(origin, 'GET', '/api/deposits/dep-01')).status, 404);
    // 非 JSON 正文 → 415（复用底座 readBody）。
    const notJson = await fetch(origin + '/api/deposits', {
      method: 'POST',
      headers: { Authorization: 'Bearer classroom-ops' },
      body: 'x',
    });
    assert.equal(notJson.status, 415);
  });
  await withServer({ dbPath: ':memory:', readOnly: true }, async (origin) => {
    const denied = await api(origin, 'POST', '/api/deposits', { body: depositBody() });
    assert.equal(denied.status, 403);
    assert.equal(denied.body.error.code, 'READ_ONLY');
  });
});

test('accountQuery：三值同源、可用为派生值，账户不存在返回 null', (t) => {
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  assert.deepEqual(accountQuery(db, 'account-01'), {
    totalFen: 0,
    reservedFen: 0,
    availableFen: 0,
  });
  db.exec(
    "UPDATE accounts SET total_fen = 8000000, reserved_fen = 5000000 WHERE id = 'account-01'",
  );
  assert.deepEqual(accountQuery(db, 'account-01'), {
    totalFen: 8000000,
    reservedFen: 5000000,
    availableFen: 3000000,
  });
  assert.equal(accountQuery(db, 'absent'), null);
});

test('appendLedger：冻结/扣款/释放复用同一助手，快照与账户效果正确', (t) => {
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  seedOrder(db);
  seedOrder(db, { id: 'order-02', requestId: 'req-02' });
  const base = { accountId: 'account-01', operatorId: 'user-ops' };

  const deposit = writeTransaction(db, () =>
    appendLedger(db, { ...base, type: 'DEPOSIT', amountFen: 8500000, paymentRef: 'PAY-001' }),
  );
  assert.equal(deposit.balanceAfterFen, 8500000);

  // FREEZE：冻结 += 金额，总不变（下单冻结口径）。
  const freeze = writeTransaction(db, () =>
    appendLedger(db, { ...base, type: 'FREEZE', amountFen: 8000000, orderId: 'order-01' }),
  );
  assert.equal(freeze.balanceAfterFen, 8500000);
  assert.deepEqual(accountQuery(db, 'account-01'), {
    totalFen: 8500000,
    reservedFen: 8000000,
    availableFen: 500000,
  });
  // 每单恰一冻结由部分唯一索引兜底。
  assert.throws(
    () =>
      writeTransaction(db, () =>
        appendLedger(db, { ...base, type: 'FREEZE', amountFen: 100, orderId: 'order-01' }),
      ),
    /UNIQUE constraint failed/,
  );

  // DEDUCT：总 −= 结算额，冻结 −= releasedFen（结算额与冻结额可不同）。
  const deduct = writeTransaction(db, () =>
    appendLedger(db, {
      ...base,
      type: 'DEDUCT',
      amountFen: 7960000,
      releasedFen: 8000000,
      orderId: 'order-01',
      settlementKg: 19900,
      unitPriceFenPerTon: 400000,
    }),
  );
  assert.equal(deduct.balanceAfterFen, 540000);
  assert.deepEqual(accountQuery(db, 'account-01'), {
    totalFen: 540000,
    reservedFen: 0,
    availableFen: 540000,
  });
  const deductRow = db.prepare("SELECT * FROM ledger_entries WHERE type = 'DEDUCT'").get();
  assert.equal(deductRow.released_fen, 8000000);
  assert.equal(deductRow.settlement_kg, 19900);
  assert.equal(deductRow.balance_after_fen, 540000);

  // RELEASE：冻结 −= 金额，总不变（撤单释放口径）。
  writeTransaction(db, () =>
    appendLedger(db, { ...base, type: 'FREEZE', amountFen: 500000, orderId: 'order-02' }),
  );
  const release = writeTransaction(db, () =>
    appendLedger(db, { ...base, type: 'RELEASE', amountFen: 500000, orderId: 'order-02' }),
  );
  assert.equal(release.balanceAfterFen, 540000);
  assert.deepEqual(accountQuery(db, 'account-01'), {
    totalFen: 540000,
    reservedFen: 0,
    availableFen: 540000,
  });

  // 守卫：可用不足冻结 / 总余额不足扣款 → 409，事务回滚后账户不变。
  assert.throws(
    () =>
      writeTransaction(db, () =>
        appendLedger(db, { ...base, type: 'FREEZE', amountFen: 600000, orderId: 'order-02' }),
      ),
    (error) => error instanceof TradingError && error.code === 'INSUFFICIENT_BALANCE',
  );
  assert.deepEqual(accountQuery(db, 'account-01'), {
    totalFen: 540000,
    reservedFen: 0,
    availableFen: 540000,
  });

  // 组合校验：DEPOSIT 必须带单号、订单类必须挂订单、金额恒正。
  for (const bad of [
    { type: 'DEPOSIT', amountFen: 100 },
    { type: 'FREEZE', amountFen: 100 },
    { type: 'REVERSAL', amountFen: 100 },
    { type: 'DEPOSIT', amountFen: 0, paymentRef: 'PAY-X' },
    { type: 'OTHER', amountFen: 100 },
  ])
    assert.throws(
      () => appendLedger(db, { ...base, ...bad }),
      (error) => error instanceof TradingError && error.status === 422,
      JSON.stringify(bad),
    );
});

test('联测 2.2：下单冻结后买家 bootstrap 读回在途冻结明细，拒单/撤单后相应减少', async () => {
  await withServer({ dbPath: ':memory:' }, async (origin) => {
    // 运营登记 120,000 元到账。
    const deposit = await api(origin, 'POST', '/api/deposits', {
      body: depositBody({ amountFen: 12000000 }),
    });
    assert.equal(deposit.status, 201);
    // 卖家发布报价：3,800 元/吨出厂、40 吨、双提货（到站价含运费 200 元/吨）。
    const quote = await api(origin, 'POST', '/api/quotes', {
      token: 'classroom-seller',
      body: {
        requestId: 'rq-01',
        sourceSiteId: 'source-01',
        exWorksFenPerTon: 380000,
        supplyKg: 40000,
        pickupModes: 'BOTH',
        expiresAt: '2099-12-31T00:00:00Z',
      },
    });
    assert.equal(quote.status, 201);
    const requiredArrivalAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const orderBody = (requestId, quantityKg) => ({
      requestId,
      quoteId: quote.body.id,
      deliveryAddressId: 'address-01',
      quantityKg,
      requiredArrivalAt,
      pickupMode: 'DELIVERY',
    });
    // 买家下两单：20 吨冻结 8,000,000 分 + 10 吨冻结 4,000,000 分。
    const first = await api(origin, 'POST', '/api/orders', {
      token: 'classroom-buyer',
      body: orderBody('ro-01', 20000),
    });
    assert.equal(first.status, 201);
    assert.equal(first.body.order.frozenFen, 8000000);
    const second = await api(origin, 'POST', '/api/orders', {
      token: 'classroom-buyer',
      body: orderBody('ro-02', 10000),
    });
    assert.equal(second.status, 201);
    assert.equal(second.body.order.frozenFen, 4000000);

    const readBuyer = async () =>
      (await api(origin, 'GET', '/api/bootstrap', { token: 'classroom-buyer' })).body;
    let buyer = await readBuyer();
    assert.equal(buyer.account.totalFen, 12000000);
    assert.equal(buyer.account.reservedFen, 12000000);
    assert.equal(buyer.account.availableFen, 0);
    assert.deepEqual(
      buyer.frozenOrders.map((row) => [row.orderNo, row.status, row.frozenFen]),
      [
        [first.body.order.orderNo, 'PENDING_ACCEPT', 8000000],
        [second.body.order.orderNo, 'PENDING_ACCEPT', 4000000],
      ],
    );
    // 冻结合计 = reservedFen；刷新后读回一致；运营端三值同源。
    const sum = (rows) => rows.reduce((total, row) => total + row.frozenFen, 0);
    assert.equal(sum(buyer.frozenOrders), buyer.account.reservedFen);
    assert.deepEqual((await readBuyer()).frozenOrders, buyer.frozenOrders);
    const ops = (await api(origin, 'GET', '/api/bootstrap')).body;
    const opsAccount = ops.accounts.find((row) => row.id === 'account-01');
    for (const key of ['totalFen', 'reservedFen', 'availableFen'])
      assert.equal(opsAccount[key], buyer.account[key]);

    // 卖家拒单第一单 → 明细只剩第二单，冻结相应减少。
    const rejected = await api(origin, 'POST', `/api/orders/${first.body.order.id}/reject`, {
      token: 'classroom-seller',
    });
    assert.equal(rejected.status, 200);
    buyer = await readBuyer();
    assert.deepEqual(
      buyer.frozenOrders.map((row) => row.orderNo),
      [second.body.order.orderNo],
    );
    assert.equal(buyer.account.reservedFen, 4000000);
    assert.equal(buyer.account.availableFen, 8000000);
    assert.equal(sum(buyer.frozenOrders), buyer.account.reservedFen);

    // 买家撤单第二单 → 明细清空、冻结归零、可用复原。
    const cancelled = await api(origin, 'POST', `/api/orders/${second.body.order.id}/cancel`, {
      token: 'classroom-buyer',
    });
    assert.equal(cancelled.status, 200);
    buyer = await readBuyer();
    assert.deepEqual(buyer.frozenOrders, []);
    assert.equal(buyer.account.reservedFen, 0);
    assert.equal(buyer.account.availableFen, 12000000);
    assert.equal(buyer.account.totalFen, 12000000);
  });
});
