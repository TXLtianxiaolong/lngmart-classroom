# Proposal

## Why

FR-04 要求派车报备、装货记录（卖家）、卸货与验封登记（买家，D4）、提交结算量与撤回重提；FR-08 要求自提由买家报备、仅装货凭证。履约数据是结算与争议的证据基础，必须版本化留痕、服务端计算净重与比对（R4.1–R4.7、R8.3–R8.5）。

## What Changes

- POST /api/orders/:id/vehicle（PUT 修改）：配送=卖家、自提=买家报备车牌/司机/手机号；开始配送前可改，变更写 VEHICLE_CHANGED 事件。
- POST /api/orders/:id/dispatch：开始配送/提货（ACCEPTED→FULFILLING）；未报备 409 NOT_REGISTERED。
- POST /api/orders/:id/load：装货记录（装前/装后车重、磅单号+照片引用、铅封号+封签照片）；实装量服务端算差；U4 装货上限校验 422 LOAD_EXCEEDS_CAP。
- POST /api/orders/:id/unload：买家卸货与验封登记（配送模式）；实收量服务端算差、卸货封号与装货封号服务端比对；ABNORMAL 留证。
- POST /api/orders/:id/fulfillment（?resubmit=1）：提交结算量（口径匹配，裁决例外）；配送必须已有卸货登记 409 UNLOAD_NOT_RECORDED；买家确认前可撤回重提一次。
- fulfillments 按 (order_id, version) 追加不覆盖；arrival_overdue 派生标记。

## Capabilities

### New Capabilities

- `order-fulfillment` 覆盖报备、配送、装卸登记、结算量提交与版本化。

### Modified Capabilities

无。

## Impact

依赖 add-trading-foundation、add-order-module。新增 tests/order-fulfillment.test.js；结算与争议模块读取履约版本与派生标记。
