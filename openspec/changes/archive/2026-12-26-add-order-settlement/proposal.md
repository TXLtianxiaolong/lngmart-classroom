# Proposal

## Why

任务 04 已完成卖家接单、开始配送与提交装卸净重、装卸凭证及本单结算量，订单停留在「待买家确认」状态，买家的预计货款仍保持冻结。按[学生任务卡 05](../../../../docs/student-tasks/README.md)实现买卖双方依次确认交割与最终解冻扣款闭环：买家先核对并确认收货记录，卖家再核对交付结果和应收货款进行最终确认，由服务端在单事务内原子完成解除冻结、按实际结算金额扣款及记录资金流水，确保双方不能替对方确认、不能跳步且重复提交只结算一次，为任务 06 运营核对结算与资金流水提供真实账务数据。

## What Changes

- **数据库 v8 无损迁移（`008-order-settlement.sql`）**：
  - 无损扩展 `orders` 表新增 `buyer_confirmed_at`、`seller_confirmed_at`、`confirm_idempotency_key` 及卖家最终确认幂等唯一索引。
  - 兼容全新空库与已有 v7 课堂库无损升级，保留既有订单（含处于 `PENDING_BUYER_CONFIRM` 的 `ORD-001`）、报价、到账、流水与余额。
- **服务端双方交割确认与原子结算接口（`server/orders.js` + `server/index.js`）**：
  - `POST /api/orders/{id}/buyer-confirm`：仅归属买家（非只读）可对 `PENDING_BUYER_CONFIRM` 订单执行，状态转为 `PENDING_SELLER_CONFIRM`（待卖家确认），记录 `buyer_confirmed_at`，**资金保持冻结不变**。
  - `POST /api/orders/{id}/confirm`：仅归属卖家（非只读）可对 `PENDING_SELLER_CONFIRM` 订单执行（严禁跳过买家确认），由服务端在单个 `BEGIN IMMEDIATE` 事务内原子完成：
    1. 沿用履约时按合同结算量与订单锁定到站价计算的金额作为实扣金额 `settledFen`；
    2. 校验账户解冻本单 `frozenFen` 后余额足以覆盖 `settledFen`（若超装导致余额不足则返回 `409 INSUFFICIENT_BALANCE` 并完整回滚）；
    3. 解除本单冻结额度（`accounts.reserved_fen -= frozenFen`）并写入 `UNFREEZE` 流水；
    4. 按 `settledFen` 扣除账户总余额（`accounts.total_fen -= settledFen`）并写入 `DEDUCT` 流水；
    5. 更新订单为 `COMPLETED`（已完成），清空本单占用冻结额（`frozen_fen = 0`），记录 `seller_confirmed_at`，仅已完成订单将 `settlementFen` 作为 `settledFen` 返回。
    6. 防重复结算守卫：同一 `Idempotency-Key` 重试返回 HTTP 200（不二次扣款）；无幂等键或不同幂等键重复提交返回 HTTP 409 `CONFLICT`（不二次扣款）；数据库 `ledger_entries` 唯一约束 `UNIQUE (entry_type, reference_type, reference_no)` 提供底层兜底。
  - `GET /api/orders` 同步返回 `writable` 标识以及 `buyerConfirmedAt`、`sellerConfirmedAt`、`settledFen`。
- **双端交割确认界面（遵循 `ui-consistency` 规范，无内联样式）**：
  - **买家 H5 `/buyer/?page=orders`**：升级 5 步配送交割进度条（待接单 → 已接单 → 履约中 → 买家确认 → 卖家结算）；`PENDING_BUYER_CONFIRM` 且可写时展示「确认收货记录」主按钮；`PENDING_SELLER_CONFIRM` 提示等待卖家确认结算且货款仍冻结；`COMPLETED` 展示实际结算货款、双方确认时间与解冻扣款完成说明。
  - **卖家后台 `/?page=seller-orders` 与 `web/features/fulfill-modal.js`**：`PENDING_BUYER_CONFIRM` 仅可查看交货记录、不可跳过买家确认；`PENDING_SELLER_CONFIRM` 且可写时提供「确认结算」按钮，弹出原生 `<dialog>` 核对买家确认时间、装卸重量、装卸凭证、结算口径、本单结算量、实扣金额与解冻金额，确认后携带 `Idempotency-Key` 提交结算；`COMPLETED` 展示已结算金额与完整时间线。
- **AI 助手订单查询同步增强**：卖家 `list_orders` 与买家 `list_buyer_orders` 同步读取双方确认时间与实扣结算金额，只读查询仅限本方订单。卖家确认响应不含买家账户余额或资金缺口。
- **保留任务 06 边界**：取消订单（`/api/orders/{id}/cancel`）与运营资金流水（`/api/ledger`、`/?page=ops-ledger`）继续返回 404 / 待实现占位。

## Capabilities

### New Capabilities

- `order-settlement`: 覆盖买家确认收货记录、卖家最终确认交割、单事务原子解冻与扣款写流水、防替签/防跳步/防重复结算守卫、v8 无损迁移及双端交割确认体验。

### Modified Capabilities

- `classroom-foundation`: 更新「保留课堂实现边界」「卖家和运营交易准备页」「买家交易准备页」，开放买卖双方交割确认与结算动作，继续保留运营资金流水（任务 06）与取消订单的待实现边界。

## Impact

- **服务端**：新增 `server/migrations/008-order-settlement.sql`，更新 [server/database.js](../../../../server/database.js)、[server/orders.js](../../../../server/orders.js)、[server/index.js](../../../../server/index.js)、[server/ai/seller-tools.js](../../../../server/ai/seller-tools.js)、[server/ai/buyer-tools.js](../../../../server/ai/buyer-tools.js)。
- **前端**：更新 [web/features/fulfill-modal.js](../../../../web/features/fulfill-modal.js)、[web/features/seller-orders.js](../../../../web/features/seller-orders.js)、[web/catalog.css](../../../../web/catalog.css)、[web/buyer/orders.js](../../../../web/buyer/orders.js)、[web/buyer/styles.css](../../../../web/buyer/styles.css)。
- **测试**：新增 `tests/settlement.test.js`，更新履约迁移与双端助手测试，更新 [tests/server.test.js](../../../../tests/server.test.js)。
