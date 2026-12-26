# Design

## Context

任务 03 已落地 `orders` 表（SQLite schema v6）、`POST/GET /api/orders` 下单冻结接口，以及卖家 `/?page=seller-orders` 与买家 `/buyer/?page=orders` 的订单列表视图（动机与业务边界见 [proposal.md](proposal.md)，验收标准见 [specs/order-fulfillment/spec.md](specs/order-fulfillment/spec.md)）。

当前课堂服务基于 Node 24 原生 `node:http` 与 `node:sqlite`，前后端同源、零框架。卖家工作台与买家 H5 均已挂载真实 LLM（`k3.2-flash`）悬浮 AI 助手，运营后台不挂载 AI 助手。既有运行中的 `data/classroom.sqlite` 已包含待接单订单 `ORD-001`（20 吨、到站价 5,000.00 元/吨、冻结 100,000.00 元），本次改造必须保证 v6 → v7 无损迁移，不能丢失既有数据。

## Goals / Non-Goals

**Goals:**

- 通过 v7 无损迁移为 `orders` 表补充履约时间节点、装卸净重、结算量、预计结算额与装卸凭证字段。
- 在 `server/orders.js` 中实现严格受状态机、角色归属与写权限保护的 `accept`、`start`、`fulfill` 三个接口，并按订单固化的 `settlement_basis` 在服务端自动确定本单结算量与预计结算货款。
- 在卖家 `/?page=seller-orders` 提供按状态驱动的「接单」「开始配送」「提交装卸凭证（弹窗）」「查看交货记录（弹窗）」闭环体验。
- 在买家 `/buyer/?page=orders` 提供 4 步配送进度条与完整的装卸净重、装卸吨差、装卸凭证、结算口径与预计结算金额核对视图。
- 同步丰富买卖双方 AI 助手的订单查询工具输出，使实时模型能直接回答履约进度与交货核对问题。
- 采用零重叠文件归属的并行开发拆分（Track B1 / F1 / F2 / INT），支持多 Agent 并行实现。

**Non-Goals:**

- 不实现任务 05 的买家确认交割（`/buyer-confirm`）、卖家最终确认与扣款解冻（`/confirm`）或取消订单（`/cancel`）。
- 不在本阶段修改 `accounts.total_fen` / `accounts.reserved_fen` 或新增 `UNFREEZE`/`DEDUCT` 资金流水。
- 不实现任务 06 的运营资金流水查询（`/api/ledger` 与 `/?page=ops-ledger`）。
- 不接入外部图片 OCR 或文件对象存储，装卸凭证采用单号文本记录。

## Decisions

### 1. 数据库 v7 无损扩展 `orders` 表而非拆分子表

- **方案**：新增 `server/migrations/007-order-fulfillment.sql`，通过 `ALTER TABLE orders ADD COLUMN` 补充以下字段，并将 `classroomSchemaVersion` 升级至 `7`：
  - 时间节点：`accepted_at TEXT`、`started_at TEXT`、`fulfilled_at TEXT`
  - 重量与金额（整数百分吨与整数分）：`loaded_tons_hundredths INTEGER`、`unloaded_tons_hundredths INTEGER`、`settlement_tons_hundredths INTEGER`、`settlement_fen INTEGER`（均带非空时正数及上限 `CHECK` 约束）
  - 交货凭证与运输信息：`loading_voucher_no TEXT`、`unloading_voucher_no TEXT`、`vehicle_plate TEXT`、`seal_no TEXT`、`fulfillment_note TEXT`
- **理由**：课堂场景下每笔订单对应一次单车配送交割，1:1 字段直接落在 `orders` 表中，`GET /api/orders` 与 AI 工具单表即可读取，且 `ALTER TABLE ADD COLUMN` 在 SQLite 中对已有 v6 数据 100% 无损。
- **备选方案**：单独建 `order_fulfillments` 表；但在单车一单一结的课堂模型中增加了多余 JOIN 和迁移复杂度，故不采用。

### 2. 服务端严格状态机与结算量计算规则

- **状态流转**：
  - `POST /api/orders/{id}/accept`：`PENDING_ACCEPTANCE` → `ACCEPTED`（写 `accepted_at`）。请求体可为空或 `{}`。
  - `POST /api/orders/{id}/start`：`ACCEPTED` → `IN_FULFILLMENT`（写 `started_at`，可选写 `vehiclePlate`、`sealNo`）。请求体可为空或 JSON。
  - `POST /api/orders/{id}/fulfill`：`IN_FULFILLMENT` → `PENDING_BUYER_CONFIRM`（写 `fulfilled_at`、装卸净重、装卸凭证、车牌/铅封/备注、服务端确定的 `settlement_tons_hundredths` 与 `settlement_fen`）。
- **权限与事务边界**：
  - 三个写接口均校验：非只读模式（`403 READ_ONLY`）、已登录（`401`）、角色为 `seller`（`403 FORBIDDEN`）、HTTP 方法为 `POST`（`405`）。
  - 全部在 `BEGIN IMMEDIATE` 事务内按 `id = ? AND seller_id = ?` 查询订单（不存在或非本卖家返回 `404 NOT_FOUND`），再检查前置状态（不满足返回 `409 CONFLICT`），防止并发重复推进或跨步提交。
- **结算量服务端裁决**：
  - `fulfill` 拒绝前端直接指定结算量（白名单仅允许 `loadedTons`、`unloadedTons`、`loadingVoucherNo`、`unloadingVoucherNo`、`vehiclePlate`、`sealNo`、`fulfillmentNote`）。
  - 装货/卸货净重复用 `parsePlannedTonsToHundredths` 规则（0.1 至 500 吨，最多两位小数，转为整数百分吨）。
  - 服务端读取订单锁定字段 `settlement_basis`：`LOADED_WEIGHT` 取 `loadedTonsHundredths`，`UNLOADED_WEIGHT` 取 `unloadedTonsHundredths`，未约定则返回 `409 CONFLICT`。
  - 预计结算货款复用 `estimateOrderFen(order.delivered_fen_per_ton, settlementTonsHundredths)`（`BigInt` 四舍五入安全整数分），**绝不修改 `accounts` 与 `ledger_entries`**。
- **返回契约**：三个写接口成功均返回 HTTP `200` 与 `{ order }`；`GET /api/orders` 同步返回完整履约字段（未到达阶段为 `null`）。

### 3. 前后端界面状态与组件复用

- **卖家后台 `/?page=seller-orders`（复用 `searchableList` + 原生 `<dialog>` `.catalog-dialog`）**：
  - 保留原有搜索框与状态下拉筛选，新增「履约操作」列（根据 `data.catalogWritable` 控制写操作显隐）：
    - `PENDING_ACCEPTANCE`：显示「接单」主按钮，点击后按钮进入禁用态并调用 `POST /api/orders/{id}/accept`。
    - `ACCEPTED`：显示「开始配送」主按钮，点击后调用 `POST /api/orders/{id}/start`。
    - `IN_FULFILLMENT`：显示「提交装卸凭证」主按钮，打开 `web/features/fulfill-modal.js` 原生 `<dialog>`。弹窗展示订单锁定的合同结算口径、到站单价与计划采购吨数，实时预览装卸吨差（卸货 − 装货）、本单结算量与预计结算货款（同时明确提示「提交后资金仍保持冻结，待双方交割确认后再结算扣款」）。
    - `PENDING_BUYER_CONFIRM` 及后续状态：只读模式或可写模式均显示「查看交货记录」次按钮，复用弹窗只读展示完整时间线、装卸净重、装卸凭证、车牌/铅封与结算金额。
  - 操作成功后顶部显示轻量提示条并局部刷新订单列表，无需整页刷新。
- **买家 H5 `/buyer/?page=orders`（复用 `.buyer-order-card` + `.order-breakdown`）**：
  - 每张订单卡片在标题与金额带之间新增 4 步水平配送进度条（待接单 → 已接单 → 履约中 → 待买家确认），390px 窄屏采用等分网格与紧凑字号确保零横向溢出。
  - 当订单已存在车牌/铅封或已完成装卸提交（`fulfilledAt` 非空）时，卡片展示「交货与结算核对」区块：实际装货净重、实际卸货净重、装卸吨差、装货凭证号、卸货凭证号、车牌/铅封（如有）、合同结算方式、本单结算量与预计结算货款，并醒目说明「当前冻结金额暂未扣除，待后续交割确认后按实际结算」。

### 4. AI 助手订单查询同步增强

- 更新 `server/ai/seller-tools.js`（`list_orders`）与 `server/ai/buyer-tools.js`（`list_buyer_orders`），在查询 SQL 中读取 v7 新增的装卸重量、结算口径、结算量、预计结算金额与装卸凭证号（兼容旧库无新列时优雅降级），并在 `items[].subtitle` 与 `reply` 中返回直观中文摘要。

### 5. 多 Agent 并行开发边界（零文件冲突）

| Track         | 负责人/角色               | 独占修改/新增文件                                                                                                    | 对外依赖契约                                                                        |
| ------------- | ------------------------- | -------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| **Track B1**  | 后端履约状态机 Agent      | `server/migrations/007-order-fulfillment.sql`、`server/database.js`、`server/orders.js`、`tests/fulfillment.test.js` | 导出 `acceptOrder`、`startOrderFulfillment`、`fulfillOrder` 及扩展后的 `readOrders` |
| **Track F1**  | 卖家端履约 UI Agent       | `web/features/fulfill-modal.js`、`web/features/seller-orders.js`                                                     | 调用 `POST /api/orders/{id}/(accept\|start\|fulfill)` 与 `GET /api/orders`          |
| **Track F2**  | 买家端进度核对与 AI Agent | `web/buyer/orders.js`、`web/buyer/styles.css`、`server/ai/seller-tools.js`、`server/ai/buyer-tools.js`               | 读取 `GET /api/orders` 扩展字段与 `orders` 表 v7 列                                 |
| **Track INT** | 集成路由与验收（主协调）  | `server/index.js`、`tests/server.test.js`、`tests/orders.test.js`                                                    | 注册路由与静态脚本，运行全量测试与双端双分辨率浏览器点验                            |

## Risks / Trade-offs

- **[风险] 已有单元测试对 `classroomSchemaVersion` 或未实现 404 接口列表存在硬编码断言** → Track INT 核查 `tests/server.test.js` 与 `tests/orders.test.js`，仅移除本次新开放的 `accept`/`start`/`fulfill` 404 断言，继续保留 `buyer-confirm`/`confirm`/`cancel`/`ledger` 的 404 保护，确保边界清晰。
- **[风险] 卖家端表格增加操作列后在 390px 窄屏下按钮折行或撑破容器** → 复用 `.table-scroll` 与紧凑按钮样式，并确保弹窗表单在窄屏自动单列排布、纵向可滚，并在 390px 视口浏览器实测验收。
- **[风险] 实际装货量高于计划采购吨数导致 `settlementFen > frozenFen`** → 任务 04 不执行扣款解冻，允许记录真实装卸重量并在界面明确同时展示「原冻结金额」与「预计结算金额」，差额处理留待任务 05 交割确认环节按规范落地。

## Migration Plan

1. 升级 `server/database.js` 的 `classroomSchemaVersion` 为 `7`，在 `version < 7` 分支中执行 `server/migrations/007-order-fulfillment.sql`（全部在单个 `BEGIN IMMEDIATE` 事务中完成）。
2. 启动服务自动无损升级本地 `data/classroom.sqlite`（v6 → v7），验证原有 `QTE-001..006`、`PAY-20261226-001` 与 `ORD-001` 完好保留。
3. 回滚策略：若需回退，只需恢复代码并还原迁移前数据库备份（因未破坏 v6 任何既有列或数据，升级过程本身幂等安全）。
