# Design

## 接口

- POST /api/quotes（卖家）：exWorksFenPerTon > 0、supplyKg > 0、expiresAt 晚于当前（UTC 比较）、pickupModes ∈ DELIVERY/SELF_PICKUP/BOTH、deliverBy 可选；货源地非本卖家 403、停用 409 SOURCE_DISABLED。
- POST /api/quotes/:id/void（卖家）：置 VOIDED；reissue=1 返回原参数预填，新报价 related_quote_id 指向原单。
- GET /api/quotes?deliveryAddressId=（买家）：逐条返回出厂价、每吨运费、到站价、货源地、remainingKg、有效期、deliverBy、合同口径与允差、selectable 与灰显原因（SOURCE_DISABLED/ROUTE_UNAVAILABLE/QUOTE_EXPIRED/SUPPLY_NOT_ENOUGH/QUOTE_VOIDED）；未选站 400。
- GET /api/contract（买家）：口径、toleranceBp、途损归属；禁止直读 status 列，复用 currentContracts。

## 业务数据与事务边界

- 到站价 = 出厂价 + 该货源地→所选站 ENABLED 线路 freight_fen_per_ton；自提运价 = 0、到站价 = 出厂价，收货站仅作自提目的地记录。
- 可选充要条件 R1.2：未过期 ∧ 货源地 ENABLED ∧ 线路 ENABLED ∧ remaining_kg > 0 ∧ 未作废。
- remaining_kg BETWEEN 0 AND supply_kg；扣减/回补与订单资金动作同一事务（订单模块调用本模块助手）。
- 有效期与作废仅约束新下单；已生成订单按快照继续履约。

## 界面状态

无页面改动；灰显原因、三行价格、自提锚点文案由本接口返回，前端产品变更负责展示。

## 复用与约束

沿用目录预置线路运价与 findIdentity；发布走幂等助手；金额整数分、重量整数 kg。
