import assert from 'node:assert/strict';
import { account } from '../server/trade/funds.js';
import { interrupted, propose } from './fulfillment-helpers.js';

export function totals(f) {
  const { totalFen, reservedFen, availableFen } = account(f.db, 'buyer-01');
  return [totalFen, reservedFen, availableFen];
}

export async function read(f, role, path) {
  const { status, data } = await f.api(role, path);
  assert.equal(status, 200, path + ' ' + JSON.stringify(data));
  return data;
}

export function orderView(f, order, role = 'buyer') {
  return read(f, role, '/orders/' + order.id);
}

export function summary(f, order) {
  return read(f, 'ops', '/settlements/' + order.id + '/summary');
}

export function restrict(f, deposit) {
  return f.post('ops', '/fund-reviews', { depositId: deposit.id, reason: '核实原始银行回单' });
}

export function pathFor(review, action) {
  return '/fund-reviews/' + review.id + '/' + action;
}

export function processReview(f, review, action, body = {}) {
  return f.post('ops', pathFor(review, action), { expectedVersion: review.version, ...body });
}

export function verify(f, review, actualFen, order) {
  return processReview(f, review, 'verify', {
    actualFen,
    orderId: order?.id,
    reason: '付款单金额和收款回单不一致',
  });
}

export async function exampleE(f, otherKg = 0) {
  const deposit = await f.deposit(120000, 'PAY-DEMO-E');
  const other = otherKg ? await f.order(otherKg) : null;
  const order = await propose(f, await interrupted(f));
  const review = await verify(f, await restrict(f, deposit), 8000000, order);
  return { deposit, other, review, order: await orderView(f, order) };
}

export async function interrupt(t, f, after, submit) {
  const sql =
    after === 'FINAL'
      ? "AFTER UPDATE ON orders WHEN NEW.status IN ('TERMINATED','COMPLETED')"
      : "AFTER INSERT ON ledger_entries WHEN NEW.type = '" + after + "'";
  f.db.exec(
    'CREATE TEMP TRIGGER interrupt ' +
      sql +
      " BEGIN SELECT RAISE(ABORT,'simulated interruption'); END",
  );
  const log = t.mock.method(console, 'error', () => {});
  try {
    const response = await submit();
    assert.equal(response.status, 500);
    assert.match(log.mock.calls[0].arguments[0].message, /simulated interruption/);
  } finally {
    log.mock.restore();
    f.db.exec('DROP TRIGGER interrupt');
  }
}
