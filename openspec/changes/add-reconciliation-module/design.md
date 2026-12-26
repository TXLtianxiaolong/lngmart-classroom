# Design

## 接口

- GET /api/ledger（运营）：按 orderId 查一 FREEZE + 一 DEDUCT 或一 RELEASE；按 paymentRef 查到账含冲正关联；按 buyerId 查全部；每条含类型、金额恒正、balance_after_fen、操作者与备注。
- GET /api/ledger/export?buyerId=：CSV（与页面同源数据，含表头与类型列）。
- GET /api/reconciliation?buyerId=：返回 I1/I2/I3 各自期望值、账户实际值、差额与 pass 布尔；附流水重放结果（逐条重算三值）。
- POST /api/accounts/:id/status：{ status: DISABLED/ENABLED, reason }；account_events(DISABLE/ENABLE) 审计。
- 停滞列表：PENDING_BUYER_CONFIRM / PENDING_SELLER_CONFIRM 订单 + 停留时长（由 updated_at 派生）。

## 业务数据与事务边界

- I1 总 = ΣDEPOSIT − ΣDEDUCT − ΣREVERSAL；I2 冻结 = ΣFREEZE − ΣDEDUCT.released_fen − ΣRELEASE.amount_fen = Σ在途订单 frozen_fen；I3 0 ≤ 冻结 ≤ 总。
- 流水追加式只增不改不删；对账只读不写。
- 停用口径：禁新单（下单 409 ACCOUNT_DISABLED）、禁新到账；存量订单允许完成结算；冲正不受停用限制。
- DEDUCT 金额 = 订单结算金额（封顶时为冻结额，waived 留痕）；结算/释放后本单不占用冻结。

## 界面状态

无页面改动；差额标红、五类型徽标、停滞时长展示在 ops-console 产品变更实现。

## 复用与约束

accountQuery 来自 funds-ledger；三端余额一致复用同一查询；CSV 导出无需外部依赖。
