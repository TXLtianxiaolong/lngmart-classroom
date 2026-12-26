import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, shipping, stamp } from './trade-helper.js';
import { record } from '../server/ledger.js';
test('同单同类唯一，撤销不留流水', async (t) => {
  const { db, count } = await fixture(t);
  db.exec('BEGIN');
  const write = (type) => record(db, 'buyer-01', type, 'test', 1);
  write('FREEZE');
  write('DEBIT');
  assert.throws(() => write('DEBIT'), /UNIQUE/);
  assert.equal(count('ledger'), 2);
  db.exec('ROLLBACK');
  assert.equal(count('ledger'), 0);
});

test('三角色整单重启核账、独立差额与缺记录', async (t) => {
  const { api, order, submit, act, pay, start, stop, db, path } = await shipping(t);
  await pay();
  const buyer = await act('buyer', 'buyer-confirm', stamp(await submit()));
  const done = await act('seller', 'confirm', stamp(buyer));
  await act('seller', 'confirm', stamp(buyer), 409);
  assert.equal(done.status, 'COMPLETED');
  const query = 'ledger?orderNo=' + order.id;
  await api('seller', query, undefined, 403);
  await api('buyer', query, undefined, 403);
  await stop();
  const read = await start();
  const { accounts } = await read('ops', 'bootstrap');
  assert.deepEqual(accounts[0], (await read('buyer', 'bootstrap')).account);
  assert.equal(accounts[0].totalFen, 0);
  assert.equal(accounts[0].reservedFen, 0);
  const ledger = (filter) => read('ops', filter);
  const { entries, summary } = await ledger(query);
  assert.deepEqual(
    entries.map((e) => [e.type, e.amountFen]),
    [
      ['DEBIT', 8000000],
      ['FREEZE', 8000000],
    ],
  );
  assert.deepEqual(summary, {
    orderNo: order.id,
    payableFen: 8000000,
    debitedFen: 8000000,
    differenceFen: 0,
    reservedFen: 0,
  });
  assert.equal((await ledger('ledger?paymentNo=PAY001')).entries.length, 1);
  assert.equal((await ledger('ledger?buyerId=buyer-01')).entries.length, 3);
  for (const filter of [
    query + '&buyerId=no',
    'ledger?orderNo=missing',
    'ledger?paymentNo=missing',
  ])
    assert.deepEqual(await ledger(filter), { entries: [], summary: null });
  db.exec('UPDATE settlements SET payable_fen=7960000');
  assert.equal((await ledger(query)).summary.differenceFen, 40000);
  await read('ops', path, undefined, 403);
  await read('ops', path + '/evidence/loaded', undefined, 403);
  await read('ops', query, {}, 405);
  db.exec("DELETE FROM ledger WHERE type='DEBIT'");
  assert.equal((await ledger(query)).summary.debitedFen, null);
  assert.equal((await ledger(query)).summary.differenceFen, null);
  db.exec('DELETE FROM settlements');
  assert.equal((await ledger(query)).summary.payableFen, null);
});
