# Spec Delta

## Purpose

履约过程以版本化磅单与验封证据留痕，净重与比对由服务端计算，为结算与争议提供不可篡改的事实基础。

## ADDED Requirements

### Requirement: 派车报备与开始履约

配送单 SHALL 由卖家、自提单 SHALL 由买家报备车牌/司机/手机号；开始配送前 MUST 可修改且变更留痕，对单以最新报备为准；未报备 MUST 不能开始配送/提货（409 NOT_REGISTERED）。

#### Scenario: 报备可改

- **WHEN** 卖家接单后报备车辆并在开始配送前修改车牌
- **THEN** 修改成功、VEHICLE_CHANGED 事件留痕，双方详情显示最新报备；开始配送后状态 FULFILLING

#### Scenario: 未报备与角色错误

- **WHEN** 未报备直接开始配送，或自提单由卖家报备
- **THEN** 分别 409 NOT_REGISTERED 与 403，状态不变

### Requirement: 装货记录与上限校验

卖家 SHALL 登记装前/装后车重、磅单号与照片引用、装货时间、铅封号与封签照片；实装量 MUST 由服务端算差；实装 × 10000 ≤ 采购量 × (10000 + tolerance_bp) MUST 成立，超出返回 422 LOAD_EXCEEDS_CAP。

#### Scenario: 超装被拒

- **WHEN** 采购 20,000 kg（允差 30bp）的订单登记实装 20,500 kg
- **THEN** 422 LOAD_EXCEEDS_CAP，不生成履约版本；实装 20,000 kg 正常保存且 loadedKg=20,000

### Requirement: 买家卸货与验封登记

配送模式买家 SHALL 登记卸前/卸后车重、磅单与照片、卸货时间、卸货现场封号与验封结果（OK/ABNORMAL + 照片 + 异常说明）；实收量与封号比对 MUST 服务端计算、前端只读；封签异常 MUST 留证不阻断流程。

#### Scenario: 卸货新版本

- **WHEN** 买家对已装货的配送单登记卸货 19,900 kg 并验封 OK
- **THEN** 生成新履约版本、unload_recorded_by 为买家身份，卖家可见装卸重量与凭证；自提单无卸货字段

### Requirement: 提交结算量与撤回重提

卖家提交结算量 SHALL 等于合同口径磅单净重（settlement_source=ADJUDICATED 时取复核结算量），配送模式 MUST 已有买家卸货登记；买家确认前卖家 MUST 可撤回重提一次（新版本、旧值留痕）；履约记录按 (order_id, version) 追加不覆盖。

#### Scenario: 口径与前置校验

- **WHEN** 按装合同提交结算量 19,900 kg，或配送模式无卸货登记即提交
- **THEN** 分别 422 SETTLEMENT_BASIS_MISMATCH 与 409 UNLOAD_NOT_RECORDED，状态不变

#### Scenario: 异常提交不自动争议

- **WHEN** 验封 ABNORMAL 或超差订单卖家提交合规结算量
- **THEN** 订单到 PENDING_BUYER_CONFIRM 并带 seal_abnormal / over_tolerance 派生标记，不自动进入 DISPUTED

#### Scenario: 撤回重提一次

- **WHEN** 卖家在买家确认前撤回重提结算量，随后再次请求重提
- **THEN** 第一次生成新版本且旧版本可回查，第二次 409

### Requirement: 到站超时复盘标记

订单完成后系统 SHALL 按实际卸货/提货时间比对要求到站时间，超时订单派生 arrival_overdue 标记；该标记 MUST 仅复盘展示，无违约处理与资金动作。

#### Scenario: 超时与按时对照

- **WHEN** 一配送单以晚于要求到站时间的卸货时间完成，另一单按时完成
- **THEN** 前者详情带 arrival_overdue 标记，后者不带；两者均无违约处理，账务不受影响
