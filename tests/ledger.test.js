import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { createClassroomServer } from '../server/index.js';
import { toBuyerView } from '../web/buyer/profile.js';

async function withServer(dbPath, run, readOnly = false) {
  const server = createClassroomServer({ dbPath, readOnly });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  async function request(role, path, body, status = 200) {
    const response = await fetch(origin + '/api/' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: 'Bearer classroom-' + role, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await response.json();
    assert.equal(response.status, status, path + ' ' + JSON.stringify(data.error));
    return data;
  }
  try {
    await run(request);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function balances(request, expected) {
  const buyer = await request('buyer', 'bootstrap');
  const ops = await request('ops', 'bootstrap');
  const account = ops.accounts.find((row) => row.buyerId === buyer.buyer.id);
  assert.deepEqual(buyer.account, account);
  assert.equal(account.availableFen, account.totalFen - account.reservedFen);
  const { total, reserved, available } = toBuyerView(buyer).account;
  assert.deepEqual([total, reserved, available], expected);
}

test('运营按单号核账，重复到账和重复确认只入账一次，重启后与买家资料一致', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'lng-ledger-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'ledger.sqlite');
  let history;
  await withServer(dbPath, async (request) => {
    const ledger = async (filters) =>
      (await request('ops', 'ledger?' + new URLSearchParams(filters))).entries;
    assert.deepEqual(await ledger(), []);
    const payment = { buyerId: 'buyer-01', paymentNo: 'PAY+06/01', amountFen: 12_000_000 };
    const { deposit } = await request('ops', 'deposits', payment, 201);
    assert.equal((await request('ops', 'deposits', payment)).duplicate, true);
    const deposits = await ledger({ referenceNo: ' ' + payment.paymentNo + ' ' });
    assert.equal(deposits.length, 1);
    assert.equal(deposits[0].referenceId, deposit.id);
    assert.equal(deposits[0].amountFen, deposit.amountFen);
    assert.equal(deposits[0].entryType, 'DEPOSIT');
    const quote = await request(
      'seller',
      'quotes',
      {
        sourceSiteId: 'source-01',
        exFactoryFenPerTon: 480_000,
        validUntil: new Date(Date.now() + 86400000).toISOString(),
      },
      201,
    );
    const place = async (plannedTons) =>
      (
        await request(
          'buyer',
          'orders',
          {
            quoteId: quote.id,
            deliveryAddressId: 'address-01',
            plannedTons,
            requiredArrivalAt: new Date(Date.now() + 172800000).toISOString(),
          },
          201,
        )
      ).order;
    const order = await place(20);
    const path = 'orders/' + order.id + '/';
    await request('seller', path + 'accept', {});
    await request('seller', path + 'start', {});
    await request('seller', path + 'fulfill', {
      loadedTons: 19.9,
      unloadedTons: 19.8,
      loadingVoucherNo: 'LD-06',
      unloadingVoucherNo: 'UL-06',
    });
    await request('buyer', path + 'buyer-confirm', {});
    const filter = { referenceNo: order.orderNo };
    const pending = await ledger(filter);
    assert.equal(pending.length, 1);
    assert.equal(pending[0].orderSettledFen, null);
    assert.equal(pending[0].orderFrozenFen, 10_000_000);
    await balances(request, ['120,000.00', '100,000.00', '20,000.00']);

    const { order: finished } = await request('seller', path + 'confirm', {});
    await request('seller', path + 'confirm', {}, 409);
    await balances(request, ['20,500.00', '0.00', '20,500.00']);
    const rows = await ledger(filter);
    assert.deepEqual(
      rows.map((row) => [
        row.entryType,
        row.amountFen,
        row.balanceTotalFen,
        row.balanceReservedFen,
        row.balanceAvailableFen,
      ]),
      [
        ['DEDUCT', 9_950_000, 2_050_000, 0, 2_050_000],
        ['UNFREEZE', 10_000_000, 12_000_000, 0, 12_000_000],
        ['FREEZE', 10_000_000, 12_000_000, 10_000_000, 2_000_000],
      ],
    );
    assert.equal(rows[0].amountFen, finished.settledFen);
    assert.equal(rows[0].orderSettledFen, finished.settledFen);
    assert.equal(rows[0].orderFrozenFen, 0);
    assert.deepEqual(await ledger({ ...filter, entryType: 'DEDUCT', buyerId: 'buyer-01' }), [
      rows[0],
    ]);
    assert.deepEqual(await ledger({ ...filter, buyerId: 'buyer-02' }), []);
    assert.deepEqual(await ledger({ referenceNo: 'ORD-00' }), []);

    // A later order affects current balances, never historical snapshots.
    await place(2);
    await balances(request, ['20,500.00', '10,000.00', '10,500.00']);
    assert.deepEqual(await ledger(filter), rows);
    assert.deepEqual(await ledger({ referenceNo: payment.paymentNo }), deposits);
    history = await ledger();
    assert.equal(history.length, 5);
  });
  await withServer(
    dbPath,
    async (request) => {
      assert.deepEqual((await request('ops', 'ledger')).entries, history);
      await balances(request, ['20,500.00', '10,000.00', '10,500.00']);
    },
    true,
  );
});
