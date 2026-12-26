import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { readBootstrap } from '../server/bootstrap.js';
import { classroomSchemaVersion, openClassroomDatabase } from '../server/database.js';
import { amount } from '../server/trade/common.js';
import { transaction, tradeRoute } from '../server/trade/router.js';

const future = () => new Date(Date.now() + 86400000).toISOString();
const quote = () => ({ sourceSiteId: 'source-01', factoryFenPerTon: 380000, expiresAt: future() });
const prices = '/quotes?deliveryAddressId=address-01';
const receipt = (paymentNo = 'P001', amountFen = 8000000, orderNo) => ({
  paymentNo,
  amountFen,
  orderNo,
  buyerId: 'buyer-01',
});
const slip = (weightKg) => ({
  weightKg,
  fileData:
    'data:application/pdf;base64,' +
    Buffer.from('%PDF-1.4\n' + weightKg + '\n%%EOF').toString('base64'),
});

function fixture(t, disk = false) {
  const dir = disk ? mkdtempSync(join(tmpdir(), 'lng-trade-')) : null;
  const file = disk ? join(dir, 'test.sqlite') : ':memory:';
  let db = openClassroomDatabase(file);
  t.after(() => {
    db.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });
  function restart() {
    db.close();
    db = openClassroomDatabase(file);
  }
  function call(role, path, body, readOnly = false) {
    const req = Readable.from(
      body ? [Buffer.from(JSON.stringify({ requestId: randomUUID(), ...body }))] : [],
    );
    req.headers = role ? { authorization: 'Bearer classroom-' + role } : {};
    req.method = body ? 'POST' : 'GET';
    req.url = '/api' + path;
    const route = tradeRoute.exec(req.url.split('?')[0]);
    assert.ok(route, path);
    return transaction(db, req, route, readOnly);
  }
  function raw(role, path, text) {
    const req = Readable.from([Buffer.from(text)]);
    req.headers = { authorization: 'Bearer classroom-' + role };
    req.method = 'POST';
    req.url = '/api' + path;
    return transaction(db, req, tradeRoute.exec(req.url), false);
  }
  function balances(total, held) {
    const buyer = readBootstrap(db, 'Bearer classroom-buyer').account;
    const ops = readBootstrap(db, 'Bearer classroom-ops').accounts.find(
      (a) => a.buyerId === 'buyer-01',
    );
    for (const a of [buyer, ops])
      assert.deepEqual([a.totalFen, a.reservedFen, a.availableFen], [total, held, total - held]);
  }
  async function purchase(total = 8000000, price = 380000) {
    const { quoteId } = await call('seller', '/quotes', { ...quote(), factoryFenPerTon: price });
    if (total) await call('ops', '/deposits', receipt('P001', total));
    return {
      quoteId,
      deliveryAddressId: 'address-01',
      deliveredFenPerTon: price + 20000,
      plannedKg: 20000,
      requiredArrivalAt: future(),
    };
  }
  const act = (
    o,
    verb,
    body = {},
    role = ['unloading', 'return', 'confirm-receipt'].includes(verb) ? 'buyer' : 'seller',
  ) =>
    call(role, '/orders/' + o.orderNo + '/' + verb, {
      version: o.version,
      revision: o.revision,
      ...body,
    });
  const order = (o, role = 'seller') => call(role, '/orders/' + o.orderNo);
  const ledger = (o) => call('ops', '/ledger?orderNo=' + o.orderNo);
  async function transit(input) {
    const pending = await call('buyer', '/orders', input);
    return act(await act(pending, 'accept'), 'dispatch');
  }
  async function submitted(input, kg) {
    let o = await transit(input);
    o = await act(o, 'loading', slip(kg));
    o = await act(o, 'unloading', slip(19900));
    return act(o, 'submit');
  }
  async function failLedger(kind, operation) {
    db.exec(
      "CREATE TEMP TRIGGER fault AFTER INSERT ON trade_ledger WHEN NEW.kind='" +
        kind +
        "' BEGIN SELECT RAISE(ABORT,'ledger fault'); END",
    );
    try {
      await assert.rejects(operation(), /ledger fault/);
    } finally {
      db.exec('DROP TRIGGER fault');
    }
  }
  return {
    call,
    raw,
    act,
    balances,
    purchase,
    order,
    ledger,
    transit,
    submitted,
    failLedger,
    restart,
    sql: (s) => db.exec(s),
  };
}

test('01 报价依站点和启用线路匹配，旧页失效不能下单', async (t) => {
  const { call, sql, purchase, balances } = fixture(t);
  const input = await purchase();
  const [p] = await call('buyer', prices);
  assert.deepEqual(
    [p.factoryFenPerTon, p.freightFenPerTon, p.deliveredFenPerTon],
    [380000, 20000, 400000],
  );
  assert.deepEqual(await call('buyer', '/quotes?deliveryAddressId=address-02'), []);
  assert.equal('address' in (await call('seller', '/quotes'))[0], false);
  await assert.rejects(call('buyer', '/orders', { ...input, deliveredFenPerTon: 399999 }), {
    status: 409,
  });
  for (const table of ['routes', 'source_sites']) {
    sql('UPDATE ' + table + " SET status='DISABLED'");
    assert.deepEqual(await call('buyer', prices), []);
    await assert.rejects(call('buyer', '/orders', input), { status: 409 });
    if (table === 'source_sites')
      await assert.rejects(call('seller', '/quotes', quote()), { status: 422 });
    sql('UPDATE ' + table + " SET status='ENABLED'");
  }
  sql("UPDATE trade_quotes SET expires='2001-01-01T00:00:00.000Z'");
  assert.deepEqual(await call('buyer', prices), []);
  await assert.rejects(call('buyer', '/orders', input), { status: 409 });
  assert.deepEqual(await call('buyer', '/orders'), []);
  balances(8000000, 0);
});

test('02 到账出错整体撤销，付款单和重放键分别去重', async (t) => {
  const { call, failLedger, balances } = fixture(t);
  const deposit = { ...receipt(), requestId: 'deposit-1' };
  const post = () => call('ops', '/deposits', deposit);
  await assert.rejects(call('buyer', '/deposits', deposit), { status: 403 });
  await assert.rejects(call('ops', '/deposits', deposit, true), { status: 403 });
  for (const n of [0, -1, 0.1, Number.MAX_SAFE_INTEGER + 1])
    await assert.rejects(call('ops', '/deposits', receipt('P001', n)), { status: 422 });
  await failLedger('DEPOSIT', post);
  balances(0, 0);
  assert.deepEqual(await call('ops', '/ledger'), []);
  const first = await post();
  assert.equal(first.duplicate, false);
  assert.deepEqual([first.totalFen, first.reservedFen, first.availableFen], [8000000, 0, 8000000]);
  assert.deepEqual(
    first.entries.map((entry) => [entry.type, entry.amountFen, entry.paymentNo]),
    [['DEPOSIT', 8000000, 'P001']],
  );
  assert.deepEqual(await post(), first);
  const duplicate = await call('ops', '/deposits', receipt());
  assert.equal(duplicate.duplicate, true);
  assert.deepEqual(duplicate.entries, first.entries);
  assert.deepEqual(
    [duplicate.totalFen, duplicate.reservedFen, duplicate.availableFen],
    [8000000, 0, 8000000],
  );
  for (const other of [
    { ...deposit, paymentNo: 'P002' },
    receipt('P001', 1),
    { ...receipt(), buyerId: 'other' },
  ])
    await assert.rejects(call('ops', '/deposits', other), { status: 409 });
  balances(8000000, 0);
  assert.deepEqual(
    (await call('ops', '/ledger?paymentNo=P001')).map((e) => [e.type, e.amountFen]),
    [['DEPOSIT', 8000000]],
  );
});

test('03 旧库升级保留余额，下单成功后断线重启按原键恢复', async (t) => {
  const { call, restart, sql, purchase, balances, ledger } = fixture(t, true);
  sql(
    'DROP TABLE trade_requests; DROP TABLE trade_files; DROP TABLE trade_ledger; DROP TABLE trade_orders; DROP TABLE trade_quotes; UPDATE accounts SET total_fen=16000000; PRAGMA user_version=3;',
  );
  restart();
  balances(16000000, 0);
  const input = { ...(await purchase(0)), requestId: 'lost' };
  const created = await call('buyer', '/orders', input);
  restart();
  assert.equal((await call('buyer', prices))[0].quoteId, input.quoteId);
  assert.deepEqual(await call('buyer', '/orders', input), created);
  assert.equal((await call('seller', '/orders')).length, 1);
  assert.equal((await ledger(created)).length, 1);
  assert.equal(created.status, 'PENDING_ACCEPTANCE');
  balances(16000000, 8000000);
});

test('03 不足和冻结失败均不留订单，最小重量及半分进位', async (t) => {
  const { call, purchase, balances, failLedger } = fixture(t);
  const input = { ...(await purchase(0, 380500)), plannedKg: 1 };
  const post = () => call('buyer', '/orders', input);
  await assert.rejects(post(), { status: 422 });
  balances(0, 0);
  await call('ops', '/deposits', receipt());
  await assert.rejects(call('buyer', '/orders', { ...input, plannedKg: 0.5 }), { status: 422 });
  await failLedger('RESERVE', post);
  assert.deepEqual(await call('seller', '/orders'), []);
  assert.equal((await call('ops', '/ledger')).length, 1);
  balances(8000000, 0);
  assert.equal((await post()).estimatedFen, 401);
  balances(8000000, 401);
});

test('04 拒单原因、释放回滚、重试和接拒竞争', async (t) => {
  const { call, purchase, act, balances, order, ledger, failLedger } = fixture(t);
  const input = await purchase(16000000);
  const a = await call('buyer', '/orders', input);
  const b = await call('buyer', '/orders', input);
  await assert.rejects(act(a, 'reject', { reason: ' ' }), { status: 422 });
  const reject = () => act(a, 'reject', { reason: '运力不足', requestId: 'reject-a' });
  await failLedger('RELEASE', reject);
  balances(16000000, 16000000);
  assert.equal((await order(a)).status, 'PENDING_ACCEPTANCE');
  assert.equal((await reject()).status, 'CLOSED');
  assert.equal((await reject()).reason, '运力不足');
  assert.equal((await order(a, 'buyer')).reason, '运力不足');
  assert.deepEqual((await ledger(a)).map((e) => e.type).sort(), ['RELEASE', 'RESERVE']);
  balances(16000000, 8000000);
  const outcomes = await Promise.allSettled([
    act(b, 'accept'),
    act(b, 'reject', { reason: '运力不足' }),
  ]);
  assert.equal(outcomes.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(outcomes.find((r) => r.status === 'rejected').reason.status, 409);
  const state = (await order(b)).status;
  assert.ok(['CLOSED', 'ACCEPTED'].includes(state));
  balances(16000000, state === 'CLOSED' ? 0 : 8000000);
});

test('05 凭证按角色、企业和订单隔离，校验原件大小及失败恢复', async (t) => {
  const { call, act, sql, transit, purchase, order } = fixture(t);
  const input = await purchase(16000000);
  const a = await transit(input);
  const b = await transit(input);
  sql(
    "INSERT INTO buyers VALUES('buyer-02','另一企业','APPROVED'); INSERT INTO identities VALUES('other','buyer','buyer-02','采购乙','classroom-other')",
  );
  await assert.rejects(call(null, '/orders'), { status: 401 });
  assert.deepEqual(await call('other', '/orders?buyerId=buyer-01'), []);
  await assert.rejects(order(a, 'other'), { status: 404 });
  await assert.rejects(call('seller', '/ledger'), { status: 403 });
  await assert.rejects(call('buyer', '/settlements/' + a.orderNo), { status: 403 });
  await assert.rejects(act(a, 'unloading', slip(19900), 'seller'), { status: 403 });
  await assert.rejects(act(a, 'loading', slip(20000), 'buyer'), { status: 403 });
  const unloaded = await act(a, 'unloading', slip(19900));
  await assert.rejects(act(unloaded, 'submit'), { status: 422 });
  const filePath = '/evidence/' + unloaded.evidence[0].evidenceId;
  for (const role of ['buyer', 'seller', 'ops']) {
    assert.equal(
      (await call(role, '/orders/' + a.orderNo + filePath)).fileData,
      slip(19900).fileData,
    );
  }
  await assert.rejects(call('other', '/orders/' + a.orderNo + filePath), { status: 404 });
  await assert.rejects(call('buyer', '/orders/' + b.orderNo + filePath), { status: 404 });
  const bytes = Buffer.alloc(3 * 1024 * 1024 + 1);
  bytes.write('%PDF-1.4');
  for (const fileData of [
    'data:image/png;base64,YWJj',
    'data:text/plain;base64,YWJj',
    'data:application/pdf;base64,' + bytes.toString('base64'),
  ]) {
    await assert.rejects(act(unloaded, 'loading', { weightKg: 20000, fileData }), { status: 422 });
  }
  assert.deepEqual((await order(a)).evidence, unloaded.evidence);
  sql(
    "CREATE TEMP TRIGGER file_fault BEFORE INSERT ON trade_files BEGIN SELECT RAISE(ABORT,'file fault'); END;",
  );
  await assert.rejects(
    act(unloaded, 'loading', {
      weightKg: 20000,
      fileData: 'data:application/pdf;base64,' + bytes.subarray(0, -1).toString('base64'),
      requestId: 'file-write-fault',
    }),
    /file fault/,
  );
  sql('DROP TRIGGER file_fault');
  const afterFault = await order(a);
  assert.deepEqual(afterFault.evidence, unloaded.evidence);
  assert.equal(afterFault.loadedKg, null);
  assert.equal(afterFault.version, unloaded.version);
  const loaded = await act(unloaded, 'loading', {
    weightKg: 20000,
    fileData: 'data:application/pdf;base64,' + bytes.subarray(0, -1).toString('base64'),
  });
  assert.equal((await act(loaded, 'submit')).status, 'PENDING_BUYER');
});

test('06/08 退回后旧版失效，运营只读复核历次原件与生效版本，少装扣款', async (t) => {
  const { call, act, purchase, submitted, balances, ledger, order } = fixture(t);
  const first = await submitted(await purchase(), 20000);
  await assert.rejects(act(first, 'return', { reason: ' ' }), { status: 422 });
  let o = await act(first, 'return', { reason: '装卸净重有误' });
  assert.equal(o.status, 'CORRECTION_REQUIRED');
  assert.deepEqual(
    [o.loadedKg, o.unloadedKg, o.settlementKg, o.settlementFen],
    [20000, 19900, null, null],
  );
  assert.equal(o.history[0].settlementFen, 8000000);
  assert.ok(Date.parse(o.history[0].returnedAt));
  balances(8000000, 8000000);
  assert.equal((await ledger(o)).length, 1);
  await assert.rejects(act(o, 'settle'), { status: 403 });
  await assert.rejects(act(o, 'submit'), { status: 422, message: /补正至少一份凭证/ });
  assert.equal((await order(o)).status, 'CORRECTION_REQUIRED');
  o = await act(o, 'loading', slip(19800));
  assert.deepEqual([o.loadedKg, o.settlementKg, o.settlementFen], [19800, null, null]);
  o = await act(o, 'unloading', slip(19700));
  o = await act(o, 'submit');
  assert.equal(o.revision, 2);
  await assert.rejects(act(first, 'confirm-receipt'), { status: 409 });
  await assert.rejects(act(o, 'confirm-receipt', { revision: 1 }), { status: 409 });
  o = await act(o, 'confirm-receipt');
  o = await act(o, 'settle');
  balances(80000, 0);
  const view = await call('ops', '/settlements/' + o.orderNo);
  assert.deepEqual(view.allowedActions, []);
  assert.equal(view.history[0].reason, '装卸净重有误');
  assert.ok(!view.history[0].confirmedAt && Date.parse(view.history[1].confirmedAt));
  assert.deepEqual(
    view.history.map((h) => h.loadedKg),
    [20000, 19800],
  );
  assert.deepEqual(
    view.history.map((h) => h.settlementFen),
    [8000000, 7920000],
  );
  assert.deepEqual(
    view.history.flatMap((h) => h.evidenceIds),
    view.evidence.map((e) => e.evidenceId),
  );
  assert.equal(view.evidence.length, 4);
  for (const item of view.evidence) {
    assert.ok(item.submittedBy && Date.parse(item.createdAt));
    const file = await call('ops', '/orders/' + view.orderNo + '/evidence/' + item.evidenceId);
    assert.equal(file.fileData, slip(item.weightKg).fileData);
  }
  assert.equal(view.settlementBasis, 'LOADED_WEIGHT');
  assert.equal(view.settlementKg, 19800);
  assert.equal(view.deliveredFenPerTon, 400000);
  assert.equal(view.settlementFen, 7920000);
  const entries = await ledger(o);
  assert.ok(entries.every((e) => Date.parse(e.createdAt)));
  assert.deepEqual(entries.map((e) => [e.type, e.amountFen]).sort(), [
    ['DEBIT', 7920000],
    ['RELEASE', 8000000],
    ['RESERVE', 8000000],
  ]);
});

test('07 双方禁止跳步及代办，结算回滚后重试仅扣一笔，价格和合同沿用快照', async (t) => {
  const { call, sql, act, submitted, purchase, balances, failLedger, order, ledger } = fixture(t);
  const o = await submitted(await purchase(), 20000);
  assert.deepEqual([o.loadedKg, o.unloadedKg, o.settlementKg], [20000, 19900, 20000]);
  await call('seller', '/quotes', { ...quote(), factoryFenPerTon: 385000 });
  sql(
    "UPDATE routes SET freight_fen_per_ton=30000; UPDATE contracts SET settlement_basis='UNLOADED_WEIGHT'",
  );
  await assert.rejects(act(o, 'settle'), { status: 403 });
  for (const role of ['seller', 'ops'])
    await assert.rejects(act(o, 'confirm-receipt', {}, role), { status: 403 });
  const pending = await act(o, 'confirm-receipt');
  assert.equal(pending.status, 'PENDING_SELLER');
  for (const role of ['buyer', 'ops'])
    await assert.rejects(act(pending, 'settle', {}, role), { status: 403 });
  balances(8000000, 8000000);
  const settle = () => act(pending, 'settle', { requestId: 'settlement' });
  await failLedger('DEBIT', settle);
  assert.equal((await order(pending)).version, pending.version);
  assert.equal((await order(pending)).status, 'PENDING_SELLER');
  assert.equal((await ledger(o)).length, 1);
  balances(8000000, 8000000);
  const done = await settle();
  assert.equal(done.status, 'COMPLETED');
  assert.equal(done.settlementFen, 8000000);
  assert.equal(done.deliveredFenPerTon, 400000);
  assert.equal(done.settlementBasis, 'LOADED_WEIGHT');
  assert.deepEqual(await settle(), done);
  await assert.rejects(act(pending, 'settle'), { status: 409 });
  assert.deepEqual(
    (await ledger(o)).filter((e) => e.type === 'DEBIT').map((e) => e.amountFen),
    [8000000],
  );
  balances(0, 0);
});

test('07 超装分次补款，专款不能另用，补款回滚及足额续结不影响他单', async (t) => {
  const { call, act, submitted, purchase, balances, order, ledger, failLedger } = fixture(t);
  const input = await purchase(16000000);
  const other = await call('buyer', '/orders', input);
  let o = await submitted(input, 20500);
  o = await act(o, 'confirm-receipt');
  o = await act(o, 'settle');
  assert.equal(o.status, 'AWAITING_FUNDS');
  assert.equal(o.shortfallFen, 200000);
  assert.equal((await order(o, 'buyer')).shortfallFen, 200000);
  balances(16000000, 16000000);
  const topUp = (no, value = 100000) => call('ops', '/deposits', receipt(no, value, o.orderNo));
  await assert.rejects(topUp('P002', 200001), { status: 409 });
  await failLedger('SUPPLEMENT', () => topUp('P002'));
  balances(16000000, 16000000);
  assert.deepEqual(await call('ops', '/ledger?paymentNo=P002'), []);
  assert.equal((await order(o)).version, o.version);
  const topped = await topUp('P002');
  assert.deepEqual(
    topped.entries.map((entry) => [entry.type, entry.amountFen]),
    [
      ['DEPOSIT', 100000],
      ['SUPPLEMENT', 100000],
    ],
  );
  assert.deepEqual(
    [topped.totalFen, topped.reservedFen, topped.availableFen],
    [16100000, 16100000, 0],
  );
  assert.equal((await topUp('P002')).duplicate, true);
  balances(16100000, 16100000);
  await assert.rejects(call('buyer', '/orders', { ...input, plannedKg: 250 }), { status: 422 });
  o = await act(await order(o), 'settle');
  assert.equal(o.shortfallFen, 100000);
  await topUp('P003');
  balances(16200000, 16200000);
  o = await order(o);
  assert.equal(o.status, 'AWAITING_FUNDS');
  assert.equal(o.shortfallFen, 0);
  assert.equal(o.reservedFen, 8200000);
  assert.ok(!(await ledger(o)).some((e) => e.type === 'DEBIT'));
  const settle = () => act(o, 'settle', { requestId: 'resume' });
  assert.equal((await settle()).status, 'COMPLETED');
  assert.equal((await settle()).reservedFen, 0);
  const rows = await ledger(o);
  assert.deepEqual(
    rows.filter((e) => e.type === 'SUPPLEMENT').map((e) => e.amountFen),
    [100000, 100000],
  );
  for (const kind of ['DEBIT', 'RELEASE'])
    assert.deepEqual(
      rows.filter((e) => e.type === kind).map((e) => e.amountFen),
      [8200000],
    );
  assert.equal((await order(other)).reservedFen, 8000000);
  balances(8000000, 8000000);
});

test('06 同一版同时确认和退回仅接受第一项，另一项提示刷新', async (t) => {
  const { act, submitted, purchase, balances, order } = fixture(t);
  const first = await submitted(await purchase(), 20000);
  const results = await Promise.allSettled([
    act(first, 'confirm-receipt'),
    act(first, 'return', { reason: '需补正' }),
  ]);
  const succeeded = results.filter((r) => r.status === 'fulfilled');
  assert.equal(succeeded.length, 1);
  assert.equal(results.find((r) => r.status === 'rejected').reason.status, 409);
  const current = await order(first);
  assert.equal(current.status, succeeded[0].value.status);
  assert.equal(current.version, first.version + 1);
  assert.ok(['PENDING_SELLER', 'CORRECTION_REQUIRED'].includes(current.status));
  balances(8000000, 8000000);
});

test('D3 仅买家补正卸货凭证后卖方可重提，装货原件和冻结保持不变', async (t) => {
  const { act, submitted, purchase, balances, order } = fixture(t);
  const first = await submitted(await purchase(), 20000);
  let current = await act(first, 'return', { reason: '卸货重量抄录有误' });
  current = await act(current, 'unloading', slip(19800));
  assert.deepEqual(
    [current.status, current.loadedKg, current.unloadedKg, current.evidence.length],
    ['CORRECTION_REQUIRED', 20000, 19800, 3],
  );
  current = await act(current, 'submit');
  assert.equal(current.status, 'PENDING_BUYER');
  assert.equal(current.revision, 2);
  assert.equal(current.history[1].evidenceIds[0], current.history[0].evidenceIds[0]);
  assert.notEqual(current.history[1].evidenceIds[1], current.history[0].evidenceIds[1]);
  assert.equal(current.settlementKg, 20000);
  assert.equal(current.settlementFen, 8000000);
  balances(8000000, 8000000);
  await assert.rejects(act(first, 'confirm-receipt'), { status: 409 });
  current = await act(current, 'confirm-receipt');
  assert.equal(current.status, 'PENDING_SELLER');
  assert.equal((await order(current)).unloadedKg, 19800);
  balances(8000000, 8000000);
});

test('07 结算按整数千克计费，0.499 分舍去，0.500 分进位', async (t) => {
  const { act, purchase, transit, balances, call } = fixture(t);
  const first = await purchase(1000, 380499);
  for (const [price, expected] of [
    [380499, 400],
    [380500, 401],
  ]) {
    const input =
      price === 380499
        ? first
        : {
            ...first,
            ...(await call('seller', '/quotes', { ...quote(), factoryFenPerTon: price })),
            deliveredFenPerTon: price + 20000,
          };
    let current = await transit({ ...input, plannedKg: 1 });
    current = await act(current, 'loading', slip(1));
    current = await act(current, 'unloading', slip(1));
    current = await act(current, 'submit');
    current = await act(current, 'confirm-receipt');
    const done = await act(current, 'settle');
    assert.equal(done.settlementFen, expected);
    assert.equal(done.status, 'COMPLETED');
  }
  balances(199, 0);
});

test('幂等指纹忽略对象属性顺序，但同键异值或异路径仍冲突', async (t) => {
  const { raw, call } = fixture(t);
  const first = await raw(
    'seller',
    '/quotes',
    JSON.stringify({
      requestId: 'quote-replay',
      sourceSiteId: 'source-01',
      factoryFenPerTon: 380000,
      expiresAt: '2099-01-01T00:00:00.000Z',
    }),
  );
  const reordered = await raw(
    'seller',
    '/quotes',
    JSON.stringify({
      expiresAt: '2099-01-01T00:00:00.000Z',
      factoryFenPerTon: 380000,
      sourceSiteId: 'source-01',
      requestId: 'quote-replay',
    }),
  );
  assert.deepEqual(reordered, first);
  assert.equal((await call('seller', '/quotes')).length, 1);
  await assert.rejects(
    raw(
      'seller',
      '/quotes',
      JSON.stringify({
        requestId: 'quote-replay',
        sourceSiteId: 'source-01',
        factoryFenPerTon: 380001,
        expiresAt: '2099-01-01T00:00:00.000Z',
      }),
    ),
    { status: 409 },
  );
  await assert.rejects(
    call('seller', '/orders', {
      requestId: 'quote-replay',
    }),
    { status: 409 },
  );
  assert.equal((await call('seller', '/quotes')).length, 1);
  assert.deepEqual(await call('ops', '/ledger'), []);
});

test('时间输入限定为真实存在的带时区 ISO 8601 时间', async (t) => {
  const { call, purchase } = fixture(t);
  for (const expiresAt of [
    '2099-01-01',
    '2099-01-01T00:00:00',
    '2099-01-01 00:00:00Z',
    'Jan 1 2099',
    '2099-02-30T00:00:00Z',
    '2099-01-01T24:00:00Z',
    '2099-01-01T00:00:00+25:00',
    '2020-01-01T00:00:00Z',
  ])
    await assert.rejects(call('seller', '/quotes', { ...quote(), expiresAt }), { status: 422 });
  const { quoteId } = await call('seller', '/quotes', {
    ...quote(),
    expiresAt: '2099-01-01T08:00:00+08:00',
  });
  const [published] = await call('seller', '/quotes');
  assert.equal(published.quoteId, quoteId);
  assert.equal(published.expiresAt, '2099-01-01T00:00:00.000Z');
  const input = await purchase(0);
  await assert.rejects(
    call('buyer', '/orders', { ...input, requiredArrivalAt: '2099-01-01T00:00:00' }),
    { status: 422 },
  );
  await assert.rejects(
    call('buyer', '/orders', { ...input, requiredArrivalAt: '2099-02-30T00:00:00Z' }),
    { status: 422 },
  );
});

test('重量在提交凭证时即校验可结算金额，极小金额明确提示', async (t) => {
  const { act, transit, purchase, order } = fixture(t);
  const o = await transit(await purchase(16000000));
  const before = o.evidence;
  await assert.rejects(act(o, 'loading', slip(Number.MAX_SAFE_INTEGER)), {
    status: 422,
    message: /金额超出可用范围/,
  });
  assert.deepEqual((await order(o)).evidence, before);
  assert.throws(() => amount(1, 1), { status: 422, message: /不足一分/ });
  assert.throws(() => amount(499, 1), { status: 422, message: /不足一分/ });
  assert.equal(amount(500, 1), 1);
});

test('v3 升级创建交易表失败时整体回滚，排除冲突后可安全重试', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lng-trade-migration-'));
  const file = join(dir, 'test.sqlite');
  try {
    let db = openClassroomDatabase(file);
    db.exec(`
      DROP TABLE trade_requests;
      DROP TABLE trade_files;
      DROP TABLE trade_ledger;
      DROP TABLE trade_orders;
      DROP TABLE trade_quotes;
      UPDATE accounts SET total_fen=12345, reserved_fen=2345 WHERE buyer_id='buyer-01';
      PRAGMA user_version=3;
      CREATE TABLE trade_ledger (conflict TEXT);
    `);
    db.close();
    assert.throws(() => openClassroomDatabase(file), /trade_ledger/);
    db = new DatabaseSync(file);
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 3);
    assert.deepEqual(
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'trade_%' ORDER BY name",
        )
        .all()
        .map((row) => row.name),
      ['trade_ledger'],
    );
    assert.deepEqual(
      {
        ...db
          .prepare(
            "SELECT total_fen total,reserved_fen held FROM accounts WHERE buyer_id='buyer-01'",
          )
          .get(),
      },
      { total: 12345, held: 2345 },
    );
    db.exec('DROP TABLE trade_ledger');
    db.close();
    const upgraded = openClassroomDatabase(file);
    assert.equal(
      upgraded.prepare('PRAGMA user_version').get().user_version,
      classroomSchemaVersion,
    );
    assert.deepEqual(
      upgraded
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'trade_%' ORDER BY name",
        )
        .all()
        .map((row) => row.name),
      ['trade_files', 'trade_ledger', 'trade_orders', 'trade_quotes', 'trade_requests'],
    );
    assert.deepEqual(
      {
        ...upgraded
          .prepare(
            "SELECT total_fen total,reserved_fen held FROM accounts WHERE buyer_id='buyer-01'",
          )
          .get(),
      },
      { total: 12345, held: 2345 },
    );
    upgraded.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
