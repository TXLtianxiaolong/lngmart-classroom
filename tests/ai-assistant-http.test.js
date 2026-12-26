import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';

import { createClassroomServer } from '../server/index.js';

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

async function askAi(origin, token, body) {
  return fetch(`${origin}/api/ai/assistant`, {
    method: 'POST',
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
}

test('POST /api/ai/assistant enforces auth, role isolation, method, and payload guards', async () => {
  await withServer({ dbPath: ':memory:' }, async (origin) => {
    const unauth = await askAi(origin, null, { prompt: '查报价' });
    assert.equal(unauth.status, 401);

    const opsBlocked = await askAi(origin, 'classroom-ops', { prompt: '查报价' });
    assert.equal(opsBlocked.status, 403);
    assert.equal((await opsBlocked.json()).error.code, 'FORBIDDEN');

    const getBlocked = await fetch(`${origin}/api/ai/assistant`, {
      headers: { Authorization: 'Bearer classroom-seller' },
    });
    assert.equal(getBlocked.status, 405);
    assert.equal(getBlocked.headers.get('allow'), 'POST');

    const emptyBody = await askAi(origin, 'classroom-seller', { prompt: '   ' });
    assert.equal(emptyBody.status, 400);
    assert.equal((await emptyBody.json()).error.code, 'INVALID_INPUT');
  });
});

test('seller end-to-end AI flow: draft multi-quotes, confirm via POST /api/quotes, then query quotes/sources/routes/orders', async () => {
  await withServer({ dbPath: ':memory:' }, async (origin) => {
    // 1. Natural language draft (3 sites: enabled, enabled, disabled) -> zero DB write.
    const draftRes = await askAi(origin, 'classroom-seller', {
      prompt: '启海明天下午6点前出厂价4800，澄港4650，江阴4500',
      currentPage: 'seller-quotes',
    });
    assert.equal(draftRes.status, 200);
    const drafted = await draftRes.json();
    assert.equal(drafted.mode, 'preset');
    assert.equal(drafted.role, 'seller');
    assert.equal(drafted.toolCalls[0].name, 'draft_quotes');
    assert.equal(drafted.drafts.length, 3);

    const bySource = new Map(drafted.drafts.map((item) => [item.sourceSiteId, item]));
    assert.equal(bySource.get('source-01').publishable, true);
    assert.equal(bySource.get('source-01').exFactoryFenPerTon, 480_000);
    assert.equal(bySource.get('source-02').publishable, true);
    assert.equal(bySource.get('source-02').exFactoryFenPerTon, 465_000);
    assert.equal(bySource.get('source-08').publishable, false);
    assert.equal(bySource.get('source-08').checked, false);

    // Confirm zero DB writes happened from AI endpoint.
    const quotesBefore = await (
      await fetch(`${origin}/api/quotes`, {
        headers: { Authorization: 'Bearer classroom-seller' },
      })
    ).json();
    assert.equal(quotesBefore.quotes.length, 0);

    // 2. Human confirms publishable drafts via POST /api/quotes.
    for (const draft of drafted.drafts.filter((item) => item.publishable && item.checked)) {
      const pubRes = await fetch(`${origin}/api/quotes`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer classroom-seller',
          'Content-Type': 'application/json',
          'Idempotency-Key': 'ai-test-' + draft.sourceSiteId,
        },
        body: JSON.stringify({
          sourceSiteId: draft.sourceSiteId,
          exFactoryFenPerTon: draft.exFactoryFenPerTon,
          validUntil: draft.validUntil,
        }),
      });
      assert.equal(pubRes.status, 201);
    }

    // 3. Re-drafting on source-01 detects superseding warning.
    const supersedeDraft = await (
      await askAi(origin, 'classroom-seller', {
        prompt: '启海明天下午6点前出厂价4900',
      })
    ).json();
    assert.ok(
      supersedeDraft.drafts[0].warnings.some((item) => item.message.includes('替代')),
      'expected supersede warning',
    );

    // 4. Seller screenshot preset drafts return preset notice.
    const shotRes = await (
      await askAi(origin, 'classroom-seller', {
        attachment: { name: '报价单.png', mimeType: 'image/png', size: 80_000 },
      })
    ).json();
    assert.ok(shotRes.drafts.length >= 2);
    assert.match(shotRes.notice, /本地预设/);

    // 5. Seller queries quotes, sources, routes (strict privacy check), and orders placeholder.
    const qRes = await (
      await askAi(origin, 'classroom-seller', { prompt: '查一下当前有效报价' })
    ).json();
    assert.equal(qRes.toolCalls[0].name, 'list_quotes');
    assert.equal(qRes.items.length, 2);

    const sRes = await (
      await askAi(origin, 'classroom-seller', { prompt: '查看本方货源地' })
    ).json();
    assert.equal(sRes.toolCalls[0].name, 'list_source_sites');
    assert.equal(sRes.items.length, 8);

    const rRes = await (
      await askAi(origin, 'classroom-seller', { prompt: '查看配送线路和运费' })
    ).json();
    assert.equal(rRes.toolCalls[0].name, 'list_routes');
    assert.equal(rRes.items.length, 8);
    const routeText = JSON.stringify(rRes);
    for (const secret of ['address-01', 'DST-JS-001', '太仓课堂收货站', 'deliveryAddressId']) {
      assert.ok(!routeText.includes(secret), `seller AI leaked ${secret}`);
    }

    const oRes = await (
      await askAi(origin, 'classroom-seller', { prompt: '查询我的订单履约' })
    ).json();
    assert.equal(oRes.toolCalls[0].name, 'list_orders');
    assert.match(oRes.reply, /暂无/);
  });
});

test('buyer end-to-end AI flow: quote comparison, 20-ton shortfall, profile/addresses/orders, and write refusal', async () => {
  await withServer({ dbPath: ':memory:' }, async (origin) => {
    const validUntil = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    await fetch(`${origin}/api/quotes`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer classroom-seller',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        sourceSiteId: 'source-01',
        exFactoryFenPerTon: 480_000,
        validUntil,
      }),
    });

    // 1. Buyer asks for cheapest 20-ton quote & shortfall at Taicang station.
    const buyRes = await (
      await askAi(origin, 'classroom-buyer', {
        prompt: '太仓站买20吨最便宜要备多少钱',
        currentPage: 'quotes',
        deliveryAddressId: 'address-01',
      })
    ).json();
    assert.equal(buyRes.mode, 'preset');
    assert.equal(buyRes.role, 'buyer');
    assert.equal(buyRes.toolCalls[0].name, 'query_buyer_quotes');
    assert.equal(buyRes.recommendations.length, 1);
    assert.equal(buyRes.recommendations[0].deliveredFenPerTon, 500_000);
    assert.equal(buyRes.recommendations[0].estimatedFen, 10_000_000);
    assert.equal(buyRes.recommendations[0].shortfallFen, 10_000_000);
    assert.ok(
      buyRes.actions.some(
        (a) => a.type === 'select_station' && a.deliveryAddressId === 'address-01',
      ),
    );

    // 2. Buyer checks profile/contract/balance, delivery addresses, and unimplemented orders.
    const profileRes = await (
      await askAi(origin, 'classroom-buyer', { prompt: '查一下合同结算方式和账户余额' })
    ).json();
    assert.equal(profileRes.toolCalls[0].name, 'get_buyer_profile');
    assert.match(profileRes.reply, /按装结算/);

    const addrRes = await (
      await askAi(origin, 'classroom-buyer', { prompt: '查看可用收货地' })
    ).json();
    assert.equal(addrRes.toolCalls[0].name, 'list_delivery_addresses');
    assert.equal(addrRes.items.length, 3);

    const ordRes = await (await askAi(origin, 'classroom-buyer', { prompt: '查我的订单' })).json();
    assert.equal(ordRes.toolCalls[0].name, 'list_buyer_orders');
    assert.match(ordRes.reply, /暂无/);

    // 3. Buyer trying to publish quotes is refused.
    const refused = await (
      await askAi(origin, 'classroom-buyer', { prompt: '帮我发布报价启海4800' })
    ).json();
    assert.equal(refused.drafts.length, 0);
    assert.match(refused.reply, /不能发布/);
  });
});

test('read-only server still serves AI read-only assistant queries', async () => {
  await withServer({ dbPath: ':memory:', readOnly: true }, async (origin) => {
    const res = await askAi(origin, 'classroom-seller', { prompt: '查看本方货源地' });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).items.length, 8);
  });
});
