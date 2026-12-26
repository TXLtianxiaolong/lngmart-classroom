# Proposal

## Why

FR-05 要求买家先确认收货（授权预计扣款）、卖家最终确认解冻扣款，并覆盖 D3 补差三路径与运营停滞处置（代确认/强制结算）。这是资金闭环的唯一扣款出口，必须一单一 DEDUCT、账务不为负（R5.1–R5.8、S4/S5、N8）。

## What Changes

- POST /api/orders/:id/confirm-receipt：买家确认收货，记录补差授权；确认页数据含口径对照、两种口径金额、预计扣款与超差二次确认要求。
- POST /api/orders/:id/confirm-settlement：卖家最终确认，单事务 U3 结算 + 差额分支（自动补差 / mode=CAP 封顶 waived 留痕 / 不足阻断附缺口）→ DEDUCT → COMPLETED；重复确认只扣一次。
- POST /api/orders/:id/proxy-confirm：运营代确认（停滞），PROXY_CONFIRM 事件，不产生补差授权。
- POST /api/orders/:id/force-settle：运营强制结算（停滞，可 mode=CAP），与最终确认同事务同差额规则，FORCE_SETTLE 事件。
- 待补款标记与缺口金额派生展示；补款后重试。

## Capabilities

### New Capabilities

- `order-settlement` 覆盖双方确认、补差/封顶/等待补款、代确认与强制结算。

### Modified Capabilities

无。

## Impact

依赖 add-trading-foundation、add-order-module、add-fulfillment-module、add-funds-module。新增 tests/order-settlement.test.js；对账模块校验本模块产生的 DEDUCT。
