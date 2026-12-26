import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { test } from 'node:test';

import { runBuyerTool } from '../server/ai/buyer-tools.js';
import { createAiAssistantHandler } from '../server/ai/router.js';
import { runSellerTool } from '../server/ai/seller-tools.js';
import { openClassroomDatabase } from '../server/database.js';

const FIXED_NOW_MS = Date.parse('2026-12-26T02:30:45.123Z');

function mockRequest({
  method = 'POST',
  token = 'classroom-seller',
  contentType = 'application/json',
  body = {},
} = {}) {
  const stream = Readable.from([Buffer.from(JSON.stringify(body), 'utf8')]);
  stream.method = method;
  stream.headers = {
    'content-type': contentType,
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  };
  return stream;
}

function seedRouterOrders(db) {
  db.exec(`
    INSERT INTO quotes (id, code, seller_id, source_site_id, ex_factory_fen_per_ton, valid_until, status, created_at)
    VALUES ('q-rt-1', 'QTE-301', 'seller-01', 'source-01', 480000, '2026-12-27T10:00:00.000Z', 'ACTIVE', '2026-12-26T00:00:00.000Z');

    INSERT INTO orders (
      id, order_no, buyer_id, seller_id, account_id, contract_id, quote_id,
      source_site_id, delivery_address_id, route_id, settlement_basis,
      ex_factory_fen_per_ton, freight_fen_per_ton, delivered_fen_per_ton,
      planned_tons_hundredths, estimated_fen, frozen_fen,
      required_arrival_at, status, idempotency_key, created_by, created_at,
      accepted_at, started_at, fulfilled_at,
      loaded_tons_hundredths, unloaded_tons_hundredths,
      settlement_tons_hundredths, settlement_fen,
      loading_voucher_no, unloading_voucher_no, vehicle_plate, seal_no
    )
    VALUES
      (
        'ord-rt-1', 'ORD-001', 'buyer-01', 'seller-01', 'account-01', 'contract-01', 'q-rt-1',
        'source-01', 'address-01', 'route-01', 'LOADED_WEIGHT',
        480000, 20000, 500000, 2000, 10000000, 10000000,
        '2026-12-27T10:00:00.000Z', 'PENDING_ACCEPTANCE', 'rt-k1', 'user-buyer', '2026-12-26T01:00:00.000Z',
        NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL
      ),
      (
        'ord-rt-2', 'ORD-002', 'buyer-01', 'seller-01', 'account-01', 'contract-01', 'q-rt-1',
        'source-01', 'address-01', 'route-01', 'LOADED_WEIGHT',
        480000, 20000, 500000, 2000, 10000000, 10000000,
        '2026-12-27T10:00:00.000Z', 'ACCEPTED', 'rt-k2', 'user-buyer', '2026-12-26T01:10:00.000Z',
        '2026-12-26T01:12:00.000Z', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL
      ),
      (
        'ord-rt-3', 'ORD-003', 'buyer-01', 'seller-01', 'account-01', 'contract-01', 'q-rt-1',
        'source-01', 'address-01', 'route-01', 'LOADED_WEIGHT',
        480000, 20000, 500000, 2000, 10000000, 10000000,
        '2026-12-27T10:00:00.000Z', 'IN_FULFILLMENT', 'rt-k3', 'user-buyer', '2026-12-26T01:20:00.000Z',
        '2026-12-26T01:21:00.000Z', '2026-12-26T01:25:00.000Z', NULL,
        NULL, NULL, NULL, NULL, NULL, NULL, '沪A88201', 'SL-003'
      ),
      (
        'ord-rt-4', 'ORD-004', 'buyer-01', 'seller-01', 'account-01', 'contract-01', 'q-rt-1',
        'source-01', 'address-01', 'route-01', 'UNLOADED_WEIGHT',
        480000, 20000, 500000, 2000, 10000000, 10000000,
        '2026-12-27T10:00:00.000Z', 'PENDING_BUYER_CONFIRM', 'rt-k4', 'user-buyer', '2026-12-26T01:30:00.000Z',
        '2026-12-26T01:31:00.000Z', '2026-12-26T01:35:00.000Z', '2026-12-26T02:00:00.000Z',
        2010, 1995, 1995, 9975000, 'LD-004', 'UL-004', '苏E88888', 'SL-004'
      );
  `);
}

test('router passes fulfillmentDrafts and orderActions through preset mode for seller', async () => {
  const db = openClassroomDatabase(':memory:');
  try {
    seedRouterOrders(db);
    const handler = createAiAssistantHandler({
      runSellerTool,
      runBuyerTool,
      llmRunner: null,
    });

    // 1. Draft fulfillment create via natural language
    const createDraftRes = await handler(
      db,
      mockRequest({
        body: {
          prompt: 'ORD-003 装货净重20.2吨，卸货净重19.9吨，装货凭证LD-003，卸货凭证UL-003',
          currentPage: 'seller-orders',
        },
      }),
      { nowMs: FIXED_NOW_MS },
    );
    assert.equal(createDraftRes.mode, 'preset');
    assert.equal(createDraftRes.role, 'seller');
    assert.equal(createDraftRes.toolCalls[0].name, 'draft_fulfillment');
    assert.equal(createDraftRes.fulfillmentDrafts.length, 1);
    assert.equal(createDraftRes.fulfillmentDrafts[0].orderNo, 'ORD-003');
    assert.equal(createDraftRes.fulfillmentDrafts[0].mode, 'create');
    assert.equal(createDraftRes.fulfillmentDrafts[0].method, 'POST');
    assert.equal(createDraftRes.fulfillmentDrafts[0].settlementFen, 10_100_000);
    assert.deepEqual(createDraftRes.orderActions, []);

    // 2. Edit fulfillment on PENDING_BUYER_CONFIRM preserves existing vouchers
    const editDraftRes = await handler(
      db,
      mockRequest({
        body: {
          prompt: '把 ORD-004 卸货净重改成 19.8',
          currentPage: 'seller-orders',
        },
      }),
      { nowMs: FIXED_NOW_MS },
    );
    assert.equal(editDraftRes.fulfillmentDrafts.length, 1);
    assert.equal(editDraftRes.fulfillmentDrafts[0].mode, 'edit');
    assert.equal(editDraftRes.fulfillmentDrafts[0].method, 'PUT');
    assert.equal(editDraftRes.fulfillmentDrafts[0].loadingVoucherNo, 'LD-004');
    assert.equal(editDraftRes.fulfillmentDrafts[0].unloadingVoucherNo, 'UL-004');
    assert.equal(editDraftRes.fulfillmentDrafts[0].unloadedTons, 19.8);
    assert.equal(editDraftRes.fulfillmentDrafts[0].settlementFen, 9_900_000);

    // 3. Screenshot upload on seller-orders routes to draft_fulfillment preset
    const shotRes = await handler(
      db,
      mockRequest({
        body: {
          currentPage: 'seller-orders',
          attachment: { name: 'pound.png', mimeType: 'image/png', size: 2048 },
        },
      }),
      { nowMs: FIXED_NOW_MS },
    );
    assert.equal(shotRes.toolCalls[0].name, 'draft_fulfillment');
    assert.equal(shotRes.fulfillmentDrafts.length, 1);
    assert.equal(shotRes.fulfillmentDrafts[0].loadingVoucherNo, 'LD-PRESET-01');
    assert.match(shotRes.notice, /本地预设/);

    // 4. Prepare order action (accept & start)
    const acceptRes = await handler(
      db,
      mockRequest({
        body: { prompt: '帮我接单 ORD-001', currentPage: 'seller-orders' },
      }),
      { nowMs: FIXED_NOW_MS },
    );
    assert.equal(acceptRes.orderActions.length, 1);
    assert.equal(acceptRes.orderActions[0].action, 'accept');
    assert.equal(acceptRes.orderActions[0].executable, true);
    assert.deepEqual(acceptRes.fulfillmentDrafts, []);

    const startRes = await handler(
      db,
      mockRequest({
        body: {
          prompt: '开始配送 ORD-002，车牌沪A88201，铅封SL-002',
          currentPage: 'seller-orders',
        },
      }),
      { nowMs: FIXED_NOW_MS },
    );
    assert.equal(startRes.orderActions.length, 1);
    assert.equal(startRes.orderActions[0].action, 'start');
    assert.equal(startRes.orderActions[0].vehiclePlate, '沪A88201');
    assert.equal(startRes.orderActions[0].sealNo, 'SL-002');
    assert.equal(startRes.orderActions[0].executable, true);

    // 5. Buyer preset responses always return empty fulfillmentDrafts and orderActions
    const buyerRes = await handler(
      db,
      mockRequest({
        token: 'classroom-buyer',
        body: { prompt: '查我的订单' },
      }),
      { nowMs: FIXED_NOW_MS },
    );
    assert.equal(buyerRes.role, 'buyer');
    assert.deepEqual(buyerRes.fulfillmentDrafts, []);
    assert.deepEqual(buyerRes.orderActions, []);
  } finally {
    db.close();
  }
});
