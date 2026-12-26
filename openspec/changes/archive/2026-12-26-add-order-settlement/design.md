# Design

## Context

任务 04（已归档至 `spec/order-fulfillment`）与界面一致性优化（已归档至 `spec/ui-consistency`）已落地：

- SQLite schema v7（`orders` 表含装卸净重、合同结算口径 `settlement_basis`、`settlement_tons_hundredths`、`settlement_fen` 与装卸凭证）；
- `ledger_entries` 表已在 v5 预置 `DEPOSIT`/`FREEZE`/`UNFREEZE`/`DEDUCT` 四类流水及 `UNIQUE (entry_type, reference_type, reference_no)` 底层唯一约束；
- 前端已抽取共享模块 `web/features/order-shared.js`，且明确要求履约/结算组件禁止内联样式、颜色统一由 `web/tokens.css` 变量驱动、弹窗聚焦遵循 `canAutofocus()`。

本次变更（动机见 [proposal.md](proposal.md)，规格见 [specs/order-settlement/spec.md](specs/order-settlement/spec.md)）完成任务 05「买卖双方确认交割与原子结算扣款」。

## Goals / Non-Goals

**Goals:**

- 通过 v8 无损迁移为 `orders` 表补充确认时间节点与最终确认幂等键。
- 在 `server/orders.js` 实现严格防替签、防跳步、防重复结算的 `buyerConfirmOrder` 与 `sellerConfirmOrder`，并在单事务内原子完成解冻、扣款与 `UNFREEZE`/`DEDUCT` 双流水落库。
- 在买家 H5 `/buyer/?page=orders` 与卖家后台 `/?page=seller-orders` 落地 5 步进度条、买家确认收货与卖家确认结算弹窗，完全遵循 `spec/ui-consistency`。
- 同步丰富双端 AI 助手的订单查询摘要。

**Non-Goals:**

- 不实现取消订单（`POST /api/orders/{id}/cancel`）或争议申诉流程。
- 不开放任务 06 的运营资金流水接口（`GET /api/ledger`）与页面（`/?page=ops-ledger`）。
- 不修改 `design/tokens.json`（直接复用现有共享设计变量与状态色变量）。

## Decisions

### 1. 数据库 v8 无损迁移（`server/migrations/008-order-settlement.sql`）

- **方案**：将 `classroomSchemaVersion` 升级至 `8`，通过 `ALTER TABLE orders ADD COLUMN` 无损新增：
  - `buyer_confirmed_at TEXT`
  - `seller_confirmed_at TEXT`
  - `confirm_idempotency_key TEXT`
  - 唯一索引：`CREATE UNIQUE INDEX idx_orders_seller_confirm_idempotency ON orders (seller_id, confirm_idempotency_key) WHERE confirm_idempotency_key IS NOT NULL;`
- **理由**：与 v6 → v7 迁移模式完全一致，在单事务中完成且对已有 v7 数据（含已处于 `PENDING_BUYER_CONFIRM` 的 `ORD-001`）100% 无损。已完成时由订单的 settlement_fen 输出 settledFen，完成前为 null，实扣流水保存扣款快照。

### 2. 原子解冻扣款与双层防重复结算守卫

- **`POST /api/orders/{id}/buyer-confirm`**：
  - 校验只读（403 `READ_ONLY`）、未认证（401）、仅 `buyer` 角色（403 `FORBIDDEN`）、可选空体/`{}`（未知字段 400）。
  - `BEGIN IMMEDIATE` 事务内查 `id = ? AND buyer_id = ?`（不存在 404），校验 `status === 'PENDING_BUYER_CONFIRM'`（否则 409 `CONFLICT`），更新 `status = 'PENDING_SELLER_CONFIRM', buyer_confirmed_at = ?`，**不修改 `accounts` 与 `ledger_entries`**，返回 HTTP 200 `{ order }`。
- **`POST /api/orders/{id}/confirm`**：
  - 校验只读（403 `READ_ONLY`）、未认证（401）、仅 `seller` 角色（403 `FORBIDDEN`）、可选 `Idempotency-Key`（格式校验 400）、可选空体/`{}`。
  - `BEGIN IMMEDIATE` 事务内查 `id = ? AND seller_id = ?`（不存在 404）：
    - **幂等与重复提交守卫**：
      - 若 `order.status === 'COMPLETED'`：当请求携带的 `Idempotency-Key` 非空且与 `order.confirm_idempotency_key` 一致时，直接读回当前 `{ duplicate: true, order }` 返回 HTTP `200`（不二次扣款）；否则返回 HTTP `409 CONFLICT`（"该订单已完成结算，不能重复确认扣款。"）。
      - 若 `order.status !== 'PENDING_SELLER_CONFIRM'`（例如仍在 `PENDING_BUYER_CONFIRM` 未经买家确认）：返回 HTTP `409 CONFLICT`（"需先由买家确认收货记录后，卖家才能最终确认结算。"）。
    - 复用履约阶段由服务端按锁定到站价和结算量算好的 settlement_fen。确认接口不接受金额或重量。同卖家跨订单复用幂等键返回 409。
    - **账户与双流水原子写入**：
      - 查询订单关联账户 `accountRow`，校验状态 `ACTIVE` 且 `accountRow.reservedFen >= order.frozenFen`。
      - 计算解冻后冻结额 `reservedAfterUnfreeze = accountRow.reservedFen - order.frozenFen`，以及解冻后可支配余额 `spendableFen = accountRow.totalFen - reservedAfterUnfreeze`。
      - 若 `spendableFen < settledFen`（例如实际装货超过计划吨数且买家未补足差额），抛出 `409 INSUFFICIENT_BALANCE`（仅提示需补款，不泄露买家余额）并完整回滚事务。
      - 计算最终总余额 `finalTotalFen = accountRow.totalFen - settledFen`（由 `spendableFen >= settledFen` 保证 `finalTotalFen >= reservedAfterUnfreeze >= 0`）。
      - 依次执行：
        1. 更新 `accounts`：`total_fen = finalTotalFen, reserved_fen = reservedAfterUnfreeze`；
        2. 向 `ledger_entries` 插入 `UNFREEZE` 流水（`amount_fen = order.frozenFen`, `balance_total_fen = accountRow.totalFen`, `balance_reserved_fen = reservedAfterUnfreeze`）；
        3. 向 `ledger_entries` 插入 `DEDUCT` 流水（`amount_fen = settledFen`, `balance_total_fen = finalTotalFen`, `balance_reserved_fen = reservedAfterUnfreeze`）；
        4. 在事务内校验前置状态后更新 `orders`：`SET status = 'COMPLETED', frozen_fen = 0, seller_confirmed_at = ?, confirm_idempotency_key = ? WHERE id = ?`。
      - 提交事务并返回 HTTP `200` `{ duplicate: false, order }`。
- **`GET /api/orders` 扩展**：
  - `readOrders(db, request, { readOnly = false } = {})` 返回 `{ orders, writable: !readOnly }`，使买家 H5 订单页无需额外请求 `/api/bootstrap` 即可准确判断只读态。

### 3. 界面状态与 `ui-consistency` 合规

- **复用组件**：`web/features/order-shared.js`、`web/ui.js`（`formatYuan`、`settlementBasisLabel`、`canAutofocus`、`button`）、原生 `<dialog>` `.catalog-dialog`。禁止任何内联 `style` 属性，全部样式通过 CSS 类与 `web/tokens.css` 变量定义。
- **买家 H5 `/buyer/?page=orders`**：
  - 将 4 步进度条升级为 5 步等分网格：`待接单` → `已接单` → `履约中` → `买家确认` → `卖家结算`（390px 下紧凑排布无横向溢出）。
  - `PENDING_BUYER_CONFIRM` 且 `writable === true` 时，在 `.order-delivery-box` 底部渲染「确认收货记录」主按钮及操作说明，点击防连点调用 `POST /api/orders/{id}/buyer-confirm`，成功后顶部显示提示条并局部刷新订单列表（进入「待卖家确认」，货款仍冻结）。
  - `COMPLETED` 时，主金额带切换为「实际结算货款（已扣款）」显示 `settledFen`，交货核对区补充 `buyerConfirmedAt`、`sellerConfirmedAt` 与「原冻结金额已解除并完成实扣结算」正向提示。
- **卖家后台 `/?page=seller-orders` + `web/features/fulfill-modal.js`**：
  - `PENDING_BUYER_CONFIRM`：保持仅显示「查看交货记录」按钮，杜绝跳步入口。
  - `PENDING_SELLER_CONFIRM`：可写时展示「确认结算」主按钮（及「查看交货记录」次按钮或合并核对），点击打开 `openDeliveryRecordModal(order, requestOptions, onConfirmed)` 原生 `<dialog>`，清晰呈现买家确认时间、装卸净重、吨差、装卸凭证、合同口径、本单结算量、**本次解除冻结金额**与**本次实扣结算金额**，生成一次会话级 `Idempotency-Key`（防重复结算）并提交 `POST /api/orders/{id}/confirm`。
  - `COMPLETED`：表格「预计/结算货款」列展示 `已结算 X 元`，操作列提供「查看交货记录」弹窗完整回看 6 个时间节点与结算结果。

### 4. 查询和重试

卖家仅接收本单结果。买家和运营通过原有账户查询核账。买家确认后使用接口读回的订单更新卡片，卖家确认后刷新列表。卖家同一弹窗内重试沿用同一键，返回冲突时提示刷新。双端助手按订单状态区分预计与实扣，不新增写入工具。

## Risks / Trade-offs

- **[风险] `ledger_entries` 的 `UNIQUE (entry_type, reference_type, reference_no)` 约束下若发生并发重复确认可能触发 SQLite 唯一约束异常** → 通过 `BEGIN IMMEDIATE` 串行写锁 + 事务内状态/幂等键检查优先处理，确保业务层面返回结构化 200（同幂等键）或 409（非幂等重放），不会泄露出 500 内部错误。
- **[风险] 实际装货高于计划吨数导致 `settledFen > frozenFen`** → 在解冻后以 `total_fen - (reserved_fen - frozen_fen) >= settledFen` 精准校验：账户有余款时自动从可用余额补足实扣，余额不足时返回 `409 INSUFFICIENT_BALANCE` 整笔回滚，杜绝负数余额或半截账。
- **[风险] 新增 5 步进度条与按钮在 390px 窄屏挤压折行** → 使用等分 5 列 CSS Grid 与 3–4 字短标签（`待接单`/`已接单`/`履约中`/`买家确认`/`卖家结算`）及响应式按钮全宽规则，零内联样式、零横向溢出。

## Migration Plan

1. 升级 `server/database.js` 的 `classroomSchemaVersion` 为 `8`，在 `version < 8` 分支单事务执行 `server/migrations/008-order-settlement.sql`。
2. 服务端重启自动将现有 `data/classroom.sqlite`（v7）无损升级至 v8，原有 `ORD-001` 完好保留，可直接衔接执行买家确认收货与卖家最终确认结算。
