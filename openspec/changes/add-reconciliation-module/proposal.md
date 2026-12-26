# Proposal

## Why

FR-06 要求运营对账校验（I1/I2/I3 自动重算 + 流水重放）、流水查询与 CSV 导出、账户停用/恢复，以及停滞订单可见（S7 手动处置入口）。这是资金账实一致的最终验收手段（R6.1–R6.6、N2/N8）。

## What Changes

- GET /api/ledger?orderId=/?paymentRef=/?buyerId=：流水查询（五类型，含 balance_after_fen、冲正关联、DEDUCT 冗余）。
- GET /api/ledger/export?buyerId=：CSV 导出，与页面数据一致。
- GET /api/reconciliation?buyerId=：自动重算 I1/I2/I3 与账户三值比对（差额标红数据），支持流水重放核验。
- GET /api/accounts；POST /api/accounts/:id/status：账户三值；停用/恢复（理由必填 + account_events 审计）；停用禁新单/新到账、存量可完结、冲正不受限。
- 停滞订单列表数据：停留时长、代确认/强制结算入口标记（执行在 settlement 模块）。

## Capabilities

### New Capabilities

- `ops-reconciliation` 覆盖流水查询导出、对账校验、账户状态管理与停滞可见。

### Modified Capabilities

无。

## Impact

依赖 add-trading-foundation、add-funds-module、add-order-module、add-settlement-module（联测全闭环）。新增 tests/ops-reconciliation.test.js；ops-console 产品变更消费本模块接口。
