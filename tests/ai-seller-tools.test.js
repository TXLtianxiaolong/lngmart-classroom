import assert from 'node:assert/strict';
import { test } from 'node:test';

import { runSellerTool } from '../server/ai/seller-tools.js';
import { openClassroomDatabase } from '../server/database.js';

const NOW_MS = Date.parse('2026-12-26T02:00:00.000Z'); // Beijing 2026-12-26 10:00:00
const TOMORROW_18_ISO = '2026-12-27T10:00:00.000Z'; // Beijing 2026-12-27 18:00:00
const FORBIDDEN_BUYER_TOKENS = [
  'address-01',
  'address-02',
  'address-03',
  'DST-JS-001',
  'DST-JS-002',
  'DST-ZJ-003',
  '太仓课堂收货站',
  '锡山课堂收货站',
  '嘉善课堂收货站',
  'deliveryAddressId',
  'straightDistanceKm',
  '31.5078',
  '121.145',
];

function assertNoBuyerLeak(payload) {
  const serialized = JSON.stringify(payload);
  for (const token of FORBIDDEN_BUYER_TOKENS) {
    assert.ok(!serialized.includes(token), `seller tool output leaked buyer info: ${token}`);
  }
}

function quoteCount(db) {
  return db.prepare('SELECT COUNT(*) AS count FROM quotes').get().count;
}

test('draft_quotes creates publishable and blocked drafts without writing to SQLite', () => {
  const db = openClassroomDatabase(':memory:');
  try {
    assert.equal(quoteCount(db), 0);

    const result = runSellerTool(
      db,
      'seller-01',
      'draft_quotes',
      {
        prompt: '启海明天下午6点前出厂价4800，江阴4500',
        items: [
          {
            sourceSiteId: 'source-01',
            exFactoryFenPerTon: 480_000,
            validUntil: TOMORROW_18_ISO,
          },
          {
            sourceSiteId: 'source-08',
            exFactoryFenPerTon: 450_000,
            validUntil: TOMORROW_18_ISO,
          },
        ],
      },
      { nowMs: NOW_MS },
    );

    assert.equal(quoteCount(db), 0);
    assert.equal(result.notice, undefined);
    assert.equal(result.toolCalls.length, 1);
    assert.equal(result.toolCalls[0].name, 'draft_quotes');
    assert.deepEqual(result.toolCalls[0].arguments, { itemCount: 2, hasAttachment: false });
    assert.deepEqual(result.actions, [
      { type: 'navigate', label: '前往发布报价页', href: '/?page=seller-quotes' },
    ]);
    assert.deepEqual(result.items, []);
    assert.deepEqual(result.recommendations, []);

    assert.equal(result.drafts.length, 2);

    const enabledDraft = result.drafts[0];
    assert.deepEqual(enabledDraft, {
      sourceSiteId: 'source-01',
      sourceSiteCode: 'SRC-JS-001',
      sourceSiteName: '启海课堂 LNG 接收站',
      sourceSiteStatus: 'ENABLED',
      exFactoryFenPerTon: 480_000,
      validUntil: TOMORROW_18_ISO,
      activeRouteCount: 1,
      publishable: true,
      checked: true,
      warnings: [],
    });

    const disabledDraft = result.drafts[1];
    assert.equal(disabledDraft.sourceSiteId, 'source-08');
    assert.equal(disabledDraft.sourceSiteStatus, 'DISABLED');
    assert.equal(disabledDraft.publishable, false);
    assert.equal(disabledDraft.checked, false);
    assert.equal(disabledDraft.activeRouteCount, 0);
    assert.deepEqual(disabledDraft.warnings, [
      { level: 'error', message: '该货源地已停用，不可发布报价。' },
    ]);

    assertNoBuyerLeak(result);
  } finally {
    db.close();
  }
});

test('draft_quotes warns on superseding active quote, abnormal low price, and unroutable source', () => {
  const db = openClassroomDatabase(':memory:');
  try {
    db.prepare(
      `
      INSERT INTO quotes (id, code, seller_id, source_site_id, ex_factory_fen_per_ton, valid_until, status, created_at)
      VALUES ('quote-seed-1', 'QTE-001', 'seller-01', 'source-01', 480000, ?, 'ACTIVE', '2026-12-26T00:00:00.000Z')
    `,
    ).run(TOMORROW_18_ISO);
    // Disable route-02 so source-02 has 0 active routes.
    db.prepare(`UPDATE routes SET status = 'DISABLED' WHERE id = 'route-02'`).run();

    const beforeCount = quoteCount(db);
    assert.equal(beforeCount, 1);

    const result = runSellerTool(
      db,
      'seller-01',
      'draft_quotes',
      {
        items: [
          // Extremely low absolute price (480 yuan/ton) AND replaces QTE-001
          {
            sourceSiteId: 'source-01',
            exFactoryFenPerTon: 48_000,
            validUntil: TOMORROW_18_ISO,
          },
          // Zero active routes -> unroutable warning, still publishable
          {
            sourceSiteId: 'source-02',
            exFactoryFenPerTon: 465_000,
            validUntil: TOMORROW_18_ISO,
          },
        ],
      },
      { nowMs: NOW_MS },
    );

    assert.equal(quoteCount(db), beforeCount);
    assert.equal(result.drafts.length, 2);

    const d1 = result.drafts[0];
    assert.equal(d1.publishable, true);
    assert.equal(d1.checked, true);
    assert.deepEqual(d1.warnings, [
      { level: 'warning', message: '将自动替代现有有效报价 QTE-001（4,800.00 元/吨）' },
      { level: 'warning', message: '出厂价明显偏低，请核对是否少输一位数字。' },
    ]);

    const d2 = result.drafts[1];
    assert.equal(d2.publishable, true);
    assert.equal(d2.checked, true);
    assert.equal(d2.activeRouteCount, 0);
    assert.deepEqual(d2.warnings, [
      {
        level: 'warning',
        message: '当前无可用启用线路，发布后将处于「不可配送」状态，暂不对买家展示。',
      },
    ]);

    // Also test >20% drop relative to existing active quote even when >= 100,000 fen.
    const dropResult = runSellerTool(
      db,
      'seller-01',
      'draft_quotes',
      {
        items: [
          {
            sourceSiteId: 'source-01',
            exFactoryFenPerTon: 350_000,
            validUntil: TOMORROW_18_ISO,
          },
        ],
      },
      { nowMs: NOW_MS },
    );
    assert.ok(
      dropResult.drafts[0].warnings.some(
        (w) => w.level === 'warning' && w.message === '出厂价明显偏低，请核对是否少输一位数字。',
      ),
    );
    assert.equal(quoteCount(db), beforeCount);
  } finally {
    db.close();
  }
});

test('draft_quotes blocks past expiry, contract expiry violation, and missing active contract', () => {
  const db = openClassroomDatabase(':memory:');
  try {
    db.prepare(`UPDATE contracts SET expires_at = '2026-12-31' WHERE id = 'contract-01'`).run();

    const result = runSellerTool(
      db,
      'seller-01',
      'draft_quotes',
      {
        items: [
          {
            sourceSiteId: 'source-01',
            exFactoryFenPerTon: 480_000,
            validUntil: '2026-12-26T01:00:00.000Z',
          },
          {
            sourceSiteId: 'source-02',
            exFactoryFenPerTon: 465_000,
            validUntil: '2027-01-01T00:00:00+08:00',
          },
        ],
      },
      { nowMs: NOW_MS },
    );

    assert.equal(result.drafts[0].publishable, false);
    assert.equal(result.drafts[0].checked, false);
    assert.deepEqual(result.drafts[0].warnings, [
      { level: 'error', message: '有效期必须晚于当前时间。' },
    ]);

    assert.equal(result.drafts[1].publishable, false);
    assert.equal(result.drafts[1].checked, false);
    assert.deepEqual(result.drafts[1].warnings, [
      { level: 'error', message: '有效期晚于生效合同到期日（北京时间 2026-12-31 23:59）。' },
    ]);

    // Expire contract -> blocked with no-active-contract error.
    db.prepare(`UPDATE contracts SET expires_at = '2020-01-01' WHERE id = 'contract-01'`).run();
    const noContract = runSellerTool(
      db,
      'seller-01',
      'draft_quotes',
      {
        items: [
          {
            sourceSiteId: 'source-01',
            exFactoryFenPerTon: 480_000,
            validUntil: TOMORROW_18_ISO,
          },
        ],
      },
      { nowMs: NOW_MS },
    );
    assert.equal(noContract.drafts[0].publishable, false);
    assert.equal(noContract.drafts[0].checked, false);
    assert.deepEqual(noContract.drafts[0].warnings, [
      { level: 'error', message: '当前没有生效中的购销合同，暂不能发布报价。' },
    ]);
    assert.equal(quoteCount(db), 0);
  } finally {
    db.close();
  }
});

test('draft_quotes handles screenshot preset drafts, empty guidance, and seller ownership isolation', () => {
  const db = openClassroomDatabase(':memory:');
  try {
    const preset = runSellerTool(
      db,
      'seller-01',
      'draft_quotes',
      {
        prompt: '',
        items: [],
        hasAttachment: true,
        attachment: { name: 'price-sheet.png', mimeType: 'image/png', size: 12345 },
      },
      { nowMs: NOW_MS },
    );

    assert.equal(
      preset.notice,
      '当前为本地预设解析（未调用外部视觉 API），请核对并按需修改草稿后发布。',
    );
    assert.equal(preset.drafts.length, 3);
    assert.deepEqual(
      preset.drafts.map((d) => [d.sourceSiteId, d.exFactoryFenPerTon, d.validUntil, d.publishable]),
      [
        ['source-01', 480_000, TOMORROW_18_ISO, true],
        ['source-02', 465_000, TOMORROW_18_ISO, true],
        ['source-08', 450_000, TOMORROW_18_ISO, false],
      ],
    );
    assert.equal(quoteCount(db), 0);

    // Empty prompt without attachment -> guidance reply
    const empty = runSellerTool(
      db,
      'seller-01',
      'draft_quotes',
      { prompt: '帮我发个价', items: [], hasAttachment: false },
      { nowMs: NOW_MS },
    );
    assert.deepEqual(empty.drafts, []);
    assert.ok(empty.reply.includes('启海明天下午6点前出厂价4800，澄港4650'));

    // Cross-seller site is skipped; custom DB screenshot falls back to seller's first 2 sites.
    db.exec(`
      INSERT INTO sellers (id, name) VALUES ('seller-other', '其他卖家');
      INSERT INTO source_sites (id, seller_id, code, name, address, kind, province, city, district, status, updated_at)
      VALUES
        ('other-s1', 'seller-other', 'SRC-OTH-01', '他方站一', '路1号', 'DISTRIBUTION_DEPOT', '江苏省', '南通市', '如东县', 'ENABLED', '2026-12-12T00:00:00Z'),
        ('other-s2', 'seller-other', 'SRC-OTH-02', '他方站二', '路2号', 'DISTRIBUTION_DEPOT', '江苏省', '苏州市', '张家港市', 'ENABLED', '2026-12-12T00:00:00Z');
    `);

    const crossSeller = runSellerTool(
      db,
      'seller-01',
      'draft_quotes',
      {
        items: [
          { sourceSiteId: 'other-s1', exFactoryFenPerTon: 480_000, validUntil: TOMORROW_18_ISO },
        ],
      },
      { nowMs: NOW_MS },
    );
    assert.deepEqual(crossSeller.drafts, []);

    const fallbackPreset = runSellerTool(
      db,
      'seller-other',
      'draft_quotes',
      { items: [], hasAttachment: true },
      { nowMs: NOW_MS },
    );
    assert.deepEqual(
      fallbackPreset.drafts.map((d) => d.sourceSiteId),
      ['other-s1', 'other-s2'],
    );
    assert.equal(quoteCount(db), 0);
  } finally {
    db.close();
  }
});

test('list_quotes filters by keyword and status and never leaks buyer delivery addresses', () => {
  const db = openClassroomDatabase(':memory:');
  try {
    db.prepare(
      `
      INSERT INTO quotes (id, code, seller_id, source_site_id, ex_factory_fen_per_ton, valid_until, status, created_at)
      VALUES
        ('q-1', 'QTE-001', 'seller-01', 'source-01', 480000, ?, 'ACTIVE', '2026-12-26T01:00:00.000Z'),
        ('q-2', 'QTE-002', 'seller-01', 'source-02', 465000, '2026-12-25T10:00:00.000Z', 'ACTIVE', '2026-12-25T01:00:00.000Z'),
        ('q-3', 'QTE-003', 'seller-01', 'source-01', 470000, ?, 'SUPERSEDED', '2026-12-25T02:00:00.000Z')
    `,
    ).run(TOMORROW_18_ISO, TOMORROW_18_ISO);

    const all = runSellerTool(db, 'seller-01', 'list_quotes', {}, { nowMs: NOW_MS });
    assert.equal(all.items.length, 3);
    assert.equal(all.toolCalls[0].name, 'list_quotes');
    assert.deepEqual(
      all.items.map((item) => [item.code, item.status, item.statusLabel]),
      [
        ['QTE-001', 'ACTIVE', '有效中'],
        ['QTE-003', 'SUPERSEDED', '已替代'],
        ['QTE-002', 'EXPIRED', '已过期'],
      ],
    );
    assert.equal(all.items[0].kind, 'quote');
    assert.equal(all.items[0].href, '/?page=seller-quotes');
    assertNoBuyerLeak(all);

    const activeOnly = runSellerTool(
      db,
      'seller-01',
      'list_quotes',
      { status: 'ACTIVE', keyword: '启海' },
      { nowMs: NOW_MS },
    );
    assert.equal(activeOnly.items.length, 1);
    assert.equal(activeOnly.items[0].code, 'QTE-001');
    assertNoBuyerLeak(activeOnly);
  } finally {
    db.close();
  }
});

test('list_source_sites and list_routes filter accurately and uphold strict buyer privacy boundary', () => {
  const db = openClassroomDatabase(':memory:');
  try {
    const allSources = runSellerTool(db, 'seller-01', 'list_source_sites', {}, { nowMs: NOW_MS });
    assert.equal(allSources.items.length, 8);
    assert.equal(allSources.items[0].kind, 'source');
    assert.equal(allSources.items[0].href, '/?page=source-detail&id=source-01');
    assertNoBuyerLeak(allSources);

    const disabledSources = runSellerTool(
      db,
      'seller-01',
      'list_source_sites',
      { status: 'DISABLED', keyword: '江阴' },
      { nowMs: NOW_MS },
    );
    assert.equal(disabledSources.items.length, 1);
    assert.equal(disabledSources.items[0].id, 'source-08');
    assert.equal(disabledSources.items[0].statusLabel, '已停用');
    assertNoBuyerLeak(disabledSources);

    const allRoutes = runSellerTool(db, 'seller-01', 'list_routes', {}, { nowMs: NOW_MS });
    assert.equal(allRoutes.items.length, 8);
    assert.equal(allRoutes.items[0].kind, 'route');
    assert.equal(allRoutes.items[0].href, '/?page=route-detail&id=route-01');
    assert.ok(allRoutes.items[0].value.includes('200.00'));
    assertNoBuyerLeak(allRoutes);

    const zhejiangRoutes = runSellerTool(
      db,
      'seller-01',
      'list_routes',
      { keyword: '浙江' },
      { nowMs: NOW_MS },
    );
    assert.equal(zhejiangRoutes.items.length, 4);
    assert.ok(zhejiangRoutes.items.every((item) => item.subtitle.includes('浙江省')));
    assertNoBuyerLeak(zhejiangRoutes);
  } finally {
    db.close();
  }
});

function ensureOrdersTable(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      order_no TEXT NOT NULL UNIQUE,
      buyer_id TEXT NOT NULL REFERENCES buyers(id),
      seller_id TEXT NOT NULL REFERENCES sellers(id),
      account_id TEXT NOT NULL REFERENCES accounts(id),
      contract_id TEXT NOT NULL REFERENCES contracts(id),
      quote_id TEXT NOT NULL REFERENCES quotes(id),
      source_site_id TEXT NOT NULL REFERENCES source_sites(id),
      delivery_address_id TEXT NOT NULL REFERENCES delivery_addresses(id),
      route_id TEXT NOT NULL REFERENCES routes(id),
      settlement_basis TEXT,
      ex_factory_fen_per_ton INTEGER NOT NULL CHECK (ex_factory_fen_per_ton > 0),
      freight_fen_per_ton INTEGER NOT NULL CHECK (freight_fen_per_ton >= 0),
      delivered_fen_per_ton INTEGER NOT NULL CHECK (delivered_fen_per_ton = ex_factory_fen_per_ton + freight_fen_per_ton),
      planned_tons_hundredths INTEGER NOT NULL CHECK (planned_tons_hundredths BETWEEN 10 AND 50000),
      estimated_fen INTEGER NOT NULL CHECK (estimated_fen > 0),
      frozen_fen INTEGER NOT NULL CHECK (frozen_fen >= 0),
      required_arrival_at TEXT NOT NULL,
      status TEXT NOT NULL CHECK (
        status IN (
          'PENDING_ACCEPTANCE',
          'ACCEPTED',
          'IN_FULFILLMENT',
          'PENDING_BUYER_CONFIRM',
          'PENDING_SELLER_CONFIRM',
          'COMPLETED',
          'CANCELLED'
        )
      ),
      idempotency_key TEXT,
      created_by TEXT NOT NULL REFERENCES identities(id),
      created_at TEXT NOT NULL
    );
  `);
}

test('list_orders handles pre-v6 missing table, empty state, real orders, seller isolation, and query_only read safety', () => {
  const db = openClassroomDatabase(':memory:');
  try {
    // 1. Pre-v6 defensive guard (orders table absent)
    db.exec('DROP TABLE IF EXISTS orders');
    db.exec('PRAGMA query_only = ON');
    const preV6 = runSellerTool(db, 'seller-01', 'list_orders', {}, { nowMs: NOW_MS });
    assert.equal(
      preV6.reply,
      '当前暂无归属本卖家的采购订单。买家选价下单后可在此查看订单号、状态与预计货款。',
    );
    assert.deepEqual(preV6.toolCalls, [
      { name: 'list_orders', arguments: {}, summary: '共查到 0 笔订单' },
    ]);
    assert.deepEqual(preV6.actions, [
      { type: 'navigate', label: '查看订单履约页', href: '/?page=seller-orders' },
    ]);
    assert.deepEqual(preV6.drafts, []);
    assert.deepEqual(preV6.items, []);
    assert.deepEqual(preV6.recommendations, []);

    // 2. Empty orders table
    db.exec('PRAGMA query_only = OFF');
    ensureOrdersTable(db);
    db.exec('PRAGMA query_only = ON');

    const empty = runSellerTool(db, 'seller-01', 'list_orders', {}, { nowMs: NOW_MS });
    assert.equal(
      empty.reply,
      '当前暂无归属本卖家的采购订单。买家选价下单后可在此查看订单号、状态与预计货款。',
    );
    assert.deepEqual(empty.items, []);
    assert.deepEqual(empty.toolCalls, [
      { name: 'list_orders', arguments: {}, summary: '共查到 0 笔订单' },
    ]);

    // 3. Populate real orders for seller-01 and seller-other
    db.exec('PRAGMA query_only = OFF');
    db.exec(`
      INSERT INTO sellers (id, name) VALUES ('seller-other', '其他课堂卖家');
      INSERT INTO buyers (id, name, status) VALUES ('buyer-other', '其他课堂买家', 'APPROVED');
      INSERT INTO accounts (id, buyer_id, status, total_fen, reserved_fen)
      VALUES ('account-other', 'buyer-other', 'ACTIVE', 20000000, 9760000);
      INSERT INTO contracts (id, buyer_id, seller_id, status, expires_at, settlement_basis)
      VALUES ('contract-other', 'buyer-other', 'seller-other', 'ACTIVE', '2099-12-31', 'LOADED_WEIGHT');
      INSERT INTO source_sites (id, seller_id, code, name, address, kind, province, city, district, status, updated_at)
      VALUES ('source-other', 'seller-other', 'SRC-OT-001', '他方接收站', '虚构路 9 号', 'RECEIVING_TERMINAL', '江苏省', '南通市', '如东县', 'ENABLED', '2026-12-12T00:00:00Z');
      INSERT INTO delivery_addresses (id, buyer_id, code, name, address, province, city, district, status, updated_at)
      VALUES ('address-other', 'buyer-other', 'DST-OT-001', '他方收货站', '虚构路 10 号', '江苏省', '苏州市', '太仓市', 'APPROVED', '2026-12-12T00:00:00Z');
      INSERT INTO routes (id, code, source_site_id, delivery_address_id, freight_fen_per_ton, status, updated_at)
      VALUES ('route-other', 'RTE-OT-01', 'source-other', 'address-other', 18000, 'ENABLED', '2026-12-12T00:00:00Z');
      INSERT INTO quotes (id, code, seller_id, source_site_id, ex_factory_fen_per_ton, valid_until, status, created_at)
      VALUES
        ('q-ord-1', 'QTE-101', 'seller-01', 'source-01', 480000, '2026-12-27T10:00:00.000Z', 'ACTIVE', '2026-12-26T00:00:00.000Z'),
        ('q-ord-2', 'QTE-102', 'seller-01', 'source-02', 465000, '2026-12-27T10:00:00.000Z', 'ACTIVE', '2026-12-26T00:10:00.000Z'),
        ('q-ord-other', 'QTE-901', 'seller-other', 'source-other', 470000, '2026-12-27T10:00:00.000Z', 'ACTIVE', '2026-12-26T00:20:00.000Z');

      INSERT INTO orders (
        id, order_no, buyer_id, seller_id, account_id, contract_id, quote_id,
        source_site_id, delivery_address_id, route_id, settlement_basis,
        ex_factory_fen_per_ton, freight_fen_per_ton, delivered_fen_per_ton,
        planned_tons_hundredths, estimated_fen, frozen_fen,
        required_arrival_at, status, idempotency_key, created_by, created_at
      )
      VALUES
        (
          'order-1', 'ORD-001', 'buyer-01', 'seller-01', 'account-01', 'contract-01', 'q-ord-2',
          'source-02', 'address-02', 'route-02', 'LOADED_WEIGHT',
          465000, 12000, 477000, 1850, 8824500, 8824500,
          '2026-12-27T08:00:00.000Z', 'ACCEPTED', 'key-1', 'user-buyer', '2026-12-26T01:00:00.000Z'
        ),
        (
          'order-2', 'ORD-002', 'buyer-01', 'seller-01', 'account-01', 'contract-01', 'q-ord-1',
          'source-01', 'address-01', 'route-01', 'LOADED_WEIGHT',
          480000, 20000, 500000, 2000, 10000000, 10000000,
          '2026-12-27T10:00:00.000Z', 'PENDING_ACCEPTANCE', 'key-2', 'user-buyer', '2026-12-26T01:30:00.000Z'
        ),
        (
          'order-other', 'ORD-003', 'buyer-other', 'seller-other', 'account-other', 'contract-other', 'q-ord-other',
          'source-other', 'address-other', 'route-other', 'LOADED_WEIGHT',
          470000, 18000, 488000, 2000, 9760000, 9760000,
          '2026-12-27T11:00:00.000Z', 'PENDING_ACCEPTANCE', 'key-3', 'user-buyer', '2026-12-26T01:45:00.000Z'
        );
    `);

    // Strictly enforce read-only execution
    db.exec('PRAGMA query_only = ON');

    const seller1 = runSellerTool(db, 'seller-01', 'list_orders', {}, { nowMs: NOW_MS });
    assert.deepEqual(seller1.toolCalls, [
      { name: 'list_orders', arguments: {}, summary: '共查到 2 笔订单' },
    ]);
    assert.deepEqual(seller1.actions, [
      { type: 'navigate', label: '查看订单履约页', href: '/?page=seller-orders' },
    ]);
    assert.deepEqual(seller1.drafts, []);
    assert.deepEqual(seller1.recommendations, []);
    assert.match(seller1.reply, /2 笔/);
    assert.match(seller1.reply, /待接单 1 笔/);
    assert.match(seller1.reply, /ORD-002/);
    assert.deepEqual(seller1.items, [
      {
        kind: 'order',
        id: 'order-2',
        code: 'ORD-002',
        title: '启海课堂 LNG 接收站 → 太仓课堂收货站',
        subtitle: '课堂买家 A · 20 吨 · 到站价 5,000.00 元/吨',
        value: '预计 100,000.00 元',
        status: 'PENDING_ACCEPTANCE',
        statusLabel: '待接单',
        href: '/?page=seller-orders',
      },
      {
        kind: 'order',
        id: 'order-1',
        code: 'ORD-001',
        title: '澄港课堂 LNG 配送库 → 锡山课堂收货站',
        subtitle: '课堂买家 A · 18.5 吨 · 到站价 4,770.00 元/吨',
        value: '预计 88,245.00 元',
        status: 'ACCEPTED',
        statusLabel: '已接单',
        href: '/?page=seller-orders',
      },
    ]);

    // Cross-seller isolation: seller-other only sees ORD-003
    const sellerOther = runSellerTool(db, 'seller-other', 'list_orders', {}, { nowMs: NOW_MS });
    assert.equal(sellerOther.items.length, 1);
    assert.equal(sellerOther.items[0].code, 'ORD-003');
    assert.equal(sellerOther.items[0].statusLabel, '待接单');
  } finally {
    db.close();
  }
});

function seedFulfillmentScenario(db) {
  db.exec(`
    INSERT INTO sellers (id, name) VALUES ('seller-other', '其他课堂卖家');
    INSERT INTO buyers (id, name, status) VALUES ('buyer-other', '其他课堂买家', 'APPROVED');
    INSERT INTO accounts (id, buyer_id, status, total_fen, reserved_fen)
    VALUES ('account-other', 'buyer-other', 'ACTIVE', 20000000, 9760000);
    INSERT INTO contracts (id, buyer_id, seller_id, status, expires_at, settlement_basis)
    VALUES ('contract-other', 'buyer-other', 'seller-other', 'ACTIVE', '2099-12-31', 'LOADED_WEIGHT');
    INSERT INTO source_sites (id, seller_id, code, name, address, kind, province, city, district, status, updated_at)
    VALUES ('source-other', 'seller-other', 'SRC-OT-001', '他方接收站', '虚构路 9 号', 'RECEIVING_TERMINAL', '江苏省', '南通市', '如东县', 'ENABLED', '2026-12-12T00:00:00Z');
    INSERT INTO delivery_addresses (id, buyer_id, code, name, address, province, city, district, status, updated_at)
    VALUES ('address-other', 'buyer-other', 'DST-OT-001', '他方收货站', '虚构路 10 号', '江苏省', '苏州市', '太仓市', 'APPROVED', '2026-12-12T00:00:00Z');
    INSERT INTO routes (id, code, source_site_id, delivery_address_id, freight_fen_per_ton, status, updated_at)
    VALUES ('route-other', 'RTE-OT-01', 'source-other', 'address-other', 18000, 'ENABLED', '2026-12-12T00:00:00Z');
    INSERT INTO quotes (id, code, seller_id, source_site_id, ex_factory_fen_per_ton, valid_until, status, created_at)
    VALUES
      ('q-f-1', 'QTE-201', 'seller-01', 'source-01', 480000, '2026-12-27T10:00:00.000Z', 'ACTIVE', '2026-12-26T00:00:00.000Z'),
      ('q-f-2', 'QTE-202', 'seller-01', 'source-02', 465000, '2026-12-27T10:00:00.000Z', 'ACTIVE', '2026-12-26T00:05:00.000Z'),
      ('q-f-other', 'QTE-299', 'seller-other', 'source-other', 470000, '2026-12-27T10:00:00.000Z', 'ACTIVE', '2026-12-26T00:10:00.000Z');

    INSERT INTO orders (
      id, order_no, buyer_id, seller_id, account_id, contract_id, quote_id,
      source_site_id, delivery_address_id, route_id, settlement_basis,
      ex_factory_fen_per_ton, freight_fen_per_ton, delivered_fen_per_ton,
      planned_tons_hundredths, estimated_fen, frozen_fen,
      required_arrival_at, status, idempotency_key, created_by, created_at,
      accepted_at, started_at, fulfilled_at,
      loaded_tons_hundredths, unloaded_tons_hundredths,
      settlement_tons_hundredths, settlement_fen,
      loading_voucher_no, unloading_voucher_no,
      vehicle_plate, seal_no, fulfillment_note
    )
    VALUES
      (
        'order-pending', 'ORD-001', 'buyer-01', 'seller-01', 'account-01', 'contract-01', 'q-f-1',
        'source-01', 'address-01', 'route-01', 'LOADED_WEIGHT',
        480000, 20000, 500000, 2000, 10000000, 10000000,
        '2026-12-27T10:00:00.000Z', 'PENDING_ACCEPTANCE', 'f-k1', 'user-buyer', '2026-12-26T01:00:00.000Z',
        NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL
      ),
      (
        'order-accepted', 'ORD-002', 'buyer-01', 'seller-01', 'account-01', 'contract-01', 'q-f-2',
        'source-02', 'address-02', 'route-02', 'LOADED_WEIGHT',
        465000, 12000, 477000, 1850, 8824500, 8824500,
        '2026-12-27T10:00:00.000Z', 'ACCEPTED', 'f-k2', 'user-buyer', '2026-12-26T01:10:00.000Z',
        '2026-12-26T01:12:00.000Z', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL
      ),
      (
        'order-fulfilling', 'ORD-003', 'buyer-01', 'seller-01', 'account-01', 'contract-01', 'q-f-1',
        'source-01', 'address-01', 'route-01', 'LOADED_WEIGHT',
        480000, 20000, 500000, 2000, 10000000, 10000000,
        '2026-12-27T10:00:00.000Z', 'IN_FULFILLMENT', 'f-k3', 'user-buyer', '2026-12-26T01:20:00.000Z',
        '2026-12-26T01:21:00.000Z', '2026-12-26T01:25:00.000Z', NULL,
        NULL, NULL, NULL, NULL, NULL, NULL, '沪A88201', 'SL-100', NULL
      ),
      (
        'order-buyer-confirm', 'ORD-004', 'buyer-01', 'seller-01', 'account-01', 'contract-01', 'q-f-2',
        'source-02', 'address-02', 'route-02', 'UNLOADED_WEIGHT',
        465000, 12000, 477000, 2000, 9540000, 9540000,
        '2026-12-27T10:00:00.000Z', 'PENDING_BUYER_CONFIRM', 'f-k4', 'user-buyer', '2026-12-26T01:30:00.000Z',
        '2026-12-26T01:31:00.000Z', '2026-12-26T01:35:00.000Z', '2026-12-26T02:00:00.000Z',
        2010, 1995, 1995, 9516150, 'LD-004', 'UL-004', '苏E88888', 'SL-204', '原备注'
      ),
      (
        'order-seller-confirm', 'ORD-005', 'buyer-01', 'seller-01', 'account-01', 'contract-01', 'q-f-1',
        'source-01', 'address-01', 'route-01', 'LOADED_WEIGHT',
        480000, 20000, 500000, 2000, 10000000, 10000000,
        '2026-12-27T10:00:00.000Z', 'PENDING_SELLER_CONFIRM', 'f-k5', 'user-buyer', '2026-12-26T01:40:00.000Z',
        '2026-12-26T01:41:00.000Z', '2026-12-26T01:45:00.000Z', '2026-12-26T02:10:00.000Z',
        2000, 1990, 2000, 10000000, 'LD-005', 'UL-005', '沪B11111', 'SL-205', NULL
      ),
      (
        'order-other-fulfill', 'ORD-901', 'buyer-other', 'seller-other', 'account-other', 'contract-other', 'q-f-other',
        'source-other', 'address-other', 'route-other', 'LOADED_WEIGHT',
        470000, 18000, 488000, 2000, 9760000, 9760000,
        '2026-12-27T11:00:00.000Z', 'IN_FULFILLMENT', 'f-k9', 'user-buyer', '2026-12-26T01:50:00.000Z',
        '2026-12-26T01:51:00.000Z', '2026-12-26T01:55:00.000Z', NULL,
        NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL
      );
  `);
}

test('draft_fulfillment creates POST draft, warns on missing/diff/exceed-frozen, and supports screenshot preset under query_only', () => {
  const db = openClassroomDatabase(':memory:');
  try {
    seedFulfillmentScenario(db);
    db.exec('PRAGMA query_only = ON');

    // 1. Auto-matches unique IN_FULFILLMENT order ORD-003, computes exact BigInt settlement & warnings
    const full = runSellerTool(
      db,
      'seller-01',
      'draft_fulfillment',
      {
        loadedTons: 21.5,
        unloadedTons: 20.1,
        loadingVoucherNo: 'LD-003',
        unloadingVoucherNo: 'UL-003',
        fulfillmentNote: '夜班交接',
      },
      { nowMs: NOW_MS },
    );

    assert.equal(full.fulfillmentDrafts.length, 1);
    const draft = full.fulfillmentDrafts[0];
    assert.deepEqual(draft, {
      orderId: 'order-fulfilling',
      orderNo: 'ORD-003',
      status: 'IN_FULFILLMENT',
      buyerName: '课堂买家 A',
      sourceSiteName: '启海课堂 LNG 接收站',
      deliveryAddressName: '太仓课堂收货站',
      mode: 'create',
      method: 'POST',
      endpoint: '/api/orders/order-fulfilling/fulfill',
      settlementBasis: 'LOADED_WEIGHT',
      deliveredFenPerTon: 500_000,
      plannedTons: 20,
      frozenFen: 10_000_000,
      loadedTons: 21.5,
      unloadedTons: 20.1,
      loadingVoucherNo: 'LD-003',
      unloadingVoucherNo: 'UL-003',
      vehiclePlate: '沪A88201',
      sealNo: 'SL-100',
      fulfillmentNote: '夜班交接',
      settlementTons: 21.5,
      settlementFen: 10_750_000,
      submittable: true,
      warnings: [
        { level: 'warning', message: '装卸吨差达 1.4 吨（超过 1 吨），请核对过磅单净重。' },
        {
          level: 'warning',
          message:
            '预计结算货款（107,500.00 元）高于当前冻结金额（100,000.00 元），请提醒买家留意补扣差额。',
        },
      ],
    });

    // 2. Partial input still submittable=true with missing-fields warning and plannedTons prefill
    const partial = runSellerTool(
      db,
      'seller-01',
      'draft_fulfillment',
      { orderRef: 'ord-003', loadingVoucherNo: 'LD-003' },
      { nowMs: NOW_MS },
    );
    const partialDraft = partial.fulfillmentDrafts[0];
    assert.equal(partialDraft.submittable, true);
    assert.equal(partialDraft.loadedTons, 20);
    assert.equal(partialDraft.unloadedTons, null);
    assert.equal(partialDraft.unloadingVoucherNo, '');
    assert.ok(partialDraft.warnings.some((w) => w.level === 'info' && w.message.includes('预填')));
    assert.ok(
      partialDraft.warnings.some((w) => w.level === 'warning' && w.message.includes('补全缺失项')),
    );

    // 3. Screenshot attachment without explicit fields returns preset draft + notice
    const preset = runSellerTool(
      db,
      'seller-01',
      'draft_fulfillment',
      { hasAttachment: true, attachment: { name: 'weigh.png', mimeType: 'image/png', size: 1000 } },
      { nowMs: NOW_MS },
    );
    assert.match(preset.notice, /本地预设/);
    assert.equal(preset.fulfillmentDrafts[0].loadedTons, 20);
    assert.equal(preset.fulfillmentDrafts[0].unloadedTons, 19.9);
    assert.equal(preset.fulfillmentDrafts[0].loadingVoucherNo, 'LD-PRESET-01');
    assert.equal(preset.fulfillmentDrafts[0].unloadingVoucherNo, 'UL-PRESET-01');
  } finally {
    db.close();
  }
});

test('draft_fulfillment edits PENDING_BUYER_CONFIRM by merging existing fields and blocks invalid states/contracts/foreign orders', () => {
  const db = openClassroomDatabase(':memory:');
  try {
    seedFulfillmentScenario(db);
    db.exec('PRAGMA query_only = ON');

    // 1. Partial edit on PENDING_BUYER_CONFIRM merges existing loadedTons/vouchers/plate/seal/note
    const editRes = runSellerTool(
      db,
      'seller-01',
      'draft_fulfillment',
      { orderRef: 'ORD-004', unloadedTons: 19.85 },
      { nowMs: NOW_MS },
    );
    assert.equal(editRes.fulfillmentDrafts.length, 1);
    const editDraft = editRes.fulfillmentDrafts[0];
    assert.equal(editDraft.mode, 'edit');
    assert.equal(editDraft.method, 'PUT');
    assert.equal(editDraft.endpoint, '/api/orders/order-buyer-confirm/fulfill');
    assert.equal(editDraft.loadedTons, 20.1);
    assert.equal(editDraft.unloadedTons, 19.85);
    assert.equal(editDraft.loadingVoucherNo, 'LD-004');
    assert.equal(editDraft.unloadingVoucherNo, 'UL-004');
    assert.equal(editDraft.vehiclePlate, '苏E88888');
    assert.equal(editDraft.sealNo, 'SL-204');
    assert.equal(editDraft.fulfillmentNote, '原备注');
    assert.equal(editDraft.settlementTons, 19.85);
    assert.equal(editDraft.settlementFen, 9_468_450);
    assert.equal(editDraft.submittable, true);
    assert.ok(
      editDraft.warnings.some((w) => w.level === 'info' && w.message.includes('基于已提交凭证')),
    );

    // 2. Blocked statuses: PENDING_ACCEPTANCE & PENDING_SELLER_CONFIRM
    const pendingBlocked = runSellerTool(
      db,
      'seller-01',
      'draft_fulfillment',
      { orderRef: 'ORD-001', loadedTons: 20, unloadedTons: 19.9 },
      { nowMs: NOW_MS },
    );
    assert.equal(pendingBlocked.fulfillmentDrafts[0].mode, 'blocked');
    assert.equal(pendingBlocked.fulfillmentDrafts[0].method, null);
    assert.equal(pendingBlocked.fulfillmentDrafts[0].endpoint, null);
    assert.equal(pendingBlocked.fulfillmentDrafts[0].submittable, false);
    assert.equal(pendingBlocked.fulfillmentDrafts[0].warnings[0].level, 'error');

    const sellerConfirmBlocked = runSellerTool(
      db,
      'seller-01',
      'draft_fulfillment',
      { orderRef: 'ORD-005', unloadedTons: 19.8 },
      { nowMs: NOW_MS },
    );
    assert.equal(sellerConfirmBlocked.fulfillmentDrafts[0].mode, 'blocked');
    assert.equal(sellerConfirmBlocked.fulfillmentDrafts[0].submittable, false);
    assert.match(sellerConfirmBlocked.fulfillmentDrafts[0].warnings[0].message, /买家已完成确认/);

    // 3. Foreign seller order is never matched
    const foreignRes = runSellerTool(
      db,
      'seller-01',
      'draft_fulfillment',
      { orderRef: 'ORD-901', loadedTons: 20 },
      { nowMs: NOW_MS },
    );
    assert.deepEqual(foreignRes.fulfillmentDrafts, []);
    assert.match(foreignRes.reply, /未找到/);

    // 4. Missing settlementBasis blocks submission
    db.exec('PRAGMA query_only = OFF');
    db.prepare(`UPDATE orders SET settlement_basis = NULL WHERE id = 'order-fulfilling'`).run();
    db.exec('PRAGMA query_only = ON');

    const noBasis = runSellerTool(
      db,
      'seller-01',
      'draft_fulfillment',
      {
        orderRef: 'ORD-003',
        loadedTons: 20,
        unloadedTons: 19.9,
        loadingVoucherNo: 'LD-1',
        unloadingVoucherNo: 'UL-1',
      },
      { nowMs: NOW_MS },
    );
    assert.equal(noBasis.fulfillmentDrafts[0].submittable, false);
    assert.ok(
      noBasis.fulfillmentDrafts[0].warnings.some(
        (w) => w.level === 'error' && w.message.includes('结算口径'),
      ),
    );
  } finally {
    db.close();
  }
});

test('prepare_order_action handles accept/start confirmation cards, cross-step blocks, and isolation under query_only', () => {
  const db = openClassroomDatabase(':memory:');
  try {
    seedFulfillmentScenario(db);
    db.exec('PRAGMA query_only = ON');

    // 1. Accept unique PENDING_ACCEPTANCE order (ORD-001)
    const acceptRes = runSellerTool(
      db,
      'seller-01',
      'prepare_order_action',
      { action: 'accept' },
      { nowMs: NOW_MS },
    );
    assert.equal(acceptRes.orderActions.length, 1);
    assert.deepEqual(acceptRes.orderActions[0], {
      orderId: 'order-pending',
      orderNo: 'ORD-001',
      action: 'accept',
      label: '确认接单',
      method: 'POST',
      endpoint: '/api/orders/order-pending/accept',
      status: 'PENDING_ACCEPTANCE',
      buyerName: '课堂买家 A',
      sourceSiteName: '启海课堂 LNG 接收站',
      deliveryAddressName: '太仓课堂收货站',
      plannedTons: 20,
      deliveredFenPerTon: 500_000,
      estimatedFen: 10_000_000,
      vehiclePlate: '',
      sealNo: '',
      executable: true,
      warnings: [],
    });

    // 2. Start unique ACCEPTED order (ORD-002) with vehiclePlate and sealNo
    const startRes = runSellerTool(
      db,
      'seller-01',
      'prepare_order_action',
      { action: 'start', vehiclePlate: '沪A88201', sealNo: 'SL-88' },
      { nowMs: NOW_MS },
    );
    assert.equal(startRes.orderActions.length, 1);
    assert.equal(startRes.orderActions[0].orderNo, 'ORD-002');
    assert.equal(startRes.orderActions[0].label, '确认开始配送');
    assert.equal(startRes.orderActions[0].endpoint, '/api/orders/order-accepted/start');
    assert.equal(startRes.orderActions[0].vehiclePlate, '沪A88201');
    assert.equal(startRes.orderActions[0].sealNo, 'SL-88');
    assert.equal(startRes.orderActions[0].executable, true);

    // 3. Cross-step block: start on PENDING_ACCEPTANCE -> executable=false
    const skipAccept = runSellerTool(
      db,
      'seller-01',
      'prepare_order_action',
      { action: 'start', orderRef: 'ORD-001' },
      { nowMs: NOW_MS },
    );
    assert.equal(skipAccept.orderActions[0].executable, false);
    assert.equal(skipAccept.orderActions[0].warnings[0].level, 'error');
    assert.match(skipAccept.orderActions[0].warnings[0].message, /先完成接单/);

    // 4. Repeat accept on IN_FULFILLMENT -> executable=false
    const repeatAccept = runSellerTool(
      db,
      'seller-01',
      'prepare_order_action',
      { action: 'accept', orderRef: 'ORD-003' },
      { nowMs: NOW_MS },
    );
    assert.equal(repeatAccept.orderActions[0].executable, false);
    assert.match(repeatAccept.orderActions[0].warnings[0].message, /无需重复/);

    // 5. Foreign orderRef is rejected
    const foreignAction = runSellerTool(
      db,
      'seller-01',
      'prepare_order_action',
      { action: 'accept', orderRef: 'ORD-901' },
      { nowMs: NOW_MS },
    );
    assert.deepEqual(foreignAction.orderActions, []);
    assert.match(foreignAction.reply, /未找到/);
  } finally {
    db.close();
  }
});
