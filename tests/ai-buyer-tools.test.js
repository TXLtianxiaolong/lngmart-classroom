import assert from 'node:assert/strict';
import { test } from 'node:test';

import { estimateTotalFen, runBuyerTool } from '../server/ai/buyer-tools.js';
import { openClassroomDatabase } from '../server/database.js';

const NOW_MS = Date.parse('2026-12-26T04:00:00.000Z');
const FUTURE_ISO = '2026-12-27T10:00:00.000Z';
const PAST_ISO = '2026-12-26T02:00:00.000Z';
const CREATED_ISO = '2026-12-26T03:00:00.000Z';

function insertQuote(
  db,
  {
    id,
    code,
    sellerId = 'seller-01',
    sourceSiteId,
    exFactoryFenPerTon,
    validUntil = FUTURE_ISO,
    status = 'ACTIVE',
    createdAt = CREATED_ISO,
  },
) {
  db.prepare(
    `
    INSERT INTO quotes (
      id, code, seller_id, source_site_id, ex_factory_fen_per_ton,
      valid_until, status, created_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `,
  ).run(id, code, sellerId, sourceSiteId, exFactoryFenPerTon, validUntil, status, createdAt);
}

test('estimateTotalFen computes exact integer-fen totals without floating-point drift', () => {
  assert.equal(estimateTotalFen(500_000, 20), 10_000_000);
  assert.equal(estimateTotalFen(480_500, 19.35), 9_297_675);
  assert.equal(estimateTotalFen(477_000, 18.5), 8_824_500);
  assert.equal(estimateTotalFen(333, 0.1), 33);
  assert.equal(estimateTotalFen(335, 0.1), 34);
});

test('query_buyer_quotes calculates delivered price, exact 20-ton total, shortfall, and select_station actions', () => {
  const db = openClassroomDatabase(':memory:');
  try {
    // source-01 -> address-01 (route-01 freight 20_000): 480_000 + 20_000 = 500_000
    insertQuote(db, {
      id: 'quote-01',
      code: 'QTE-001',
      sourceSiteId: 'source-01',
      exFactoryFenPerTon: 480_000,
    });

    // With default 0 balance -> shortfall equals full 10_000_000 fen (100,000.00 元).
    const zeroBalanceResult = runBuyerTool(
      db,
      'buyer-01',
      'query_buyer_quotes',
      { prompt: '太仓站买 20 吨最便宜要备多少钱', tons: 20 },
      { nowMs: NOW_MS },
    );

    assert.equal(zeroBalanceResult.toolCalls.length, 1);
    assert.equal(zeroBalanceResult.toolCalls[0].name, 'query_buyer_quotes');
    assert.deepEqual(zeroBalanceResult.drafts, []);
    assert.deepEqual(zeroBalanceResult.items, []);
    assert.equal(zeroBalanceResult.notice, undefined);
    assert.equal(zeroBalanceResult.recommendations.length, 1);

    const rec = zeroBalanceResult.recommendations[0];
    assert.equal(rec.deliveryAddressId, 'address-01');
    assert.equal(rec.deliveryAddressName, '太仓课堂收货站');
    assert.equal(rec.deliveryAddressCode, 'DST-JS-001');
    assert.equal(rec.quoteId, 'quote-01');
    assert.equal(rec.quoteCode, 'QTE-001');
    assert.equal(rec.sellerName, '课堂卖家 A');
    assert.equal(rec.sourceSiteName, '启海课堂 LNG 接收站');
    assert.equal(rec.routeCode, 'RTE-001');
    assert.equal(rec.exFactoryFenPerTon, 480_000);
    assert.equal(rec.freightFenPerTon, 20_000);
    assert.equal(rec.deliveredFenPerTon, 500_000);
    assert.equal(rec.validUntil, FUTURE_ISO);
    assert.equal(rec.tons, 20);
    assert.equal(rec.estimatedFen, 10_000_000);
    assert.equal(rec.availableFen, 0);
    assert.equal(rec.shortfallFen, 10_000_000);
    assert.equal(rec.quoteCount, 1);

    assert.deepEqual(zeroBalanceResult.actions, [
      {
        type: 'select_station',
        label: '查看太仓课堂收货站报价',
        deliveryAddressId: 'address-01',
      },
    ]);
    assert.match(zeroBalanceResult.reply, /5,000\.00/);
    assert.match(zeroBalanceResult.reply, /100,000\.00/);
    assert.match(zeroBalanceResult.reply, /还需备款/);

    // With partial available balance: total 8_000_000, reserved 2_000_000 => available 6_000_000 => shortfall 4_000_000.
    db.prepare(
      `UPDATE accounts SET total_fen = 8000000, reserved_fen = 2000000 WHERE id = 'account-01'`,
    ).run();
    const partialResult = runBuyerTool(
      db,
      'buyer-01',
      'query_buyer_quotes',
      { prompt: 'DST-JS-001 买 20 吨', tons: 20 },
      { nowMs: NOW_MS },
    );
    assert.equal(partialResult.recommendations[0].availableFen, 6_000_000);
    assert.equal(partialResult.recommendations[0].shortfallFen, 4_000_000);
    assert.match(partialResult.reply, /还需备款 40,000\.00 元/);

    // With sufficient balance: shortfall is 0 and reply states sufficient balance.
    db.prepare(
      `UPDATE accounts SET total_fen = 15000000, reserved_fen = 2000000 WHERE id = 'account-01'`,
    ).run();
    const sufficientResult = runBuyerTool(
      db,
      'buyer-01',
      'query_buyer_quotes',
      { deliveryAddressId: 'address-01', tons: 20 },
      { nowMs: NOW_MS },
    );
    assert.equal(sufficientResult.recommendations[0].availableFen, 13_000_000);
    assert.equal(sufficientResult.recommendations[0].shortfallFen, 0);
    assert.match(sufficientResult.reply, /可用余额充足/);
  } finally {
    db.close();
  }
});

test('query_buyer_quotes filters by station, compares all stations, and sets attachment preset notice', () => {
  const db = openClassroomDatabase(':memory:');
  try {
    // address-01: source-01 (480_000 + 20_000 = 500_000)
    insertQuote(db, {
      id: 'quote-01',
      code: 'QTE-001',
      sourceSiteId: 'source-01',
      exFactoryFenPerTon: 480_000,
    });
    // address-02: source-02 (465_000 + 12_000 = 477_000) & source-03 (470_000 + 15_000 = 485_000)
    insertQuote(db, {
      id: 'quote-02',
      code: 'QTE-002',
      sourceSiteId: 'source-02',
      exFactoryFenPerTon: 465_000,
    });
    insertQuote(db, {
      id: 'quote-03',
      code: 'QTE-003',
      sourceSiteId: 'source-03',
      exFactoryFenPerTon: 470_000,
    });

    // Specific station filter: 锡山 -> only address-02, picks cheapest 477_000 with quoteCount = 2.
    const xishan = runBuyerTool(
      db,
      'buyer-01',
      'query_buyer_quotes',
      { prompt: '锡山站现在报价多少', deliveryAddressId: 'address-01' },
      { nowMs: NOW_MS },
    );
    assert.equal(xishan.recommendations.length, 1);
    assert.equal(xishan.recommendations[0].deliveryAddressId, 'address-02');
    assert.equal(xishan.recommendations[0].deliveredFenPerTon, 477_000);
    assert.equal(xishan.recommendations[0].quoteCount, 2);
    assert.deepEqual(xishan.actions, [
      {
        type: 'select_station',
        label: '查看锡山课堂收货站报价',
        deliveryAddressId: 'address-02',
      },
    ]);

    // Specific station with no quotes: 嘉善 -> empty recommendations, clear message & select_station action.
    const jiashan = runBuyerTool(
      db,
      'buyer-01',
      'query_buyer_quotes',
      { prompt: '嘉善站有报价吗' },
      { nowMs: NOW_MS },
    );
    assert.equal(jiashan.recommendations.length, 0);
    assert.match(jiashan.reply, /暂无有效报价/);
    assert.deepEqual(jiashan.actions, [
      {
        type: 'select_station',
        label: '查看嘉善课堂收货站报价',
        deliveryAddressId: 'address-03',
      },
    ]);

    // Compare all stations even when deliveryAddressId is provided.
    const allStations = runBuyerTool(
      db,
      'buyer-01',
      'query_buyer_quotes',
      {
        prompt: '对比所有收货站买 20 吨最便宜的方案',
        deliveryAddressId: 'address-01',
        hasAttachment: true,
        attachment: { name: 'price.png', mimeType: 'image/png', size: 20480 },
      },
      { nowMs: NOW_MS },
    );
    assert.equal(
      allStations.notice,
      '当前为本地预设解析（未调用外部视觉 API），已结合当前真实有效报价与账户余额生成比价与备款建议。',
    );
    assert.deepEqual(
      allStations.recommendations.map((item) => [item.deliveryAddressId, item.deliveredFenPerTon]),
      [
        ['address-02', 477_000],
        ['address-01', 500_000],
      ],
    );
    // Actions put stations with quotes first (cheapest first), then empty matched stations.
    assert.deepEqual(
      allStations.actions.map((action) => action.deliveryAddressId),
      ['address-02', 'address-01', 'address-03'],
    );
  } finally {
    db.close();
  }
});

test('query_buyer_quotes excludes superseded, revoked, expired quotes, disabled routes, and expired contracts', () => {
  const db = openClassroomDatabase(':memory:');
  try {
    // Superseded quote on source-01 (cheaper, must be excluded)
    insertQuote(db, {
      id: 'quote-sup',
      code: 'QTE-001',
      sourceSiteId: 'source-01',
      exFactoryFenPerTon: 400_000,
      status: 'SUPERSEDED',
    });
    // Revoked quote on source-02 (must be excluded)
    insertQuote(db, {
      id: 'quote-rev',
      code: 'QTE-002',
      sourceSiteId: 'source-02',
      exFactoryFenPerTon: 410_000,
      status: 'REVOKED',
    });
    // Expired quote on source-03 (must be excluded)
    insertQuote(db, {
      id: 'quote-exp',
      code: 'QTE-003',
      sourceSiteId: 'source-03',
      exFactoryFenPerTon: 420_000,
      validUntil: PAST_ISO,
    });
    // Active quote on source-07: route-07 -> address-02 is ENABLED (30_500), route-08 -> address-03 is DISABLED (31_000)
    insertQuote(db, {
      id: 'quote-valid',
      code: 'QTE-004',
      sourceSiteId: 'source-07',
      exFactoryFenPerTon: 450_000,
    });

    const result = runBuyerTool(
      db,
      'buyer-01',
      'query_buyer_quotes',
      { prompt: '查全部站点报价' },
      { nowMs: NOW_MS },
    );
    assert.equal(result.recommendations.length, 1);
    assert.equal(result.recommendations[0].deliveryAddressId, 'address-02');
    assert.equal(result.recommendations[0].quoteId, 'quote-valid');
    assert.equal(result.recommendations[0].deliveredFenPerTon, 480_500);

    // Expire contract-01 -> recommendations empty and reply notes contract is not active.
    db.prepare(`UPDATE contracts SET expires_at = '2026-12-25' WHERE id = 'contract-01'`).run();
    const expiredContract = runBuyerTool(
      db,
      'buyer-01',
      'query_buyer_quotes',
      { prompt: '查全部站点报价' },
      { nowMs: NOW_MS },
    );
    assert.equal(expiredContract.recommendations.length, 0);
    assert.match(expiredContract.reply, /合同未处于生效状态/);
    assert.match(expiredContract.reply, /已过期/);
  } finally {
    db.close();
  }
});

test('get_buyer_profile and list_delivery_addresses return accurate buyer-scoped read-only data', () => {
  const db = openClassroomDatabase(':memory:');
  try {
    db.exec(`
      UPDATE accounts SET total_fen = 12345600, reserved_fen = 2000000 WHERE id = 'account-01';
      INSERT INTO buyers (id, name, status) VALUES ('buyer-02', '另一课堂买家', 'APPROVED');
      INSERT INTO delivery_addresses (id, buyer_id, code, name, address, province, city, district, status, updated_at)
      VALUES
        ('address-other', 'buyer-02', 'DST-OT-001', '他方收货站', '虚构路 1 号', '江苏省', '苏州市', '太仓市', 'APPROVED', '2026-12-12T00:00:00Z'),
        ('address-pending', 'buyer-01', 'DST-JS-099', '待审收货站', '虚构路 2 号', '江苏省', '苏州市', '太仓市', 'PENDING', '2026-12-12T00:00:00Z');
    `);

    const profile = runBuyerTool(db, 'buyer-01', 'get_buyer_profile', {}, { nowMs: NOW_MS });
    assert.equal(profile.toolCalls[0].name, 'get_buyer_profile');
    assert.deepEqual(profile.actions, [
      { type: 'navigate', label: '打开买家资料页', href: '/buyer/' },
    ]);
    assert.match(profile.reply, /已审核/);
    assert.match(profile.reply, /按装结算/);
    assert.match(profile.reply, /103,456\.00/);

    const contractItem = profile.items.find((item) => item.kind === 'contract');
    assert.equal(contractItem.status, 'ACTIVE');
    assert.equal(contractItem.settlementBasis, 'LOADED_WEIGHT');
    assert.equal(contractItem.settlementBasisLabel, '按装结算');
    assert.equal(contractItem.expiresAt, '2099-12-31');

    const accountItem = profile.items.find((item) => item.kind === 'account');
    assert.equal(accountItem.totalFen, 12_345_600);
    assert.equal(accountItem.reservedFen, 2_000_000);
    assert.equal(accountItem.availableFen, 10_345_600);

    // Check UNLOADED_WEIGHT and null settlementBasis labels as well.
    db.prepare(
      `UPDATE contracts SET settlement_basis = 'UNLOADED_WEIGHT' WHERE id = 'contract-01'`,
    ).run();
    const unloaded = runBuyerTool(db, 'buyer-01', 'get_buyer_profile', {}, { nowMs: NOW_MS });
    assert.equal(
      unloaded.items.find((item) => item.kind === 'contract').settlementBasisLabel,
      '按卸结算',
    );

    db.prepare(`UPDATE contracts SET settlement_basis = NULL WHERE id = 'contract-01'`).run();
    const unset = runBuyerTool(db, 'buyer-01', 'get_buyer_profile', {}, { nowMs: NOW_MS });
    assert.equal(
      unset.items.find((item) => item.kind === 'contract').settlementBasisLabel,
      '未约定',
    );

    // list_delivery_addresses returns only buyer-01's APPROVED addresses (excludes buyer-02 & PENDING).
    const addresses = runBuyerTool(
      db,
      'buyer-01',
      'list_delivery_addresses',
      {},
      { nowMs: NOW_MS },
    );
    assert.equal(addresses.toolCalls[0].name, 'list_delivery_addresses');
    assert.deepEqual(
      addresses.items.map((item) => ({
        kind: item.kind,
        id: item.id,
        code: item.code,
        title: item.title,
        statusLabel: item.statusLabel,
        href: item.href,
      })),
      [
        {
          kind: 'address',
          id: 'address-01',
          code: 'DST-JS-001',
          title: '太仓课堂收货站',
          statusLabel: '可用',
          href: '/buyer/?page=address-detail&id=address-01',
        },
        {
          kind: 'address',
          id: 'address-02',
          code: 'DST-JS-002',
          title: '锡山课堂收货站',
          statusLabel: '可用',
          href: '/buyer/?page=address-detail&id=address-02',
        },
        {
          kind: 'address',
          id: 'address-03',
          code: 'DST-ZJ-003',
          title: '嘉善课堂收货站',
          statusLabel: '可用',
          href: '/buyer/?page=address-detail&id=address-03',
        },
      ],
    );
    assert.deepEqual(addresses.actions, [
      { type: 'navigate', label: '前往买家资料管理收货地', href: '/buyer/' },
    ]);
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

test('list_buyer_orders handles empty/pre-v6 state and all buyer tools are strictly read-only', () => {
  const db = openClassroomDatabase(':memory:');
  try {
    insertQuote(db, {
      id: 'quote-01',
      code: 'QTE-001',
      sourceSiteId: 'source-01',
      exFactoryFenPerTon: 480_000,
    });

    // 1. Pre-v6 defensive guard (orders table absent) under query_only
    db.exec('DROP TABLE IF EXISTS orders');
    db.exec('PRAGMA query_only = ON');

    const preV6 = runBuyerTool(db, 'buyer-01', 'list_buyer_orders', {}, { nowMs: NOW_MS });
    assert.equal(preV6.reply, '当前暂无采购订单。可在「采购报价」页选择有效报价后直接提交订单。');
    assert.deepEqual(preV6.toolCalls, [
      { name: 'list_buyer_orders', arguments: {}, summary: '共查到 0 笔订单' },
    ]);
    assert.deepEqual(preV6.drafts, []);
    assert.deepEqual(preV6.items, []);
    assert.deepEqual(preV6.recommendations, []);
    assert.deepEqual(preV6.actions, [
      { type: 'navigate', label: '前往采购报价下单', href: '/buyer/?page=quotes' },
      { type: 'navigate', label: '打开我的订单', href: '/buyer/?page=orders' },
    ]);

    // 2. Empty orders table under query_only
    db.exec('PRAGMA query_only = OFF');
    ensureOrdersTable(db);
    db.exec('PRAGMA query_only = ON');

    const emptyOrders = runBuyerTool(db, 'buyer-01', 'list_buyer_orders', {}, { nowMs: NOW_MS });
    assert.equal(
      emptyOrders.reply,
      '当前暂无采购订单。可在「采购报价」页选择有效报价后直接提交订单。',
    );
    assert.deepEqual(emptyOrders.items, []);
    assert.deepEqual(emptyOrders.toolCalls, [
      { name: 'list_buyer_orders', arguments: {}, summary: '共查到 0 笔订单' },
    ]);

    // Verify all other tools also execute cleanly under PRAGMA query_only = ON.
    const quotes = runBuyerTool(
      db,
      'buyer-01',
      'query_buyer_quotes',
      { prompt: '太仓站买20吨' },
      { nowMs: NOW_MS },
    );
    assert.equal(quotes.recommendations.length, 1);

    const profile = runBuyerTool(db, 'buyer-01', 'get_buyer_profile');
    assert.equal(profile.items.length, 3);

    const addresses = runBuyerTool(
      db,
      'buyer-01',
      'list_delivery_addresses',
      {},
      { nowMs: NOW_MS },
    );
    assert.equal(addresses.items.length, 3);

    const refused = runBuyerTool(db, 'buyer-01', 'unsupported_write', {}, { nowMs: NOW_MS });
    assert.deepEqual(refused.drafts, []);
    assert.match(refused.reply, /不支持发布或修改报价/);
  } finally {
    db.close();
  }
});

test('list_buyer_orders returns real buyer-scoped orders in descending order under query_only', () => {
  const db = openClassroomDatabase(':memory:');
  try {
    ensureOrdersTable(db);
    insertQuote(db, {
      id: 'quote-01',
      code: 'QTE-001',
      sourceSiteId: 'source-01',
      exFactoryFenPerTon: 480_000,
    });
    insertQuote(db, {
      id: 'quote-02',
      code: 'QTE-002',
      sourceSiteId: 'source-02',
      exFactoryFenPerTon: 465_000,
    });

    db.exec(`
      INSERT INTO buyers (id, name, status) VALUES ('buyer-02', '另一课堂买家', 'APPROVED');
      INSERT INTO accounts (id, buyer_id, status, total_fen, reserved_fen)
      VALUES ('account-02', 'buyer-02', 'ACTIVE', 20000000, 9540000);
      INSERT INTO contracts (id, buyer_id, seller_id, status, expires_at, settlement_basis)
      VALUES ('contract-02', 'buyer-02', 'seller-01', 'ACTIVE', '2099-12-31', 'LOADED_WEIGHT');
      INSERT INTO delivery_addresses (id, buyer_id, code, name, address, province, city, district, status, updated_at)
      VALUES ('address-other', 'buyer-02', 'DST-OT-001', '他方收货站', '虚构路 1 号', '江苏省', '苏州市', '太仓市', 'APPROVED', '2026-12-12T00:00:00Z');
      INSERT INTO routes (id, code, source_site_id, delivery_address_id, freight_fen_per_ton, status, updated_at)
      VALUES ('route-other', 'RTE-OT-01', 'source-02', 'address-other', 12000, 'ENABLED', '2026-12-12T00:00:00Z');

      INSERT INTO orders (
        id, order_no, buyer_id, seller_id, account_id, contract_id, quote_id,
        source_site_id, delivery_address_id, route_id, settlement_basis,
        ex_factory_fen_per_ton, freight_fen_per_ton, delivered_fen_per_ton,
        planned_tons_hundredths, estimated_fen, frozen_fen,
        required_arrival_at, status, idempotency_key, created_by, created_at
      )
      VALUES
        (
          'order-b1-1', 'ORD-001', 'buyer-01', 'seller-01', 'account-01', 'contract-01', 'quote-02',
          'source-02', 'address-02', 'route-02', 'LOADED_WEIGHT',
          465000, 12000, 477000, 1850, 8824500, 8824500,
          '2026-12-27T08:00:00.000Z', 'ACCEPTED', 'b1-key-1', 'user-buyer', '2026-12-26T03:10:00.000Z'
        ),
        (
          'order-b1-2', 'ORD-002', 'buyer-01', 'seller-01', 'account-01', 'contract-01', 'quote-01',
          'source-01', 'address-01', 'route-01', 'LOADED_WEIGHT',
          480000, 20000, 500000, 2000, 10000000, 10000000,
          '2026-12-27T10:00:00.000Z', 'PENDING_ACCEPTANCE', 'b1-key-2', 'user-buyer', '2026-12-26T03:20:00.000Z'
        ),
        (
          'order-b2-1', 'ORD-003', 'buyer-02', 'seller-01', 'account-02', 'contract-02', 'quote-02',
          'source-02', 'address-other', 'route-other', 'LOADED_WEIGHT',
          465000, 12000, 477000, 2000, 9540000, 9540000,
          '2026-12-27T11:00:00.000Z', 'PENDING_ACCEPTANCE', 'b2-key-1', 'user-buyer', '2026-12-26T03:30:00.000Z'
        );
    `);

    db.exec('PRAGMA query_only = ON');

    const buyer1 = runBuyerTool(db, 'buyer-01', 'list_buyer_orders', {}, { nowMs: NOW_MS });
    assert.deepEqual(buyer1.toolCalls, [
      { name: 'list_buyer_orders', arguments: {}, summary: '共查到 2 笔订单' },
    ]);
    assert.deepEqual(buyer1.drafts, []);
    assert.deepEqual(buyer1.recommendations, []);
    assert.deepEqual(buyer1.actions, [
      { type: 'navigate', label: '打开我的订单', href: '/buyer/?page=orders' },
      { type: 'navigate', label: '前往采购报价下单', href: '/buyer/?page=quotes' },
    ]);
    assert.match(buyer1.reply, /2 笔/);
    assert.match(buyer1.reply, /188,245\.00/);
    assert.match(buyer1.reply, /ORD-002/);
    assert.match(buyer1.reply, /待接单/);
    assert.deepEqual(buyer1.items, [
      {
        kind: 'order',
        id: 'order-b1-2',
        code: 'ORD-002',
        title: '启海课堂 LNG 接收站 → 太仓课堂收货站',
        subtitle: '20 吨 · 到站价 5,000.00 元/吨 · 已冻结 100,000.00 元',
        value: '预计 100,000.00 元',
        status: 'PENDING_ACCEPTANCE',
        statusLabel: '待接单',
        href: '/buyer/?page=orders',
      },
      {
        kind: 'order',
        id: 'order-b1-1',
        code: 'ORD-001',
        title: '澄港课堂 LNG 配送库 → 锡山课堂收货站',
        subtitle: '18.5 吨 · 到站价 4,770.00 元/吨 · 已冻结 88,245.00 元',
        value: '预计 88,245.00 元',
        status: 'ACCEPTED',
        statusLabel: '已接单',
        href: '/buyer/?page=orders',
      },
    ]);

    // Cross-buyer isolation: buyer-02 only sees ORD-003
    const buyer2 = runBuyerTool(db, 'buyer-02', 'list_buyer_orders', {}, { nowMs: NOW_MS });
    assert.equal(buyer2.items.length, 1);
    assert.equal(buyer2.items[0].code, 'ORD-003');
    assert.equal(buyer2.items[0].title, '澄港课堂 LNG 配送库 → 他方收货站');
  } finally {
    db.close();
  }
});

test('query_buyer_quotes falls back safely on foreign deliveryAddressId and handles missing account', () => {
  const db = openClassroomDatabase(':memory:');
  try {
    insertQuote(db, {
      id: 'quote-01',
      code: 'QTE-001',
      sourceSiteId: 'source-01',
      exFactoryFenPerTon: 480_000,
    });
    // Disabled source site quote should never appear.
    insertQuote(db, {
      id: 'quote-disabled-src',
      code: 'QTE-002',
      sourceSiteId: 'source-08',
      exFactoryFenPerTon: 300_000,
    });
    db.prepare(`DELETE FROM accounts WHERE buyer_id = 'buyer-01'`).run();

    const result = runBuyerTool(
      db,
      'buyer-01',
      'query_buyer_quotes',
      { deliveryAddressId: 'address-other' },
      { nowMs: NOW_MS },
    );
    assert.equal(result.recommendations.length, 1);
    assert.equal(result.recommendations[0].deliveryAddressId, 'address-01');
    assert.equal(result.recommendations[0].availableFen, null);
    assert.equal(result.recommendations[0].shortfallFen, null);
    assert.equal(result.actions.length, 3);
  } finally {
    db.close();
  }
});
