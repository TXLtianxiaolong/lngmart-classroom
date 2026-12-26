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
    assert.ok(result.toolCalls.some((t) => t.name === 'get_buyer_profile'));
    assert.match(result.reply, /按装结算/);
  } finally {
    db.close();
  }
});
