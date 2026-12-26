# Design

## Context

当前卖家 AI 助手（[server/ai/llm-client.js](../../../server/ai/llm-client.js)、[server/ai/seller-tools.js](../../../server/ai/seller-tools.js)、[web/features/ai-dock.js](../../../web/features/ai-dock.js)）已具备完整的「AI 只读查库 + 风控预检 + 人工编辑确认写库」范式（以 `draft_quotes` 为代表），但对订单履约仅开放了只读 `list_orders`。同时订单后端 [server/orders.js](../../../server/orders.js) 已支持任务 04/05 的完整状态流转，其中 `POST /api/orders/{id}/fulfill` 严格用于 `IN_FULFILLMENT → PENDING_BUYER_CONFIRM` 首次提交（动机与范围见 [proposal.md](proposal.md)，规格要求见 [specs/order-fulfillment/spec.md](specs/order-fulfillment/spec.md) 与 [specs/ai-order-fulfillment-tools/spec.md](specs/ai-order-fulfillment-tools/spec.md)）。

## Goals / Non-Goals

**Goals:**

- 扩展服务端 `PUT /api/orders/{id}/fulfill` 与卖家端「修改凭证」弹窗，允许卖家在买家确认前（`PENDING_BUYER_CONFIRM`）更正装卸净重与凭证并由服务端重算结算量。
- 在卖家 AI 工具中新增 `draft_fulfillment` 与 `prepare_order_action`，同时接入实时 LLM Function Calling（含多模态磅单截图识别）与本地预设解析回退。
- 在 `web/features/ai-dock.js` 渲染可编辑的「装卸凭证草稿卡」与「接单/发车确认卡」，坚持「AI 不直接写库、人工点击确认后走标准 REST 写接口」的安全原则，并在写入成功后刷新卖家订单页。

**Non-Goals:**

- 不通过 AI 直接触发涉及资金扣款解冻的买家确认（`buyer-confirm`）或卖家最终确认结算（`confirm`），高风险资金终审继续留在页面明确操作。
- 不修改运营后台（运营后台继续不挂载 AI 助手）或买家 AI 权限边界（买家继续严格只读）。
- 不新增数据库表或变更 SQLite schema 版本（现有 v7/v8 `orders` 表字段已完全满足装卸凭证修改需求）。

## Decisions

### 1. 使用 `PUT /api/orders/{id}/fulfill` 区分「首次提交」与「确认前修改」

- **方案**：在 [server/orders.js](../../../server/orders.js) 新增 `updateOrderFulfillment(db, request, orderId, { readOnly })` 并复用 `fulfillOrder` 的字段校验与结算量计算逻辑；在 [server/index.js](../../../server/index.js) 为 `/api/orders/{id}/fulfill` 开放 `POST`（首次提交，仅允许 `IN_FULFILLMENT`）与 `PUT`（修改凭证，仅允许 `PENDING_BUYER_CONFIRM`），非 `POST`/`PUT` 返回 `405` 且 `Allow: POST, PUT`。
- **理由**：与仓库既有 `/api/source-sites`（`POST` 新建、`PUT` 修改）保持一致；保留 `POST /api/orders/{id}/fulfill` 对重复提交的 `409 CONFLICT` 防护，避免破坏现有测试与契约，同时清晰表达「仅在买家确认前允许覆盖修改」。
- **备选方案**：让 `POST /api/orders/{id}/fulfill` 同时接受 `IN_FULFILLMENT` 与 `PENDING_BUYER_CONFIRM`；但会削弱 `POST` 防重复提交语义并改动已有 `tests/fulfillment.test.js` 对重复 `POST` 返回 409 的断言，故不采用。

### 2. AI 响应结构扩展：`fulfillmentDrafts` 与 `orderActions` 并列于现有字段

- **方案**：`/api/ai/assistant` 响应在保留 `reply`、`notice`、`toolCalls`、`drafts`（报价草稿）、`items`、`recommendations`、`actions` 的同时，新增两个可选数组字段：
  - `fulfillmentDrafts`：由 `draft_fulfillment` 生成，每条包含：
    - `orderId`, `orderNo`, `status`, `buyerName`, `sourceSiteName`, `deliveryAddressName`
    - `mode` (`'create' | 'edit' | 'blocked'`), `method` (`'POST' | 'PUT' | null`), `endpoint`
    - `settlementBasis`, `deliveredFenPerTon`, `plannedTons`, `frozenFen`
    - `loadedTons`, `unloadedTons`, `loadingVoucherNo`, `unloadingVoucherNo`, `vehiclePlate`, `sealNo`, `fulfillmentNote`
    - `settlementTons`, `settlementFen`（有效装卸净重时预计算，缺失时为 `null`）
    - `submittable` (`boolean`), `warnings` (`Array<{ level: 'error' | 'warning' | 'info', message: string }>`)
  - `orderActions`：由 `prepare_order_action` 生成，每条包含：
    - `orderId`, `orderNo`, `action` (`'accept' | 'start'`), `label`, `method` (`'POST'`), `endpoint`
    - `status`, `buyerName`, `sourceSiteName`, `deliveryAddressName`, `plannedTons`, `deliveredFenPerTon`, `estimatedFen`
    - `vehiclePlate`, `sealNo`（`start` 时可选编辑）
    - `executable` (`boolean`), `warnings`
- **理由**：与既有报价 `drafts` 隔离，完全向后兼容既有测试与 sessionStorage 历史记录，前后端渲染逻辑职责清晰。

### 3. 订单匹配与修改字段合并策略

- **目标订单解析**：在 `draft_fulfillment` 与 `prepare_order_action` 中均仅查询 `WHERE o.seller_id = ?` 的本方订单：
  1. 优先按 `orderRef` 精确匹配 `o.id` 或大小写无关的 `o.order_no`（如 `ORD-001`）。
  2. 若 `orderRef` 省略：
     - `draft_fulfillment`：若恰好有 1 笔 `IN_FULFILLMENT` 订单则命中之；否则若恰好有 1 笔 `PENDING_BUYER_CONFIRM` 订单则命中之；若有多笔或无候选，返回清晰提示并附带待处理订单列表供用户指明订单号。
     - `prepare_order_action`：`accept` 自动匹配唯一 `PENDING_ACCEPTANCE` 订单；`start` 自动匹配唯一 `ACCEPTED` 订单；多笔或无匹配时提示用户指定订单号。
- **修改合并（`PENDING_BUYER_CONFIRM`）**：当用户在 `PENDING_BUYER_CONFIRM` 状态下只说「把卸货净重改成 19.85」时，`draft_fulfillment` 自动用原订单数据库中的 `loadedTons`、`loadingVoucherNo`、`unloadingVoucherNo`、`vehiclePlate`、`sealNo`、`fulfillmentNote` 补齐未提及字段，仅覆盖用户明确提供的字段，防止误清空其他凭证信息。

### 4. 实时 LLM 视觉与本地预设双通道支持

- **LLM 通道（[server/ai/llm-client.js](../../../server/ai/llm-client.js)）**：
  - 在 `SELLER_TOOL_SCHEMAS` 注册 `draft_fulfillment` 与 `prepare_order_action`，并在 `runLlmAssistant` 白名单中仅对 `seller` 放行，汇总 `latestFulfillmentDrafts` 与 `latestOrderActions`。
  - 升级卖家系统提示词与无文本上传图片默认提示词：若图片为**报价单**调用 `list_source_sites` + `draft_quotes`；若图片为**装卸磅单/过磅凭证**调用 `list_orders` + `draft_fulfillment` 提取装货净重、卸货净重、装/卸货单号、车牌号与铅封号。
- **本地预设通道（[server/ai/parser.js](../../../server/ai/parser.js)、[server/ai/router.js](../../../server/ai/router.js)）**：
  - 在 `detectSellerIntent` 中识别：
    - 装卸凭证填写/修改指令（如含 `装卸凭证`、`磅单`、`装货净重`、`卸货净重`、`装货单`、`卸货单`、`修改凭证`、`改一下凭证`、`铅封` 等，并提取 `ORD-xxx`、装卸吨数、凭证号、车牌、铅封、备注）→ 路由至 `draft_fulfillment`。
    - 接单/开始配送动作指令（如「接单 ORD-001」「帮我接一下订单」「开始配送 ORD-001」「发车配送」）→ 路由至 `prepare_order_action`（查询类问句如「查看接单状态」「有哪些待接单订单」仍路由至 `list_orders`）。

### 5. 多 Agent 并行开发归属矩阵（零文件冲突）

| Track         | 负责人/角色                      | 独占修改/新增文件                                                                                                                                                                                                          | 对外依赖契约                                                                                              |
| ------------- | -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| **Track B1**  | 订单后端修改凭证 Agent           | `server/orders.js`、`tests/fulfillment.test.js`                                                                                                                                                                            | 导出 `updateOrderFulfillment`，覆盖 `PUT` 校验与测试                                                      |
| **Track B2**  | AI 履约工具与解析 Agent          | `server/ai/seller-tools.js`、`server/ai/llm-client.js`、`server/ai/parser.js`、`server/ai/router.js`、`tests/ai-seller-tools.test.js`、`tests/ai-llm-client.test.js`、`tests/ai-parser.test.js`、`tests/ai-router.test.js` | 产出 `fulfillmentDrafts` 与 `orderActions` 标准结构，保持 `PRAGMA query_only` 安全                        |
| **Track F1**  | 卖家订单弹窗与 AI 卡片 UI Agent  | `web/features/fulfill-modal.js`、`web/features/seller-orders.js`、`web/features/ai-dock.js`、`web/ai-dock.css`、`web/app.js`                                                                                               | 调用 `PUT /api/orders/{id}/fulfill`、`POST /api/orders/{id}/(accept\|start\|fulfill)` 并渲染草稿/动作卡片 |
| **Track INT** | 服务路由集成与回归验证（主协调） | `server/index.js`、`tests/server.test.js`                                                                                                                                                                                  | 开放 `PUT /api/orders/{id}/fulfill` 路由，运行全量 lint、spec:check 与测试                                |

## Risks / Trade-offs

- **[风险] 自然语言意图在「查订单」与「接单/填凭证」之间误判** → 仅在出现明确动作词（帮我/立即/确认接单、开始配送/发车、填写/提交/修改/更正装卸凭证或明确给出装卸重量/磅单号）时进入 `prepare_order_action` / `draft_fulfillment`，其余查询类问句继续落入 `list_orders`；同时在实时 LLM 模式下由 `k3.2-flash` 结合上下文精准选择工具。
- **[风险] 用户打开旧会话历史（`sessionStorage`）中不含 `fulfillmentDrafts` / `orderActions`** → `ai-dock.js` 对新增字段均做数组与默认值兼容保护，升级无报错。
- **[风险] 卖家点击修改凭证的同时买家刚好完成确认** → `updateOrderFulfillment` 在 `BEGIN IMMEDIATE` 事务内校验 `status === 'PENDING_BUYER_CONFIRM'`，若已被买家确认则返回 `409 CONFLICT` 并由前端友好提示刷新。
