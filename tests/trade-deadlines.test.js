import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { fixture } from './trade-helpers.js';
import { exampleE, orderView } from './finance-helpers.js';
import {
  balance,
  begin,
  deliver,
  evidence,
  fulfill,
  interrupted,
  load,
  movement,
  propose,
  refused,
} from './fulfillment-helpers.js';

const minute = 60000;

function advance(f, ms) {
  f.advance(ms);
  f.server.scanDeadlines();
}

function counts(f, o) {
  return f.db
    .prepare('SELECT kind FROM notices WHERE order_id=? ORDER BY rowid')
    .all(o.id)
    .map((r) => r.kind);
}

for (const [arrival, expected] of [
  [180, 30],
  [5, 5],
]) {
  test('03-F 第 ' + expected + ' 分钟起即使定时扫描延迟也不接单，只解冻一次', async (t) => {
    const f = await fixture(t);
    await f.deposit();
    const pending = await f.order(20000, {
      arrivalDueAt: new Date(f.now() + arrival * minute).toISOString(),
    });
    assert.equal(Date.parse(pending.acceptDueAt), f.now() + expected * minute);
    advance(f, expected * minute - 1);
    assert.equal((await orderView(f, pending)).status, 'PENDING');
    f.advance(1);
    await refused(f, 'seller', pending, 'accept');
    f.server.scanDeadlines();
    f.server.scanDeadlines();
    const expired = await orderView(f, pending, 'seller');
    assert.equal(expired.status, 'EXPIRED');
    assert.equal(expired.contactPhone, undefined);
    assert.equal(expired.heldFen, 0);
    assert.equal(movement(f, pending, 'RELEASE').length, 1);
    assert.equal(movement(f, pending, 'DEBIT').length, 0);
    assert.equal((await balance(f)).availableFen, 12000000);
  });
}

test('03-F 截止前一毫秒接单，延后扫描不误关，定时任务自动处理另一笔', async (t) => {
  const f = await fixture(t, { scanInterval: 10, acceptMinutes: 2 });
  await f.deposit();
  const first = await f.order();
  const second = await f.order(2000);
  f.advance(2 * minute - 1);
  await f.act('seller', first, 'accept');
  f.advance(1);
  const state = f.db.prepare('SELECT status FROM orders WHERE id=?');
  const until = Date.now() + 2500;
  while (state.get(second.id).status === 'PENDING' && Date.now() < until) await delay(15);
  assert.equal(state.get(second.id).status, 'EXPIRED');
  assert.equal(state.get(first.id).status, 'ACCEPTED');
  assert.equal((await balance(f)).reservedFen, 10000000);
  assert.equal(movement(f, first, 'RELEASE').length, 0);
});

test('03-F、共用-B 到期解冻中断，关闭、账务与解冻记录一起回滚，重试唯一', async (t) => {
  const f = await fixture(t);
  await f.deposit();
  const o = await f.order();
  f.db.exec(
    "CREATE TEMP TRIGGER interrupt_expiry AFTER INSERT ON ledger_entries WHEN NEW.type='RELEASE' BEGIN SELECT RAISE(ABORT,'expiry interrupted'); END",
  );
  f.advance(30 * minute);
  assert.throws(() => f.server.scanDeadlines(), /expiry interrupted/);
  assert.equal((await orderView(f, o)).status, 'PENDING');
  assert.equal((await balance(f)).reservedFen, 10000000);
  assert.equal(movement(f, o, 'RELEASE').length, 0);
  f.db.exec('DROP TRIGGER interrupt_expiry');
  advance(f, 1);
  advance(f, 1);
  assert.equal((await orderView(f, o)).status, 'EXPIRED');
  assert.equal(movement(f, o, 'RELEASE').length, 1);
});

test('03-F 同库重启只读实例不处置逾期单，可写启动补扫一次', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'lng-expiry-'));
  const dbPath = join(folder, 'expiry.sqlite');
  const clock = Date.now();
  let order;
  try {
    await t.test('创建待接单', async (t) => {
      const f = await fixture(t, { dbPath, now: () => clock });
      await f.deposit();
      order = await f.order();
    });
    for (const readOnly of [true, false, false]) {
      await t.test(readOnly ? '只读启动' : '可写启动', async (t) => {
        const f = await fixture(t, { dbPath, readOnly, now: () => clock + 31 * minute });
        const saved = f.db.prepare('SELECT status FROM orders WHERE id=?').get(order.id);
        assert.equal(saved.status, readOnly ? 'PENDING' : 'EXPIRED');
        f.server.scanDeadlines();
        assert.equal(movement(f, order, 'RELEASE').length, readOnly ? 0 : 1);
        const account = f.db
          .prepare("SELECT reserved_fen FROM accounts WHERE buyer_id='buyer-01'")
          .get();
        assert.equal(account.reserved_fen, readOnly ? 10000000 : 0);
        if (readOnly) assert.deepEqual((await orderView(f, order)).actions, []);
      });
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

async function waitCycle(f, o) {
  const before = counts(f, o);
  const account = await balance(f);
  const due = (await orderView(f, o)).waitDueAt;
  assert.equal(Date.parse(due), f.now() + 30 * minute);
  advance(f, 30 * minute - 1);
  assert.deepEqual(counts(f, o), before);
  assert.equal((await orderView(f, o)).waitDueAt, due);
  advance(f, 1);
  advance(f, 0);
  assert.deepEqual(counts(f, o), [...before, 'remind']);
  advance(f, 30 * minute);
  advance(f, 0);
  assert.deepEqual(counts(f, o), [...before, 'remind', 'escalate']);
  const after = await orderView(f, o);
  assert.equal(after.status, o.status);
  assert.equal(after.version, o.version);
  assert.equal(after.heldFen, o.heldFen);
  assert.deepEqual(await balance(f), account);
  const ops = (await f.api('ops', '/coordination')).data.items;
  assert.ok(ops.some((task) => task.id === o.id));
}

test('04-J、04-N 双向取消等待分轮提醒，超时不自动同意', async (t) => {
  const f = await fixture(t);
  await f.deposit();
  let accepted = await f.act('seller', await f.order(), 'accept');
  for (const role of ['buyer', 'seller']) {
    const waiting = await f.act(role, accepted, 'request-cancellation', { reason: '需协调' });
    await waitCycle(f, waiting);
    accepted = await f.act(waiting.nextRole, waiting, 'answer-cancellation', {
      cancellationId: waiting.cancellation.id,
      agree: false,
    });
    assert.equal(accepted.status, 'ACCEPTED');
  }
  assert.equal(movement(f, accepted, 'RELEASE').length, 0);
});

test('04-J、04-K 等待多装时同时检查到站时限，协调与刷新不重置等待时钟', async (t) => {
  const f = await fixture(t, { remindMinutes: 3, escalateMinutes: 6 });
  await f.deposit();
  const o = await f.order(20000, { arrivalDueAt: new Date(f.now() + 2 * minute).toISOString() });
  const waiting = await load(f, await begin(f, o), 21000);
  advance(f, 2 * minute);
  assert.deepEqual(counts(f, o), ['late']);
  const help = await f.act('seller', waiting, 'request-help', { reason: '正在核对收货条件' });
  assert.equal(help.waitDueAt, waiting.waitDueAt);
  advance(f, minute);
  advance(f, 3 * minute);
  assert.deepEqual(counts(f, o), ['late', 'remind', 'escalate']);
  const current = await orderView(f, o);
  assert.equal(current.progress, 'EXTRA');
  assert.equal(current.heldFen, 10000000);
  await refused(f, 'seller', current, 'dispatch');
});

test('04-J、05-K 退回更正和双方交割超时，等待方不变，分轮提醒', async (t) => {
  const f = await fixture(t);
  await f.deposit();
  const first = await deliver(f, await f.order());
  await waitCycle(f, first);
  const correction = await f.act('buyer', first, 'return-delivery', { reason: '卸货资料不清晰' });
  await waitCycle(f, correction);
  const next = await fulfill(f, correction);
  await waitCycle(f, next);
  const approved = await f.act('buyer', next, 'buyer-confirm');
  await waitCycle(f, approved);
  assert.equal(movement(f, first, 'DEBIT').length, 0);
});

test('05-K 等待异常协商、买家补差、卖家结清及调整确认时只提醒升级', async (t) => {
  const f = await fixture(t);
  await f.deposit(103000);
  const issue = await interrupted(f);
  await waitCycle(f, issue);
  const plan = await propose(f, issue, { billedKg: 20000, buyerFeeFen: 500000 });
  await refused(f, 'buyer', plan, 'approve-termination');
  await waitCycle(f, plan);
  await f.deposit(3000);
  const approved = await f.act('buyer', plan, 'approve-termination');
  await waitCycle(f, approved);
  const done = await f.act('seller', approved, 'confirm-termination');
  const adjustment = await f.act('buyer', done, 'adjustments', {
    reason: '修订费用',
    correctFen: 10400000,
    evidenceId: await evidence(f, done, 'adjustment', 'buyer'),
  });
  await waitCycle(f, adjustment);
  const one = await f.act('buyer', adjustment, 'approve-adjustment', {
    adjustmentId: adjustment.adjustments[0].id,
  });
  await waitCycle(f, one);
  assert.equal(movement(f, done, 'REFUND').length, 0);
});

test('05-K 运营核实后双方迟延确认也不自动纠错或结清', async (t) => {
  const f = await fixture(t);
  const { order } = await exampleE(f);
  await waitCycle(f, order);
  const signed = await f.act('buyer', order, 'approve-reviewed-amount');
  await waitCycle(f, signed);
  assert.equal(movement(f, order, 'REVERSE').length, 0);
  assert.equal(movement(f, order, 'DEBIT').length, 0);
  assert.equal((await balance(f)).reservedFen, 10000000);
});
