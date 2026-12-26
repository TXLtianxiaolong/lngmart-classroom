import assert from 'node:assert/strict';
import { test } from 'node:test';

import { openClassroomDatabase } from '../server/database.js';
import { runBuyerTool } from '../server/ai/buyer-tools.js';
import { runLlmAssistant } from '../server/ai/llm-client.js';
import { runSellerTool } from '../server/ai/seller-tools.js';

const TEST_CONFIG = {
  baseUrl: 'https://example.test/v1',
  apiKey: 'test-key',
  model: 'k3.2-flash',
  reasoningEffort: 'low',
  userAgent: 'claude-code/1.0',
};

test('runLlmAssistant executes multi-turn seller Function Calling, preserves reasoning_content, and passes image_url', async () => {
  const db = openClassroomDatabase(':memory:');
  try {
    const requests = [];
    let callIndex = 0;
    const mockFetch = async (url, init) => {
      const body = JSON.parse(init.body);
      requests.push({ url, headers: init.headers, body });
      callIndex += 1;

      if (callIndex === 1) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: '',
                  reasoning_content: 'First inspect source sites and draft quotes.',
                  tool_calls: [
                    {
                      id: 'call_1',
                      type: 'function',
                      function: {
                        name: 'draft_quotes',
                        arguments: JSON.stringify({
                          items: [
                            {
                              sourceSiteId: 'source-01',
                              exFactoryYuanPerTon: 4820,
                              validUntil: '2099-12-27T18:00:00+08:00',
                            },
                            {
                              sourceSiteId: 'source-08',
                              exFactoryYuanPerTon: 4500,
                              validUntil: '2099-12-27T18:00:00+08:00',
                            },
                          ],
                        }),
                      },
                    },
                  ],
                },
              },
            ],
          }),
        };
      }

      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [
            {
              message: {
                role: 'assistant',
                content: '已为您生成 2 条草稿，其中启海可发布，江阴因停用已拦截。',
              },
            },
          ],
        }),
      };
    };

    const result = await runLlmAssistant({
      db,
      identity: { id: 'user-seller', role: 'seller', subjectId: 'seller-01' },
      prompt: '帮我把截图里的价格生成草稿',
      history: [{ role: 'user', content: '你好' }],
      attachment: {
        name: 'quote.png',
        mimeType: 'image/png',
        size: 120,
        dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
      },
      currentPage: 'seller-quotes',
      runSellerTool,
      runBuyerTool,
      llmConfig: TEST_CONFIG,
      fetchImpl: mockFetch,
    });

    assert.equal(result.mode, 'llm');
    assert.equal(result.model, 'k3.2-flash');
    assert.equal(result.drafts.length, 2);
    assert.equal(result.drafts[0].exFactoryFenPerTon, 482_000);
    assert.equal(result.drafts[0].publishable, true);
    assert.equal(result.drafts[1].publishable, false);
    assert.equal(result.toolCalls[0].name, 'draft_quotes');
    assert.equal(requests.length, 2);

    // Multimodal image_url sent on turn 1
    const firstUserMsg = requests[0].body.messages.at(-1);
    assert.ok(Array.isArray(firstUserMsg.content));
    assert.equal(firstUserMsg.content[1].type, 'image_url');
    assert.equal(firstUserMsg.content[1].image_url.url, 'data:image/png;base64,iVBORw0KGgo=');

    // reasoning_content preserved on turn 2 assistant message
    const echoedAssistant = requests[1].body.messages.find(
      (m) => m.role === 'assistant' && m.tool_calls,
    );
    assert.equal(echoedAssistant.reasoning_content, 'First inspect source sites and draft quotes.');

    // Strictly read-only: zero quotes written to SQLite
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM quotes').get().count, 0);
  } finally {
    db.close();
  }
});

test('runLlmAssistant blocks cross-role tool invocation for buyer and executes buyer tools cleanly', async () => {
  const db = openClassroomDatabase(':memory:');
  try {
    let callIndex = 0;
    const mockFetch = async () => {
      callIndex += 1;
      if (callIndex === 1) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: '',
                  tool_calls: [
                    {
                      id: 'call_bad',
                      type: 'function',
                      function: { name: 'draft_quotes', arguments: '{}' },
                    },
                    {
                      id: 'call_ok',
                      type: 'function',
                      function: { name: 'get_buyer_profile', arguments: '{}' },
                    },
                  ],
                },
              },
            ],
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [
            {
              message: {
                role: 'assistant',
                content: '当前合同为按装结算，可用余额 0.00 元。',
              },
            },
          ],
        }),
      };
    };

    const result = await runLlmAssistant({
      db,
      identity: { id: 'user-buyer', role: 'buyer', subjectId: 'buyer-01' },
      prompt: '查一下合同和余额',
      runSellerTool,
      runBuyerTool,
      llmConfig: TEST_CONFIG,
      fetchImpl: mockFetch,
    });

    assert.equal(result.mode, 'llm');
    assert.equal(result.drafts.length, 0);
    assert.equal(result.fulfillmentDrafts.length, 0);
    assert.equal(result.orderActions.length, 0);
    assert.ok(result.toolCalls.some((t) => t.name === 'get_buyer_profile'));
    assert.match(result.reply, /按装结算/);
  } finally {
    db.close();
  }
});

function seedSellerOrderForLlm(db) {
  db.exec(`
    INSERT INTO quotes (id, code, seller_id, source_site_id, ex_factory_fen_per_ton, valid_until, status, created_at)
    VALUES ('q-llm-1', 'QTE-501', 'seller-01', 'source-01', 480000, '2099-12-27T10:00:00.000Z', 'ACTIVE', '2026-12-26T00:00:00.000Z');

    INSERT INTO orders (
      id, order_no, buyer_id, seller_id, account_id, contract_id, quote_id,
      source_site_id, delivery_address_id, route_id, settlement_basis,
      ex_factory_fen_per_ton, freight_fen_per_ton, delivered_fen_per_ton,
      planned_tons_hundredths, estimated_fen, frozen_fen,
      required_arrival_at, status, idempotency_key, created_by, created_at,
      accepted_at, started_at, vehicle_plate, seal_no
    )
    VALUES
      (
        'ord-llm-pending', 'ORD-101', 'buyer-01', 'seller-01', 'account-01', 'contract-01', 'q-llm-1',
        'source-01', 'address-01', 'route-01', 'LOADED_WEIGHT',
        480000, 20000, 500000, 2000, 10000000, 10000000,
        '2026-12-27T10:00:00.000Z', 'PENDING_ACCEPTANCE', 'llm-k1', 'user-buyer', '2026-12-26T01:00:00.000Z',
        NULL, NULL, NULL, NULL
      ),
      (
        'ord-llm-fulfill', 'ORD-102', 'buyer-01', 'seller-01', 'account-01', 'contract-01', 'q-llm-1',
        'source-01', 'address-01', 'route-01', 'LOADED_WEIGHT',
        480000, 20000, 500000, 2000, 10000000, 10000000,
        '2026-12-27T10:00:00.000Z', 'IN_FULFILLMENT', 'llm-k2', 'user-buyer', '2026-12-26T01:10:00.000Z',
        '2026-12-26T01:12:00.000Z', '2026-12-26T01:15:00.000Z', '沪A88201', 'SL-102'
      );
  `);
}

test('runLlmAssistant supports seller draft_fulfillment and prepare_order_action multi-turn Function Calling', async () => {
  const db = openClassroomDatabase(':memory:');
  try {
    seedSellerOrderForLlm(db);
    const requests = [];
    let callIndex = 0;

    const mockFetch = async (_url, init) => {
      const body = JSON.parse(init.body);
      requests.push(body);
      callIndex += 1;

      if (callIndex === 1) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: '',
                  tool_calls: [
                    {
                      id: 'call_list',
                      type: 'function',
                      function: { name: 'list_orders', arguments: '{}' },
                    },
                  ],
                },
              },
            ],
          }),
        };
      }

      if (callIndex === 2) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: '',
                  tool_calls: [
                    {
                      id: 'call_draft',
                      type: 'function',
                      function: {
                        name: 'draft_fulfillment',
                        arguments: JSON.stringify({
                          orderRef: 'ORD-102',
                          loadedTons: 20.2,
                          unloadedTons: 20.0,
                          loadingVoucherNo: 'LD-102',
                          unloadingVoucherNo: 'UL-102',
                        }),
                      },
                    },
                    {
                      id: 'call_accept',
                      type: 'function',
                      function: {
                        name: 'prepare_order_action',
                        arguments: JSON.stringify({ action: 'accept', orderRef: 'ORD-101' }),
                      },
                    },
                  ],
                },
              },
            ],
          }),
        };
      }

      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [
            {
              message: {
                role: 'assistant',
                content: '已为您生成 ORD-102 装卸凭证草稿和 ORD-101 接单确认卡，请核对后点击确认。',
              },
            },
          ],
        }),
      };
    };

    const result = await runLlmAssistant({
      db,
      identity: { id: 'user-seller', role: 'seller', subjectId: 'seller-01' },
      prompt: '',
      attachment: {
        name: 'weighbridge.png',
        mimeType: 'image/png',
        size: 256,
        dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
      },
      currentPage: 'seller-orders',
      runSellerTool,
      runBuyerTool,
      llmConfig: TEST_CONFIG,
      fetchImpl: mockFetch,
    });

    assert.equal(result.mode, 'llm');
    assert.equal(result.fulfillmentDrafts.length, 1);
    assert.equal(result.fulfillmentDrafts[0].orderNo, 'ORD-102');
    assert.equal(result.fulfillmentDrafts[0].mode, 'create');
    assert.equal(result.fulfillmentDrafts[0].settlementFen, 10_100_000);
    assert.equal(result.orderActions.length, 1);
    assert.equal(result.orderActions[0].orderNo, 'ORD-101');
    assert.equal(result.orderActions[0].action, 'accept');
    assert.equal(result.orderActions[0].executable, true);

    // Confirm seller tool schemas advertise draft_fulfillment and prepare_order_action
    const schemaNames = requests[0].tools.map((t) => t.function.name);
    assert.ok(schemaNames.includes('draft_fulfillment'));
    assert.ok(schemaNames.includes('prepare_order_action'));

    // Strictly read-only: order statuses unchanged
    const statuses = db
      .prepare('SELECT order_no, status FROM orders ORDER BY order_no')
      .all()
      .map((r) => [r.order_no, r.status]);
    assert.deepEqual(statuses, [
      ['ORD-101', 'PENDING_ACCEPTANCE'],
      ['ORD-102', 'IN_FULFILLMENT'],
    ]);
  } finally {
    db.close();
  }
});

test('runLlmAssistant strictly denies buyer from calling draft_fulfillment or prepare_order_action', async () => {
  const db = openClassroomDatabase(':memory:');
  try {
    seedSellerOrderForLlm(db);
    const toolMessages = [];
    let callIndex = 0;

    const mockFetch = async (_url, init) => {
      const body = JSON.parse(init.body);
      callIndex += 1;
      if (callIndex === 1) {
        const schemaNames = body.tools.map((t) => t.function.name);
        assert.ok(!schemaNames.includes('draft_fulfillment'));
        assert.ok(!schemaNames.includes('prepare_order_action'));
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: '',
                  tool_calls: [
                    {
                      id: 'call_bad_1',
                      type: 'function',
                      function: {
                        name: 'draft_fulfillment',
                        arguments: JSON.stringify({ orderRef: 'ORD-102', loadedTons: 20 }),
                      },
                    },
                    {
                      id: 'call_bad_2',
                      type: 'function',
                      function: {
                        name: 'prepare_order_action',
                        arguments: JSON.stringify({ action: 'accept', orderRef: 'ORD-101' }),
                      },
                    },
                  ],
                },
              },
            ],
          }),
        };
      }
      for (const m of body.messages.filter((msg) => msg.role === 'tool')) {
        toolMessages.push(JSON.parse(m.content));
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [
            {
              message: {
                role: 'assistant',
                content: '买家无权操作卖家履约凭证或接单。',
              },
            },
          ],
        }),
      };
    };

    const result = await runLlmAssistant({
      db,
      identity: { id: 'user-buyer', role: 'buyer', subjectId: 'buyer-01' },
      prompt: '帮我接单并填装卸凭证',
      runSellerTool,
      runBuyerTool,
      llmConfig: TEST_CONFIG,
      fetchImpl: mockFetch,
    });

    assert.deepEqual(result.fulfillmentDrafts, []);
    assert.deepEqual(result.orderActions, []);
    assert.equal(toolMessages.length, 2);
    assert.ok(toolMessages.every((m) => m.reply.includes('买家身份无权调用工具')));
  } finally {
    db.close();
  }
});
