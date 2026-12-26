/* global fetch, document, innerWidth, console */
// npm install --prefix output/browser playwright-core --no-audit --no-fund
// node scripts/browser/audit.mjs
import { chromium } from '../../output/browser/node_modules/playwright-core/index.mjs';
import { createClassroomServer } from '../../server/index.js';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
const output = 'output/browser/audit';
mkdirSync(output, { recursive: true });
const b = await chromium.launch({ channel: 'chrome', headless: true });
try {
  for (const width of [390, 1440]) {
    const s = createClassroomServer({ dbPath: ':memory:' });
    s.listen(0, '127.0.0.1');
    await once(s, 'listening');
    const origin = 'http://127.0.0.1:' + s.address().port;
    const api = async (r, body) => {
      const res = await fetch(origin + '/api/trade', {
        method: body ? 'POST' : 'GET',
        headers: { Authorization: 'Bearer classroom-' + r, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      assert.equal(res.status, 200, JSON.stringify(data));
      return data;
    };
    const p = await b.newPage({ viewport: { width, height: 900 } }),
      errors = [];
    p.on('pageerror', (e) => errors.push(e.message));
    p.on('dialog', (d) => d.accept());
    p.setDefaultTimeout(5000);
    const future = new Date(Date.now() + 86400000).toISOString();
    try {
      await api('ops', {
        action: 'deposit',
        buyerId: 'buyer-01',
        paymentNo: 'P01',
        amountFen: 8000000,
      });
      await api('ops', {
        action: 'deposit',
        buyerId: 'buyer-01',
        paymentNo: 'ERR',
        amountFen: 100,
      });
      const { id: quoteId } = await api('seller', {
        action: 'quote',
        sourceId: 'source-01',
        priceFenPerTon: 380000,
        expiresAt: future,
      });
      const { id: closed } = await api('buyer', {
        action: 'order',
        quoteId,
        addressId: 'address-01',
        deliveredFenPerTon: 400000,
        weightKg: 20000,
        arrivalAt: future,
        requestId: 'rejected',
      });
      await api('seller', { action: 'reject', orderId: closed, version: 0 });
      const { id: orderId } = await api('buyer', {
        action: 'order',
        quoteId,
        addressId: 'address-01',
        deliveredFenPerTon: 400000,
        weightKg: 20000,
        arrivalAt: future,
        requestId: 'req001',
      });
      for (const action of ['accept', 'dispatch'])
        await api('seller', { action, orderId, version: 0 });
      await api('seller', {
        action: 'submit',
        orderId,
        version: 0,
        trip: '001',
        loadProof: '装货001',
        unloadProof: '卸货001',
        loadedKg: 20100,
        unloadedKg: 19900,
      });
      await api('buyer', { action: 'confirm', orderId, version: 1 });
      await api('ops', {
        action: 'deposit',
        buyerId: 'buyer-01',
        paymentNo: 'P02',
        orderId,
        version: 1,
        amountFen: 40000,
      });
      await api('seller', { action: 'confirm', orderId, version: 1 });
      const shot = async (label) => {
        assert.equal(await p.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
        await p.screenshot({ path: output + '/' + width + '-' + label + '.png', fullPage: true });
      };
      await p.goto(origin + '/?page=ops-ledger');
      await p.getByText('到账冲正与记录').click();
      const form = p.locator('details form');
      await form.locator('[name=paymentNo]').selectOption('P01');
      await form.locator('[name=reason]').fill('测试余额不足');
      await p.getByRole('button', { name: '全额冲正' }).click();
      await p.getByText(/账户不可用或可用余额不足/).waitFor();
      await shot('insufficient');
      assert.equal((await api('ops')).audit.reversals.length, 0);
      await form.locator('[name=paymentNo]').selectOption('ERR');
      await form.locator('[name=reason]').fill('错误到账');
      assert.equal(await p.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
      await p.getByRole('button', { name: '全额冲正' }).click();
      await p.getByText('冲正成功', { exact: false }).waitFor();
      await p.getByText('到账冲正与记录').click();
      assert.match(await p.locator('details').innerText(), /错误到账/);
      assert.equal(await p.locator('ol li').count(), 5);
      const data = await api('ops');
      assert.equal(data.audit.issues.length, 0);
      assert.equal(data.audit.reversals.length, 1);
      assert.equal(await p.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
      assert.deepEqual(errors, []);
      assert.match(await p.locator('ol').innerText(), /补冻 400\.00 元/);
      await shot('completed');
      await p.locator('[name=timelineOrder]').selectOption(closed);
      assert.equal(await p.locator('ol li').count(), 2);
      assert.doesNotMatch(await p.locator('ol').innerText(), /扣款/);
      assert.match(await p.locator('ol').innerText(), /解冻 80,000\.00 元/);
      await shot('rejected');
      assert.deepEqual(errors, []);
      console.log(
        'PASS',
        width,
        'insufficient rejected, 1 reversal, 0 discrepancies, 5 completed and 2 rejected events, no overflow',
      );
    } finally {
      await p.close();
      s.close();
    }
  }
} finally {
  await b.close();
}
