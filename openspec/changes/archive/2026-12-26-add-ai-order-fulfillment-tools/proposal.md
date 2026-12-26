# Proposal

## Why

当前卖家 AI 助手仅提供只读订单查询（`list_orders`），尚不支持通过自然语言、语音或磅单截图起草/修改装卸凭证，也无法辅助推进接单与开始配送；同时后端 `POST /api/orders/{id}/fulfill` 提交进入「待买家确认」后暂不支持卖家在买家确认前更正装卸重量或凭证号。补齐这两项能力，使卖家既可在页面弹窗修改未确认凭证，也能通过 AI 助手识别文字或磅单截图生成可编辑草稿卡及接单/发车确认卡，经人工核对确认后再安全落库。

## What Changes

- **支持修改「待买家确认」状态下的装卸凭证（服务端 + 卖家后台）**：
  - 后端新增 `PUT /api/orders/{id}/fulfill`（`updateOrderFulfillment`），仅允许归属卖家在可写实例中对 `PENDING_BUYER_CONFIRM` 订单更正装卸净重、装卸凭证号及可选车牌/铅封/备注，严格按合同固化结算口径重算 `settlementTons` 与 `settlementFen`，保持状态为 `PENDING_BUYER_CONFIRM` 且不触碰账户余额或流水。
  - 原 `POST /api/orders/{id}/fulfill` 继续严格限定 `IN_FULFILLMENT → PENDING_BUYER_CONFIRM`；买家确认进入 `PENDING_SELLER_CONFIRM` 及 `COMPLETED`/`CANCELLED` 后禁止修改（返回 `409 CONFLICT`）。
  - 卖家后台 `/?page=seller-orders` 与 `web/features/fulfill-modal.js` 为「待买家确认」订单增加「修改凭证」入口（只读模式隐藏），打开预填当前凭证数据的原生弹窗，提交调用 `PUT /api/orders/{id}/fulfill`。
- **新增卖家 AI 履约可调用工具（严格人审确认，AI 本身不直接写库）**：
  - **`draft_fulfillment`**：解析自然语言或磅单截图中的装卸净重、装卸凭证号、车牌、铅封、备注，匹配归属卖家的目标订单；对 `IN_FULFILLMENT` 生成「首次提交草稿（`POST`）」，对 `PENDING_BUYER_CONFIRM` 自动合并既有凭证字段生成「修改草稿（`PUT`）」，对其他不可操作状态返回明确拦截提示；实时按合同结算口径试算结算量、装卸吨差与预计结算额并给出风控预警。
  - **`prepare_order_action`**：针对 `PENDING_ACCEPTANCE`（接单）或 `ACCEPTED`（开始配送）订单生成人工确认动作卡（开始配送支持可选编辑车牌号与铅封号），前置状态不符时明确拦截并提示正确顺序。
  - 同步接入真实 LLM（`server/ai/llm-client.js` 的 `SELLER_TOOL_SCHEMAS`、系统提示词与多模态图片识别提示）与本地预设回退（`server/ai/parser.js`、`server/ai/router.js`），严守买家端只读边界（买家无权调用履约工具）与运营后台不挂载 AI 助手的约定。
- **卖家悬浮 AI 助手交互卡片（`web/features/ai-dock.js`、`web/ai-dock.css`、`web/app.js`）**：
  - 渲染可编辑的「装卸凭证草稿卡片」（支持修改装卸净重、装卸凭证号、车牌、铅封、备注，实时按合同口径试算吨差、结算量与预计结算额，点击「确认提交装卸凭证 / 确认保存修改」调用对应 `POST`/`PUT` 接口）。
  - 渲染「订单履约确认卡片」（接单 / 开始配送，支持开始配送时可选填车牌与铅封，点击「确认接单 / 确认开始配送」调用 `POST /api/orders/{id}/accept` 或 `/start`）。
  - 人工确认提交成功后自动回调刷新 `/?page=seller-orders` 列表；只读实例下禁用写操作按钮。

## Capabilities

### New Capabilities

- `ai-order-fulfillment-tools`: 规范卖家 AI 助手的 `draft_fulfillment`（装卸凭证起草/修改与风控预检）与 `prepare_order_action`（接单/开始配送确认卡）两个 Function Calling 工具、本地预设回退、视觉磅单识别提示以及前端人工核对确认提交交互。

### Modified Capabilities

- `order-fulfillment`: 扩展装卸凭证提交与卖家订单履约界面要求，支持归属卖家在 `PENDING_BUYER_CONFIRM` 状态下通过 `PUT /api/orders/{id}/fulfill` 与页面弹窗更正装卸重量及凭证并重算结算量。

## Impact

- **服务端履约模块**：[server/orders.js](../../../server/orders.js)、[server/index.js](../../../server/index.js)、[tests/fulfillment.test.js](../../../tests/fulfillment.test.js)
- **服务端 AI 模块**：[server/ai/seller-tools.js](../../../server/ai/seller-tools.js)、[server/ai/llm-client.js](../../../server/ai/llm-client.js)、[server/ai/parser.js](../../../server/ai/parser.js)、[server/ai/router.js](../../../server/ai/router.js)、[tests/ai-seller-tools.test.js](../../../tests/ai-seller-tools.test.js)、[tests/ai-llm-client.test.js](../../../tests/ai-llm-client.test.js)、[tests/ai-parser.test.js](../../../tests/ai-parser.test.js)、[tests/ai-router.test.js](../../../tests/ai-router.test.js)
- **前端模块**：[web/features/fulfill-modal.js](../../../web/features/fulfill-modal.js)、[web/features/seller-orders.js](../../../web/features/seller-orders.js)、[web/features/ai-dock.js](../../../web/features/ai-dock.js)、[web/ai-dock.css](../../../web/ai-dock.css)、[web/app.js](../../../web/app.js)
