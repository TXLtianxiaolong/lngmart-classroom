# Tasks

## 1. Track B1：后端支持「待买家确认」状态修改装卸凭证（可并行）

- [x] 1.1 在 `server/orders.js` 抽取公共装卸凭证字段校验与结算量计算辅助逻辑，新增并导出 `updateOrderFulfillment(db, request, orderId, { readOnly })`（仅允许归属卖家在可写实例中对 `PENDING_BUYER_CONFIRM` 订单更正装卸净重、凭证号及车牌/铅封/备注，按合同口径重算 `settlementTons` 与 `settlementFen`，不触碰账户与流水，其他状态返回 `409 CONFLICT`）；在 `tests/fulfillment.test.js` 补充 `PUT /api/orders/{id}/fulfill` 的正常修改（含按装/按卸重算与余额不变）、`IN_FULFILLMENT`/`PENDING_SELLER_CONFIRM`/`COMPLETED` 拦截 `409`、越权 `401/403/404`、只读 `403` 与非法参数 `400` 测试；验证 `node --test tests/fulfillment.test.js` 全部通过

## 2. Track B2：卖家 AI `draft_fulfillment` 与 `prepare_order_action` 工具及 LLM/回退接入（可并行）

- [x] 2.1 在 `server/ai/seller-tools.js` 实现只读工具 `draft_fulfillment`（支持订单解析、`IN_FULFILLMENT` 创建草稿、`PENDING_BUYER_CONFIRM` 自动合并既有字段生成修改草稿、非法状态拦截、合同口径结算试算与预警）及 `prepare_order_action`（支持 `accept`/`start` 确认卡与前置状态守卫），并在 `tests/ai-seller-tools.test.js` 补充完整单测（含 `PRAGMA query_only = ON` 验证）；验证 `node --test tests/ai-seller-tools.test.js` 全部通过
- [x] 2.2 更新 `server/ai/llm-client.js`（注册 `draft_fulfillment` 与 `prepare_order_action` 工具 Schema、透传 `fulfillmentDrafts`/`orderActions`、升级卖家系统提示词与磅单/报价单多模态识别提示）、`server/ai/parser.js` 与 `server/ai/router.js`（支持自然语言填写/修改凭证与接单/发车指令的本地预设回退解析与透传），并补充 `tests/ai-llm-client.test.js`、`tests/ai-parser.test.js`、`tests/ai-router.test.js` 覆盖测试；验证 `node --test tests/ai-llm-client.test.js tests/ai-parser.test.js tests/ai-router.test.js tests/ai-buyer-tools.test.js` 全部通过

## 3. Track F1：卖家后台「修改凭证」弹窗与 AI 助手履约交互卡片（可并行）

- [x] 3.1 更新 `web/features/fulfill-modal.js` 支持 `mode: 'edit'`（标题「修改装卸凭证」、预填现有装卸重量与凭证、提交 `PUT /api/orders/{id}/fulfill`）及更新 `web/features/seller-orders.js` 在 `PENDING_BUYER_CONFIRM` 且可写时提供「修改凭证」与「查看交货记录」入口；验证 `pnpm lint` 无报错
- [x] 3.2 更新 `web/features/ai-dock.js`、`web/ai-dock.css` 与 `web/app.js`，在卖家 AI 助手中渲染可编辑的装卸凭证草稿卡片（实时按合同口径试算吨差、结算量与预计结算额，人工确认调用 `POST`/`PUT /api/orders/{id}/fulfill`）及接单/开始配送确认卡片（开始配送支持可选车牌/铅封，人工确认调用 `POST /api/orders/{id}/accept` 或 `/start`），支持只读模式禁用写入并在成功后刷新 `seller-orders` 页面；验证 `pnpm lint` 无报错

## 4. Track INT：路由集成与全量回归验证

- [x] 4.1 更新 `server/index.js` 为 `/api/orders/{id}/fulfill` 开放 `PUT` 路由指向 `updateOrderFulfillment`（非 `POST`/`PUT` 返回 `405` 且 `Allow: POST, PUT`），同步核查 `tests/server.test.js`；格式化全部改动文件并运行 `pnpm lint`、`pnpm spec:check` 与全量测试套件验证全部通过
