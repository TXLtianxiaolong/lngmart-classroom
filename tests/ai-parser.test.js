import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { test } from 'node:test';

import {
  detectBuyerIntent,
  detectSellerIntent,
  extractFulfillmentDraftArgs,
  extractOrderActionArgs,
  extractQuoteDraftItems,
  parseChineseDeadline,
  parseTons,
  parseYuanToFen,
} from '../server/ai/parser.js';
import { AiAssistantError, createAiAssistantHandler } from '../server/ai/router.js';
import { openClassroomDatabase } from '../server/database.js';

const FIXED_NOW_MS = Date.parse('2026-12-26T02:30:45.123Z'); // Beijing 2026-12-26 10:30:45

const SAMPLE_SOURCES = [
  { id: 'source-01', code: 'SRC-JS-001', name: '启海课堂 LNG 接收站', status: 'ENABLED' },
  { id: 'source-02', code: 'SRC-JS-002', name: '澄港课堂 LNG 配送库', status: 'ENABLED' },
  { id: 'source-03', code: 'SRC-JS-003', name: '江澜课堂液化工厂', status: 'ENABLED' },
  { id: 'source-04', code: 'SRC-SH-004', name: '临湾课堂 LNG 配送库', status: 'ENABLED' },
  { id: 'source-05', code: 'SRC-ZJ-005', name: '北岬课堂 LNG 接收站', status: 'ENABLED' },
  { id: 'source-06', code: 'SRC-ZJ-006', name: '平湖课堂 LNG 配送库', status: 'ENABLED' },
  { id: 'source-07', code: 'SRC-AH-007', name: '江畔课堂液化工厂', status: 'ENABLED' },
  { id: 'source-08', code: 'SRC-JS-008', name: '江阴课堂 LNG 配送库', status: 'DISABLED' },
];

function mockRequest({
  method = 'POST',
  token = 'classroom-seller',
  contentType = 'application/json',
  body = {},
  rawBody,
} = {}) {
  const payload = rawBody !== undefined ? rawBody : JSON.stringify(body);
  const stream = Readable.from([Buffer.from(payload, 'utf8')]);
  stream.method = method;
  stream.headers = {};
  if (token) stream.headers.authorization = `Bearer ${token}`;
  if (contentType) stream.headers['content-type'] = contentType;
  return stream;
}

test('parseYuanToFen converts decimal strings safely without float rounding errors', () => {
  assert.equal(parseYuanToFen('4800'), 480_000);
  assert.equal(parseYuanToFen('4800.5'), 480_050);
  assert.equal(parseYuanToFen('4800.55'), 480_055);
  assert.equal(parseYuanToFen('19.99'), 1_999);
  assert.equal(parseYuanToFen('4800.29'), 480_029);
  assert.equal(parseYuanToFen('0.01'), 1);
  assert.equal(parseYuanToFen('1000000'), 100_000_000);
  assert.equal(parseYuanToFen(' 4,800.50 '), 480_050);

  assert.equal(parseYuanToFen('0'), null);
  assert.equal(parseYuanToFen('0.00'), null);
  assert.equal(parseYuanToFen('-100'), null);
  assert.equal(parseYuanToFen('1000000.01'), null);
  assert.equal(parseYuanToFen('4800.123'), null);
  assert.equal(parseYuanToFen('4,8'), null);
  assert.equal(parseYuanToFen(''), null);
  assert.equal(parseYuanToFen('abc'), null);
  assert.equal(parseYuanToFen(null), null);
  assert.equal(parseYuanToFen(undefined), null);
});

test('parseChineseDeadline parses explicit, relative Beijing times and hours-later phrases', () => {
  assert.equal(
    parseChineseDeadline('有效期至 2026-12-27 18:00', FIXED_NOW_MS),
    '2026-12-27T10:00:00.000Z',
  );
  assert.equal(
    parseChineseDeadline('2026/12/28 09:30前有效', FIXED_NOW_MS),
    '2026-12-28T01:30:00.000Z',
  );
  assert.equal(
    parseChineseDeadline('启海明天下午6点前出厂价4800', FIXED_NOW_MS),
    '2026-12-27T10:00:00.000Z',
  );
  assert.equal(parseChineseDeadline('明天', FIXED_NOW_MS), '2026-12-27T10:00:00.000Z');
  assert.equal(parseChineseDeadline('今天中午12点', FIXED_NOW_MS), '2026-12-26T04:00:00.000Z');
  assert.equal(parseChineseDeadline('今日晚上8点半', FIXED_NOW_MS), '2026-12-26T12:30:00.000Z');
  assert.equal(parseChineseDeadline('后天上午9点15分', FIXED_NOW_MS), '2026-12-28T01:15:00.000Z');
  assert.equal(parseChineseDeadline('明日晚10点45', FIXED_NOW_MS), '2026-12-27T14:45:00.000Z');
  assert.equal(parseChineseDeadline('明天下午6点4800', FIXED_NOW_MS), '2026-12-27T10:00:00.000Z');
  assert.equal(
    parseChineseDeadline('6小时后失效', FIXED_NOW_MS),
    new Date(FIXED_NOW_MS + 6 * 3_600_000).toISOString(),
  );

  // Beijing midnight boundary: 2026-12-31T17:00:00Z is already 2027-01-01 01:00 in Beijing.
  const crossYearUtc = Date.parse('2026-12-31T17:00:00.000Z');
  assert.equal(parseChineseDeadline('明天下午6点', crossYearUtc), '2027-01-02T10:00:00.000Z');

  // Invalid date / time / absent
  assert.equal(parseChineseDeadline('2026-02-30 18:00', FIXED_NOW_MS), null);
  assert.equal(parseChineseDeadline('明天25点', FIXED_NOW_MS), null);
  assert.equal(parseChineseDeadline('启海4800', FIXED_NOW_MS), null);
});

test('parseTons extracts bounded tonnage and falls back to default', () => {
  assert.equal(parseTons('太仓站买 20 吨最便宜要备多少钱'), 20);
  assert.equal(parseTons('采购15.5吨报价'), 15.5);
  assert.equal(parseTons('只要0.1吨'), 0.1);
  assert.equal(parseTons('大单500吨'), 500);
  assert.equal(parseTons('查一下报价'), 20);
  assert.equal(parseTons('查一下报价', 30), 30);
  assert.equal(parseTons('0吨'), 20);
  assert.equal(parseTons('0.05吨'), 20);
  assert.equal(parseTons('500.01吨'), 20);
  assert.equal(parseTons('-10吨'), 20);
});

test('detectSellerIntent routes orders, routes, source sites, quotes, and drafts accurately', () => {
  assert.deepEqual(detectSellerIntent('帮我看下订单履约和配送进度'), {
    tool: 'list_orders',
    filters: {},
  });
  assert.deepEqual(detectSellerIntent('有哪些待接单的交割任务'), {
    tool: 'list_orders',
    filters: {},
  });

  assert.deepEqual(detectSellerIntent('查询启海配送线路运费'), {
    tool: 'list_routes',
    filters: { keyword: '启海' },
  });
  assert.deepEqual(detectSellerIntent('RTE-001 运费多少'), {
    tool: 'list_routes',
    filters: { keyword: 'RTE-001' },
  });

  assert.deepEqual(detectSellerIntent('有哪些停用货源'), {
    tool: 'list_source_sites',
    filters: { keyword: '', status: 'DISABLED' },
  });
  assert.deepEqual(detectSellerIntent('查看启用货源地'), {
    tool: 'list_source_sites',
    filters: { keyword: '', status: 'ENABLED' },
  });
  assert.deepEqual(detectSellerIntent('查一下 SRC-JS-001 货源地档案'), {
    tool: 'list_source_sites',
    filters: { keyword: 'SRC-JS-001', status: undefined },
  });

  assert.deepEqual(detectSellerIntent('查看当前有效报价'), {
    tool: 'list_quotes',
    filters: { keyword: '', status: 'ACTIVE' },
  });
  assert.deepEqual(detectSellerIntent('查一下启海的报价'), {
    tool: 'list_quotes',
    filters: { keyword: '启海', status: undefined },
  });
  assert.deepEqual(detectSellerIntent('看看已替代的历史报价'), {
    tool: 'list_quotes',
    filters: { keyword: '', status: 'SUPERSEDED' },
  });
  assert.deepEqual(detectSellerIntent('查看已作废报价'), {
    tool: 'list_quotes',
    filters: { keyword: '', status: 'REVOKED' },
  });
  assert.deepEqual(detectSellerIntent('有哪些过期报价'), {
    tool: 'list_quotes',
    filters: { keyword: '', status: 'EXPIRED' },
  });
  assert.deepEqual(detectSellerIntent('哪些报价不可配送'), {
    tool: 'list_quotes',
    filters: { keyword: '', status: 'UNROUTABLE' },
  });

  // Draft quotes cases
  assert.deepEqual(detectSellerIntent('启海明天下午6点前出厂价4800，澄港4650，江阴4500'), {
    tool: 'draft_quotes',
    filters: {},
  });
  assert.deepEqual(detectSellerIntent('帮我发个价，SRC-JS-001 出厂价 4800'), {
    tool: 'draft_quotes',
    filters: {},
  });
  assert.deepEqual(detectSellerIntent('澄港调价到4700'), {
    tool: 'draft_quotes',
    filters: {},
  });
  assert.deepEqual(detectSellerIntent('', true), {
    tool: 'draft_quotes',
    filters: {},
  });
  assert.deepEqual(detectSellerIntent('帮我看下这张报价单', true), {
    tool: 'draft_quotes',
    filters: {},
  });
});

test('detectBuyerIntent routes write guard, orders, addresses, profile, and quote queries', () => {
  assert.deepEqual(detectBuyerIntent('帮我发布报价，启海4800'), {
    tool: 'unsupported_write',
    filters: {},
  });
  assert.deepEqual(detectBuyerIntent('请帮我发个价'), {
    tool: 'unsupported_write',
    filters: {},
  });
  assert.deepEqual(detectBuyerIntent('修改报价到4600'), {
    tool: 'unsupported_write',
    filters: {},
  });

  assert.deepEqual(detectBuyerIntent('查一下我的订单履约状态'), {
    tool: 'list_buyer_orders',
    filters: {},
  });
  assert.deepEqual(detectBuyerIntent('我有哪几个收货地'), {
    tool: 'list_delivery_addresses',
    filters: {},
  });
  assert.deepEqual(detectBuyerIntent('查看收货站列表'), {
    tool: 'list_delivery_addresses',
    filters: {},
  });
  assert.deepEqual(detectBuyerIntent('查一下合同结算方式和账户余额'), {
    tool: 'get_buyer_profile',
    filters: {},
  });
  assert.deepEqual(detectBuyerIntent('当前冻结资金和企业资质资料'), {
    tool: 'get_buyer_profile',
    filters: {},
  });

  assert.deepEqual(detectBuyerIntent('太仓站买 20 吨最便宜要备多少钱'), {
    tool: 'query_buyer_quotes',
    filters: { keyword: '太仓', tons: 20 },
  });
  assert.deepEqual(detectBuyerIntent('嘉善 35.5 吨最便宜到站价，余额够不够'), {
    tool: 'query_buyer_quotes',
    filters: { keyword: '嘉善', tons: 35.5 },
  });
  assert.deepEqual(detectBuyerIntent('DST-JS-002 查价 10 吨'), {
    tool: 'query_buyer_quotes',
    filters: { keyword: 'DST-JS-002', tons: 10 },
  });
  assert.deepEqual(detectBuyerIntent('', true), {
    tool: 'query_buyer_quotes',
    filters: { keyword: '', tons: 20 },
  });
});

test('extractQuoteDraftItems parses multi-clause Chinese quote instructions and unresolved clauses', () => {
  const result = extractQuoteDraftItems(
    '启海明天下午6点前出厂价4800，澄港4650，江阴4500',
    SAMPLE_SOURCES,
    FIXED_NOW_MS,
  );
  assert.deepEqual(result, {
    items: [
      {
        sourceSiteId: 'source-01',
        exFactoryFenPerTon: 480_000,
        validUntil: '2026-12-27T10:00:00.000Z',
      },
      {
        sourceSiteId: 'source-02',
        exFactoryFenPerTon: 465_000,
        validUntil: '2026-12-27T10:00:00.000Z',
      },
      {
        sourceSiteId: 'source-08',
        exFactoryFenPerTon: 450_000,
        validUntil: '2026-12-27T10:00:00.000Z',
      },
    ],
    unresolved: [],
  });

  // Explicit date, code match, full name match, decimals, per-clause deadlines, and unresolved entries
  const mixed = extractQuoteDraftItems(
    'SRC-JS-001 2026-12-27 18:00 出厂价 4800.5元/吨；江澜课堂液化工厂后天上午10点4620.25；未知站4500；平湖',
    SAMPLE_SOURCES,
    FIXED_NOW_MS,
  );
  assert.deepEqual(mixed, {
    items: [
      {
        sourceSiteId: 'source-01',
        exFactoryFenPerTon: 480_050,
        validUntil: '2026-12-27T10:00:00.000Z',
      },
      {
        sourceSiteId: 'source-03',
        exFactoryFenPerTon: 462_025,
        validUntil: '2026-12-28T02:00:00.000Z',
      },
    ],
    unresolved: ['未知站4500', '平湖'],
  });

  // Fallback deadline (+24h rounded to whole minute) and no bleed from clock digits
  const fallback = extractQuoteDraftItems('北岬4900\n江畔4550.5', SAMPLE_SOURCES, FIXED_NOW_MS);
  assert.deepEqual(fallback, {
    items: [
      {
        sourceSiteId: 'source-05',
        exFactoryFenPerTon: 490_000,
        validUntil: '2026-12-27T02:30:00.000Z',
      },
      {
        sourceSiteId: 'source-07',
        exFactoryFenPerTon: 455_050,
        validUntil: '2026-12-27T02:30:00.000Z',
      },
    ],
    unresolved: [],
  });

  // Time directly adjacent to price without separator should not corrupt price
  const tight = extractQuoteDraftItems('启海明天下午6点4800', SAMPLE_SOURCES, FIXED_NOW_MS);
  assert.deepEqual(tight, {
    items: [
      {
        sourceSiteId: 'source-01',
        exFactoryFenPerTon: 480_000,
        validUntil: '2026-12-27T10:00:00.000Z',
      },
    ],
    unresolved: [],
  });
});

test('router enforces method, auth, role, content-type, payload limits, and input schema', async () => {
  const db = openClassroomDatabase(':memory:');
  try {
    const handler = createAiAssistantHandler({
      runSellerTool: () => {
        throw new Error('should not call seller tool');
      },
      runBuyerTool: () => {
        throw new Error('should not call buyer tool');
      },
    });

    // 405 Method Not Allowed
    await assert.rejects(
      () => handler(db, mockRequest({ method: 'GET' })),
      (err) =>
        err instanceof AiAssistantError &&
        err.status === 405 &&
        err.code === 'METHOD_NOT_ALLOWED' &&
        err.headers?.Allow === 'POST',
    );

    // 401 Unauthorized (missing & invalid token)
    await assert.rejects(
      () => handler(db, mockRequest({ token: null })),
      (err) =>
        err instanceof AiAssistantError &&
        err.status === 401 &&
        err.code === 'UNAUTHORIZED' &&
        err.headers?.['WWW-Authenticate'] === 'Bearer',
    );
    await assert.rejects(
      () => handler(db, mockRequest({ token: 'bad-token' })),
      (err) => err instanceof AiAssistantError && err.status === 401 && err.code === 'UNAUTHORIZED',
    );

    // 403 Forbidden for ops
    await assert.rejects(
      () => handler(db, mockRequest({ token: 'classroom-ops', body: { prompt: '查看余额' } })),
      (err) =>
        err instanceof AiAssistantError &&
        err.status === 403 &&
        err.code === 'FORBIDDEN' &&
        err.message === '运营后台暂不提供 AI 助手服务。',
    );

    // 415 Unsupported Media Type
    await assert.rejects(
      () =>
        handler(db, mockRequest({ contentType: 'text/plain', body: { prompt: '查看当前报价' } })),
      (err) =>
        err instanceof AiAssistantError &&
        err.status === 415 &&
        err.code === 'UNSUPPORTED_MEDIA_TYPE',
    );

    // 413 Payload Too Large (> 65536 bytes)
    await assert.rejects(
      () => handler(db, mockRequest({ rawBody: JSON.stringify({ prompt: 'a'.repeat(70_000) }) })),
      (err) => err instanceof AiAssistantError && err.status === 413 && err.code === 'TOO_LARGE',
    );

    // 400 Invalid JSON & validation errors
    const badPayloads = [
      { rawBody: '{not-json' },
      { body: [] },
      { body: { prompt: 'hi', unexpected: true } },
      { body: {} },
      { body: { prompt: '   ' } },
      { body: { prompt: 'a'.repeat(601) } },
      { body: { prompt: 123 } },
      { body: { attachment: { name: '', mimeType: 'image/png', size: 100 } } },
      { body: { attachment: { name: 'a'.repeat(161), mimeType: 'image/png', size: 100 } } },
      { body: { attachment: { name: 'doc.pdf', mimeType: 'application/pdf', size: 100 } } },
      { body: { attachment: { name: 'a.png', mimeType: 'image/png', size: 0 } } },
      { body: { attachment: { name: 'a.png', mimeType: 'image/png', size: 5_242_881 } } },
      { body: { attachment: { name: 'a.png', mimeType: 'image/png', size: 12.5 } } },
      { body: { attachment: { name: 'a.png', mimeType: 'image/png', size: 100, dataUrl: 'x' } } },
    ];
    for (const input of badPayloads) {
      await assert.rejects(
        () => handler(db, mockRequest(input)),
        (err) =>
          err instanceof AiAssistantError && err.status === 400 && err.code === 'INVALID_INPUT',
        JSON.stringify(input),
      );
    }
  } finally {
    db.close();
  }
});

test('router dispatches seller and buyer intents to tools and blocks buyer write attempts', async () => {
  const db = openClassroomDatabase(':memory:');
  try {
    const sellerCalls = [];
    const buyerCalls = [];

    const handler = createAiAssistantHandler({
      runSellerTool: (_db, sellerId, tool, args, opts) => {
        sellerCalls.push({ sellerId, tool, args, opts });
        return {
          reply: `seller:${tool}`,
          toolCalls: [{ name: tool, arguments: {}, summary: 'ok' }],
          drafts: [],
          items: [],
          recommendations: [],
          actions: [],
        };
      },
      runBuyerTool: (_db, buyerId, tool, args, opts) => {
        buyerCalls.push({ buyerId, tool, args, opts });
        return {
          reply: `buyer:${tool}`,
          notice: '自定义提示',
          toolCalls: [{ name: tool, arguments: {}, summary: 'ok' }],
          drafts: [],
          items: [],
          recommendations: [],
          actions: [],
        };
      },
    });

    // 1. Seller draft_quotes resolves real source_sites from DB
    const draftRes = await handler(
      db,
      mockRequest({
        token: 'classroom-seller',
        body: {
          prompt: '启海明天下午6点前出厂价4800，澄港4650，江阴4500',
          currentPage: 'seller-quotes',
        },
      }),
      { nowMs: FIXED_NOW_MS },
    );
    assert.equal(draftRes.mode, 'preset');
    assert.equal(draftRes.role, 'seller');
    assert.equal(draftRes.notice, '本地预设助手 · 模拟 Function Calling（未接入外部 API）');
    assert.equal(draftRes.reply, 'seller:draft_quotes');
    assert.equal(sellerCalls.length, 1);
    assert.equal(sellerCalls[0].sellerId, 'seller-01');
    assert.equal(sellerCalls[0].tool, 'draft_quotes');
    assert.equal(sellerCalls[0].opts.nowMs, FIXED_NOW_MS);
    assert.equal(sellerCalls[0].args.items.length, 3);
    assert.deepEqual(
      sellerCalls[0].args.items.map((item) => [item.sourceSiteId, item.exFactoryFenPerTon]),
      [
        ['source-01', 480_000],
        ['source-02', 465_000],
        ['source-08', 450_000],
      ],
    );

    // 2. Seller list_quotes with status & keyword filters
    const listQuotesRes = await handler(
      db,
      mockRequest({
        token: 'classroom-seller',
        body: { prompt: '查看启海当前有效报价' },
      }),
      { nowMs: FIXED_NOW_MS },
    );
    assert.equal(listQuotesRes.reply, 'seller:list_quotes');
    assert.equal(sellerCalls[1].tool, 'list_quotes');
    assert.equal(sellerCalls[1].args.keyword, '启海');
    assert.equal(sellerCalls[1].args.status, 'ACTIVE');

    // 3. Seller attachment-only dispatches to draft_quotes
    await handler(
      db,
      mockRequest({
        token: 'classroom-seller',
        body: {
          attachment: { name: 'quote.png', mimeType: 'image/png', size: 102400 },
        },
      }),
      { nowMs: FIXED_NOW_MS },
    );
    assert.equal(sellerCalls[2].tool, 'draft_quotes');
    assert.equal(sellerCalls[2].args.hasAttachment, true);
    assert.deepEqual(sellerCalls[2].args.attachment, {
      name: 'quote.png',
      mimeType: 'image/png',
      size: 102400,
    });

    // 4. Buyer unsupported_write returns boundary reply without calling runBuyerTool
    const blockedBuyer = await handler(
      db,
      mockRequest({
        token: 'classroom-buyer',
        body: { prompt: '帮我发布报价 启海4800' },
      }),
      { nowMs: FIXED_NOW_MS },
    );
    assert.equal(buyerCalls.length, 0);
    assert.equal(blockedBuyer.mode, 'preset');
    assert.equal(blockedBuyer.role, 'buyer');
    assert.match(blockedBuyer.reply, /不能发布或修改报价/);
    assert.deepEqual(blockedBuyer.toolCalls, []);
    assert.deepEqual(blockedBuyer.drafts, []);
    assert.deepEqual(blockedBuyer.actions, [
      { type: 'navigate', label: '查看采购报价', href: '/buyer/?page=quotes' },
    ]);

    // 5. Buyer query_buyer_quotes passes deliveryAddressId, keyword, tons, and preserves custom notice
    const buyerQuoteRes = await handler(
      db,
      mockRequest({
        token: 'classroom-buyer',
        body: {
          prompt: '太仓站买 20 吨最便宜要备多少钱',
          deliveryAddressId: 'address-01',
          currentPage: 'buyer-quotes',
        },
      }),
      { nowMs: FIXED_NOW_MS },
    );
    assert.equal(buyerQuoteRes.mode, 'preset');
    assert.equal(buyerQuoteRes.role, 'buyer');
    assert.equal(buyerQuoteRes.notice, '自定义提示');
    assert.equal(buyerCalls.length, 1);
    assert.equal(buyerCalls[0].buyerId, 'buyer-01');
    assert.equal(buyerCalls[0].tool, 'query_buyer_quotes');
    assert.equal(buyerCalls[0].args.deliveryAddressId, 'address-01');
    assert.equal(buyerCalls[0].args.keyword, '太仓');
    assert.equal(buyerCalls[0].args.tons, 20);
  } finally {
    db.close();
  }
});

test('extractFulfillmentDraftArgs and extractOrderActionArgs parse Chinese fulfillment and order-action prompts', () => {
  assert.deepEqual(
    extractFulfillmentDraftArgs(
      'ORD-003 装货净重 20.15 吨，卸货净重 19.95 吨，装货凭证号 LD-2026-01，卸货单号 UL-2026-01，车牌号 苏E·88888，铅封号 SL-901，备注：夜班卸车正常',
    ),
    {
      orderRef: 'ORD-003',
      loadedTons: 20.15,
      unloadedTons: 19.95,
      loadingVoucherNo: 'LD-2026-01',
      unloadingVoucherNo: 'UL-2026-01',
      vehiclePlate: '苏E·88888',
      sealNo: 'SL-901',
      fulfillmentNote: '夜班卸车正常',
    },
  );

  assert.deepEqual(extractFulfillmentDraftArgs('把 ord-004 卸货净重改成 19.85，车牌改为沪A88201'), {
    orderRef: 'ORD-004',
    unloadedTons: 19.85,
    vehiclePlate: '沪A88201',
  });

  assert.deepEqual(extractFulfillmentDraftArgs('装了20吨，卸了19.8吨'), {
    loadedTons: 20,
    unloadedTons: 19.8,
  });

  assert.deepEqual(extractOrderActionArgs('帮我接单 ORD-001'), {
    action: 'accept',
    orderRef: 'ORD-001',
  });
  assert.deepEqual(extractOrderActionArgs('接一下 ord-001'), {
    action: 'accept',
    orderRef: 'ORD-001',
  });
  assert.deepEqual(extractOrderActionArgs('确认接单'), { action: 'accept' });
  assert.deepEqual(extractOrderActionArgs('开始配送 ORD-002，车牌沪A88201，铅封SL-01'), {
    action: 'start',
    orderRef: 'ORD-002',
    vehiclePlate: '沪A88201',
    sealNo: 'SL-01',
  });
  assert.deepEqual(extractOrderActionArgs('安排发车，车牌苏E·88888'), {
    action: 'start',
    vehiclePlate: '苏E·88888',
  });

  // Pure query sentences must NOT trigger order actions
  assert.equal(extractOrderActionArgs('查看接单状态'), null);
  assert.equal(extractOrderActionArgs('有哪些待接单订单'), null);
  assert.equal(extractOrderActionArgs('帮我看下订单履约和配送进度'), null);
  assert.equal(extractOrderActionArgs('查看待发车订单'), null);
});

test('detectSellerIntent routes fulfillment drafts, order actions, seller-orders screenshots, and preserves query routing', () => {
  assert.deepEqual(
    detectSellerIntent('ORD-003 装货净重20.2吨，卸货净重19.9吨，装货凭证LD-01，卸货凭证UL-01'),
    {
      tool: 'draft_fulfillment',
      filters: {
        orderRef: 'ORD-003',
        loadedTons: 20.2,
        unloadedTons: 19.9,
        loadingVoucherNo: 'LD-01',
        unloadingVoucherNo: 'UL-01',
      },
    },
  );

  assert.deepEqual(detectSellerIntent('帮我修改 ORD-004 凭证，卸货净重改为19.85'), {
    tool: 'draft_fulfillment',
    filters: {
      orderRef: 'ORD-004',
      unloadedTons: 19.85,
    },
  });

  assert.deepEqual(detectSellerIntent('帮我接单 ORD-001'), {
    tool: 'prepare_order_action',
    filters: { action: 'accept', orderRef: 'ORD-001' },
  });

  assert.deepEqual(detectSellerIntent('开始配送 ORD-002，车牌沪A88201'), {
    tool: 'prepare_order_action',
    filters: { action: 'start', orderRef: 'ORD-002', vehiclePlate: '沪A88201' },
  });

  // Pure queries continue routing to list_orders
  assert.deepEqual(detectSellerIntent('查看接单状态'), { tool: 'list_orders', filters: {} });
  assert.deepEqual(detectSellerIntent('有哪些待接单订单'), { tool: 'list_orders', filters: {} });
  assert.deepEqual(detectSellerIntent('查询订单装卸凭证情况'), {
    tool: 'list_orders',
    filters: {},
  });

  // Attachment-only on seller-orders routes to draft_fulfillment; other pages stay draft_quotes
  assert.deepEqual(detectSellerIntent('', true, 'seller-orders'), {
    tool: 'draft_fulfillment',
    filters: {},
  });
  assert.deepEqual(detectSellerIntent('', true, 'seller-quotes'), {
    tool: 'draft_quotes',
    filters: {},
  });
  assert.deepEqual(detectSellerIntent('', true), {
    tool: 'draft_quotes',
    filters: {},
  });
});
