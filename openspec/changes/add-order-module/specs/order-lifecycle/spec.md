# Spec Delta

## Purpose

买家下单即冻结资金，待接单阶段双方各有退出通道，任何失败路径都不改变资金与可供量。

## ADDED Requirements

### Requirement: 下单校验与单事务冻结

买家下单 SHALL 在单事务内完成校验、订单快照、冻结、可供量扣减与 FREEZE 流水；预计货款 MUST 按 U3 取整，总余额不变；任一校验失败 MUST 不生成订单且资金与可供量不变。

#### Scenario: 课堂基准下单

- **WHEN** 已审核买家在合同生效、账户 ACTIVE、可用 80,000 元时下单 20 吨 × 到站价 4,000 元/吨
- **THEN** 返回 201，双方见同一 order_no（LNG-yyyymmdd-序号）、状态待接单；冻结 8,000,000 分、total 不变、可用 0，恰好一条 FREEZE

#### Scenario: 余额不足与超载量

- **WHEN** 可用余额不足时下单，或采购量超过单车额定载量 22,000 kg
- **THEN** 分别 422 INSUFFICIENT_BALANCE（附可用余额、缺口金额、补款指引）与 422 TRUCK_CAPACITY_EXCEEDED；无订单、三值与可供量不变

#### Scenario: 输入与范围校验

- **WHEN** 采购量 ≤ 0、要求到站时间早于当前，或站点/提货方式超出报价支持范围
- **THEN** 返回 422 VALIDATION_FAILED（输入格式类沿用底座 400 INVALID_INPUT），不生成订单，资金与可供量不变

#### Scenario: 下单幂等

- **WHEN** 同 requestId 重放、跨买家复用他人 requestId、同键改数量
- **THEN** 分别只一单一冻结、404、409 IDEMPOTENCY_CONFLICT

### Requirement: 待接单退出通道

买家 SHALL 可撤单、卖家 SHALL 可拒单，仅限 PENDING_ACCEPT；退出 MUST 释放冻结并回补可供量（RELEASE 流水 + 事件）；接单后撤单返回 409。

#### Scenario: 撤单复原

- **WHEN** 买家对待接单订单撤单
- **THEN** 状态 CANCELLED，可用余额恢复、可供量回补，流水一 FREEZE 一 RELEASE；卖家拒单效果相同（REJECTED）

#### Scenario: 接单后不可撤

- **WHEN** 卖家已接单后买家请求撤单
- **THEN** 409 INVALID_STATE，订单与资金不变

### Requirement: 卖家接单承诺

卖家接单页数据 SHALL 含收货站、采购量、提货方式、要求到站时间与报价时效；接单即视为承诺该时间（本期不做违约处理）；买家站点详情限制 MUST 仅约束下单前的报价/目录查询（P4），订单生成后卖家可见收货站。

#### Scenario: 接单读回

- **WHEN** 卖家查看待接单详情并接单
- **THEN** 详情含要求到站时间，接单后双方刷新均为已接单，事件留痕

### Requirement: 自提下单口径

自提订单 SHALL 运价为 0、到站价=出厂价，快照 MUST 固化强制按装结算（忽略合同按卸口径），收货站仅作自提目的地记录；下单前数据 MUST 含"强制按装、装后损耗自担"明示。

#### Scenario: 自提快照

- **WHEN** 买家对支持自提的报价下自提单
- **THEN** 快照 pickup_mode=SELF_PICKUP、settlement_basis=LOADED_WEIGHT、运价 0；三端详情正确区分提货方式
