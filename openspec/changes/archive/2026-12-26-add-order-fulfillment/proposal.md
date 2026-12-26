# Proposal

## Why

任务 03 已实现买家选价下单与预计货款冻结，订单当前停留在「待接单」状态。按[学生任务卡 04](../../../docs/student-tasks/README.md)实现卖家接单、开始配送并提交实际装卸重量、装卸凭证与按合同确定的本单结算量，使买卖双方同步跟踪配送进度并由买家核对交货记录，为任务 05 买卖双方确认交割与最终扣款做好准备。

## What Changes

- **数据库 v7 迁移（`007-order-fulfillment.sql`）**：
  - 无损扩展 `orders` 表新增履约时间节点（`accepted_at`、`started_at`、`fulfilled_at`）、装卸净重与结算量（百分吨整数 `loaded_tons_hundredths`、`unloaded_tons_hundredths`、`settlement_tons_hundredths`）、预计结算金额（`settlement_fen`）、装卸磅单凭证号（`loading_voucher_no`、`unloading_voucher_no`）及可选车牌号、铅封号、履约备注。
  - 兼容全新空库与已有 v6 课堂库无损升级，保留既有订单、报价、到账、流水与冻结余额。
- **服务端履约状态机接口（`server/orders.js` + `server/index.js`）**：
  - `POST /api/orders/{id}/accept`：仅归属该订单的卖家可操作（非只读），仅允许 `PENDING_ACCEPTANCE → ACCEPTED`（已接单）。
  - `POST /api/orders/{id}/start`：仅归属卖家可操作，仅允许 `ACCEPTED → IN_FULFILLMENT`（履约中），支持可选填写车牌与铅封号。
  - `POST /api/orders/{id}/fulfill`：仅归属卖家可操作，仅允许 `IN_FULFILLMENT → PENDING_BUYER_CONFIRM`（待买家确认）；校验实际装货量、实际卸货量（正数且最多两位小数）及装卸凭证号必填；由服务端严格按订单锁定的合同结算口径（`LOADED_WEIGHT` 按装结算取装货净重，`UNLOADED_WEIGHT` 按卸结算取卸货净重）确定 `settlementTons` 与 `settlementFen`，**不解冻也不扣款**（留给任务 05 最终确认）。
  - `GET /api/orders` 同步返回全部履约时间、装卸净重、凭证号、结算量与预计结算金额。
- **前端履约操作与进度核对**：
  - **卖家后台 `/?page=seller-orders`**：订单列表增加操作列（只读模式隐藏写操作）：「待接单」显示「接单」，「已接单」显示「开始配送」，「履约中」显示「提交装卸凭证」（弹出原生 `<dialog>` 填写装卸净重、装卸凭证、车牌/铅封与备注，实时展示合同结算口径、本单结算量、装卸吨差与预计结算货款），「待买家确认」提供「查看交货记录」弹窗回看。
  - **买家 H5 `/buyer/?page=orders`**：每张订单卡片展示 4 步配送进度条（待接单 → 已接单 → 履约中 → 待买家确认）；履约提交后清晰展示实际装货量、实际卸货量、装卸吨差、装卸凭证号、车牌/铅封、合同结算方式、本单结算量与预计结算金额。
- **同步丰富 AI 助手订单查询**：卖家 `list_orders` 与买家 `list_buyer_orders` 同步附带装卸重量、结算量与凭证摘要，便于真实 `k3.2-flash` 准确回答履约进度与交货核对问题。
- **保留任务 05/06 边界**：买家确认（`/buyer-confirm`）、卖家最终确认（`/confirm`）、取消（`/cancel`）与运营资金流水（`/api/ledger`、`/?page=ops-ledger`）继续返回 404 / 保持待实现占位。

## Capabilities

### New Capabilities

- `order-fulfillment`: 覆盖卖家接单、开始配送、提交装卸重量与凭证、按合同结算口径在服务端确定结算量、严格状态机与角色归属校验、v7 无损迁移以及卖家履约操作与买家配送进度/交货记录核对体验。

### Modified Capabilities

- `classroom-foundation`: 更新「保留课堂实现边界」与「卖家和运营交易准备页」「买家交易准备页」，开放卖家订单履约动作与买家交货记录查看，继续保留双方交割确认、扣款解冻与运营资金流水的待实现边界。

## Impact

- **服务端**：新增 `server/migrations/007-order-fulfillment.sql`，更新 [server/database.js](../../../server/database.js)、[server/orders.js](../../../server/orders.js)、[server/index.js](../../../server/index.js)、[server/ai/seller-tools.js](../../../server/ai/seller-tools.js)、[server/ai/buyer-tools.js](../../../server/ai/buyer-tools.js)。
- **前端**：新增 `web/features/fulfill-modal.js`，更新 [web/features/seller-orders.js](../../../web/features/seller-orders.js)、[web/buyer/orders.js](../../../web/buyer/orders.js)、[web/buyer/styles.css](../../../web/buyer/styles.css)。
- **测试**：新增 `tests/fulfillment.test.js`，更新 [tests/server.test.js](../../../tests/server.test.js) 与 [tests/orders.test.js](../../../tests/orders.test.js)。
