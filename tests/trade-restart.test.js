import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixture } from './trade-helpers.js';
import { deliver } from './fulfillment-helpers.js';

test('共用-C 零余额完成示例 A，原库重启后一次结算、同一张订单和同一组凭证', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'lng-restart-'));
  const dbPath = join(folder, 'class.sqlite');
  let order;
  try {
    await t.test('首次发价、到账、交割', async (t) => {
      const f = await fixture(t, { dbPath });
      assert.equal((await f.api('buyer', '/bootstrap')).data.account.totalFen, 0);
      const quote = await f.quote();
      const prices = await f.api('buyer', '/quotes?deliveryAddressId=address-01');
      assert.equal(prices.data.quotes[0].priceFenPerTon, 500000);
      await f.deposit(120000, 'TEST-A');
      const pending = await f.order(20000, { quoteId: quote.id });
      assert.equal(pending.account.availableFen, 2000000);
      const delivered = await deliver(f, pending);
      const signed = await f.act('buyer', delivered, 'buyer-confirm');
      assert.equal(signed.heldFen, 10000000);
      order = await f.act('seller', signed, 'confirm');
      assert.equal(order.paidFen, 10000000);
    });
    await t.test('重启后买卖双方及运营读回', async (t) => {
      const f = await fixture(t, { dbPath });
      for (const role of ['seller', 'buyer']) {
        const { orders } = (await f.api(role, '/orders')).data;
        assert.deepEqual(
          orders.map((o) => o.id),
          [order.id],
        );
        assert.equal(orders[0].status, 'COMPLETED');
        assert.equal(orders[0].paidFen, 10000000);
        assert.equal(orders[0].heldFen, 0);
        const receipt = await f.api(
          role,
          '/orders/' + order.id + '/evidence/' + order.delivery.evidenceId,
        );
        assert.equal(receipt.data.kind, 'unload');
      }
      const rows = (await f.api('ops', '/ledger')).data.entries;
      assert.deepEqual(
        rows.map((r) => r.type),
        ['DEBIT', 'RELEASE', 'FREEZE', 'DEPOSIT'],
      );
      const account = (await f.api('buyer', '/bootstrap')).data.account;
      assert.deepEqual((await f.api('ops', '/bootstrap')).data.accounts, [account]);
      assert.equal(account.availableFen, 2000000);
      assert.equal(
        (await f.api('ops', '/settlements/' + order.id + '/summary')).data.result,
        'MATCH',
      );
      assert.equal((await f.api('seller', '/quotes')).data.quotes.length, 1);
    });
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
