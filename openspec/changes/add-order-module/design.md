# Design

## 接口

- POST /api/orders（买家）：quoteId、deliveryAddressId、quantityKg > 0、requiredArrivalAt 晚于当前、pickupMode 在报价支持范围、requestId。成功 201 返回 order_no（LNG-yyyymmdd-序号）；幂等重放 200；跨买家复用 requestId 404；同键改数量 409。
- 失败：INSUFFICIENT_BALANCE 422（附 availableFen、缺口、补款指引）；TRUCK_CAPACITY_EXCEEDED 422（> 22,000 kg）；SUPPLY_NOT_ENOUGH 422；QUOTE_EXPIRED/QUOTE_VOIDED/SOURCE_DISABLED/ROUTE_UNAVAILABLE/CONTRACT_INACTIVE/ACCOUNT_DISABLED 409。
- POST /api/orders/:id/cancel（买家）：仅 PENDING_ACCEPT；POST /api/orders/:id/accept、/reject（卖家）：仅 PENDING_ACCEPT。
- GET /api/orders、/api/orders/:id：按身份过滤本主体；详情聚合履约版本、order_events、结算信息与派生标记（over_tolerance/seal_abnormal/arrival_overdue/待补款）。

## 业务数据与事务边界

- 下单单事务：全部校验 → INSERT orders（价格三字段、口径、允差、单车载量快照（R3.6）；自提 settlement_basis 固化 LOADED_WEIGHT）→ UPDATE accounts.reserved += U3 预计货款 → UPDATE quotes.remaining −= quantity → INSERT ledger(FREEZE) + event → COMMIT。总余额不变。
- 拒单/撤单逆事务：状态校验 → UPDATE orders(REJECTED/CANCELLED) → reserved −= frozen_fen → quotes.remaining += quantity → INSERT ledger(RELEASE) + event → COMMIT。
- 合同校验复用 currentContracts 派生逻辑，禁止直读 status 列；合同卖家必须 = 报价卖家。
- 余额不足不生成订单，资金与可供量不变。

## 界面状态

无页面改动；下单确认页、缺口提示、撤单入口在前端产品变更实现，本模块提供全部展示数据（预计货款、可用、缺口、口径对照示例参数）。

## 复用与约束

状态机守卫、幂等助手、U3/U4 来自 trading-foundation；账户流水助手来自 funds-ledger；可供量扣减/回补助手来自 quote-module。
