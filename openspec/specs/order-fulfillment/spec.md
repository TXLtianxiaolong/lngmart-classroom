# order-fulfillment Specification

## Purpose

规范 LNG 配送订单的卖家接单、开始配送、装卸重量与凭证提交及按合同确定结算量的状态流转与展示行为，确保仅归属卖家可按序推进状态、结算量严格依合同口径由服务端计算且资金维持冻结待后续双方确认。

## Requirements

### Requirement: 卖家接单与开始配送状态推进

服务端 SHALL 提供 `POST /api/orders/{id}/accept` 与 `POST /api/orders/{id}/start`，仅允许已认证、处于可写实例且为订单归属方的卖家按顺序推进状态：`accept` 仅接受 `PENDING_ACCEPTANCE` 并转为 `ACCEPTED`（已接单）；`start` 仅接受 `ACCEPTED` 并转为 `IN_FULFILLMENT`（履约中），可选记录车牌号与铅封号。

#### Scenario: 卖家依次接单与开始配送并同步双方视图

- **WHEN** 卖家对归属本方的 `PENDING_ACCEPTANCE` 订单调用 `POST /api/orders/{id}/accept`
- **THEN** 返回 HTTP 200，订单状态变为 `ACCEPTED` 并记录 `acceptedAt`，买卖双方查询 `GET /api/orders` 均看到「已接单」
- **WHEN** 卖家接着对该订单调用 `POST /api/orders/{id}/start`
- **THEN** 返回 HTTP 200，订单状态变为 `IN_FULFILLMENT` 并记录 `startedAt`，买卖双方查询 `GET /api/orders` 均看到「履约中」，重启服务后状态持久保留

#### Scenario: 拒绝越权角色、非归属订单、跨步操作与只读模式

- **WHEN** 买家或运营调用 `accept` 或 `start` 返回 403，未认证返回 401，只读模式返回 403 `READ_ONLY`，不存在或非本卖家订单返回 404，非 `POST` 返回 405
- **WHEN** 卖家对 `PENDING_ACCEPTANCE` 直接调用 `start`，或对已接单订单重复调用 `accept`
- **THEN** 服务端返回 HTTP 409 `CONFLICT`，订单状态与时间节点保持不变

### Requirement: 卖家提交装卸凭证并按合同确定结算量

服务端 SHALL 提供 `POST /api/orders/{id}/fulfill`（首次提交，仅接受 `IN_FULFILLMENT` 状态并推进至 `PENDING_BUYER_CONFIRM`）与 `PUT /api/orders/{id}/fulfill`（买家确认前更正，仅接受 `PENDING_BUYER_CONFIRM` 状态并保持该状态）。两个接口均仅允许已认证、可写实例中的归属卖家提交实际装货净重（`loadedTons`）、实际卸货净重（`unloadedTons`）、装货凭证号（`loadingVoucherNo`）、卸货凭证号（`unloadingVoucherNo`）及可选车牌、铅封与备注。服务端 MUST 依据订单固化的合同结算口径确定或重算本单结算量（`LOADED_WEIGHT` 取装货净重，`UNLOADED_WEIGHT` 取卸货净重）与预计结算货款，且 MUST NOT 变更账户余额或冻结金额。

#### Scenario: 按装结算合同下提交装卸差异记录

- **WHEN** 卖家对合同为 `LOADED_WEIGHT`（按装结算）、锁定到站价 `500000` 分/吨的 `IN_FULFILLMENT` 订单提交 `loadedTons: 20`、`unloadedTons: 19.9`、`loadingVoucherNo: "LD-20261226-01"`、`unloadingVoucherNo: "UL-20261226-01"`
- **THEN** 返回 HTTP 200，订单状态变为 `PENDING_BUYER_CONFIRM`；服务端自动确定 `settlementTons = 20`（取装货净重）与 `settlementFen = 10000000`
- **AND** 账户总余额、冻结金额与可用余额均保持不变（资金仍处于冻结状态）；买家查询 `GET /api/orders` 可完整核对装货量、卸货量、装卸凭证号、合同结算口径与本单结算量

#### Scenario: 按卸结算合同与非法参数/非法状态拦截

- **WHEN** 订单合同为 `UNLOADED_WEIGHT` 且卖家提交 `loadedTons: 20`、`unloadedTons: 19.9`
- **THEN** 服务端自动确定 `settlementTons = 19.9` 与 `settlementFen = 9950000`
- **WHEN** `POST` 请求的订单未处于 `IN_FULFILLMENT`（如未开始配送或已提交过）、`PUT` 请求的订单未处于 `PENDING_BUYER_CONFIRM`（如尚未提交、买家已确认或已完成/已取消）或合同未约定结算方式
- **THEN** 返回 HTTP 409 `CONFLICT`，原订单数据不被覆盖
- **WHEN** 装卸重量非正数、超过两位小数/超上限，或装卸凭证号空白
- **THEN** 返回 HTTP 400 `INVALID_INPUT`，订单状态与原有凭证保持不变

#### Scenario: 买家确认前卖家修改已提交的装卸凭证并重算结算量

- **WHEN** 卖家对处于 `PENDING_BUYER_CONFIRM` 状态的归属订单调用 `PUT /api/orders/{id}/fulfill` 更正装卸重量、凭证号或车牌/铅封/备注
- **THEN** 返回 HTTP 200，订单保持 `PENDING_BUYER_CONFIRM`，服务端按合同结算口径重新计算 `settlementTons` 与 `settlementFen` 并更新交货记录，账户余额、冻结金额与资金流水保持不变
- **WHEN** 买家已确认进入 `PENDING_SELLER_CONFIRM` 或订单已完成，卖家再次调用 `PUT /api/orders/{id}/fulfill`
- **THEN** 返回 HTTP 409 `CONFLICT`，已确认的交货记录不被覆盖

### Requirement: 订单履约字段无损迁移

课堂 SQLite 数据库 SHALL 通过 v7 迁移为 `orders` 表增加履约时间、装卸净重、结算量、预计结算额与凭证字段，兼容全新空库与已有 v6 课堂库无损升级并 MUST 保留既有订单、报价、到账、流水与余额。

#### Scenario: v6 已有课堂库无损升级到 v7

- **WHEN** 使用已有待接单订单 `ORD-001` 与冻结余额的 v6 课堂数据库启动服务
- **THEN** 数据库无损升级到 v7，原 `ORD-001` 订单、锁价、冻结额与流水完好保留并可立即执行接单、配送与提交凭证

### Requirement: 卖家履约操作与买家配送进度核对体验

卖家后台 `/?page=seller-orders` SHALL 依据订单当前状态提供清晰的履约操作入口（接单、开始配送、弹窗提交装卸凭证、在待买家确认时修改凭证以及查看交货记录，只读模式隐藏写操作）；买家 H5 `/buyer/?page=orders` SHALL 展示配送进度与完整交货记录（装卸净重、吨差、凭证、结算方式、结算量与预计结算货款），并在桌面与 390px 窄屏宽度下均可正常使用。

#### Scenario: 卖家推进履约全流程且买家实时核对交货记录

- **WHEN** 卖家在 `/?page=seller-orders` 依次点击「接单」「开始配送」「提交装卸凭证」并在弹窗填写装卸重量与凭证提交
- **THEN** 每次提交防连点并刷新列表，状态依次显示「已接单」「履约中」「待买家确认」，刷新后保持一致
- **AND** 买家打开 `/buyer/?page=orders` 可见对应配送进度及完整的装卸净重、装卸凭证、按装结算口径、本单结算量与预计结算货款，桌面与 390px 窄屏均无横向溢出

#### Scenario: 卖家在待买家确认状态下通过弹窗修改已提交凭证

- **WHEN** 可写实例下订单处于 `PENDING_BUYER_CONFIRM`，卖家在 `/?page=seller-orders` 点击「修改凭证」
- **THEN** 弹窗预填当前已提交的装卸净重、凭证号、车牌、铅封与备注；修改后提交调用 `PUT /api/orders/{id}/fulfill`，列表与买家端立即同步最新交货记录与重算后的预计结算货款
