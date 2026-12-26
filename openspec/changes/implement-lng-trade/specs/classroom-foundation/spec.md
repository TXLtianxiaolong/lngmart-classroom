## MODIFIED Requirements

### Requirement: 保留课堂实现边界

系统 SHALL 沿用课堂身份与预置数据，读操作无交易副作用。

#### Scenario: 使用刚发放的初始项目

- **WHEN** 用户刷新交易菜单
- **THEN** 读回当前角色的数据，不重复提交

### Requirement: 卖家和运营交易准备页

后台 SHALL 沿用四个交易菜单及地址。

#### Scenario: 卖家定位报价与配送任务

- **WHEN** 卖家打开报价或订单履约
- **THEN** 可发布报价或处理自己的订单

#### Scenario: 运营定位到账与台账任务

- **WHEN** 卖家切至运营
- **THEN** 发价和履约数据撤下，运营可登记到账、查询流水

### Requirement: 买家交易准备页

买家 SHALL 默认打开资料，保留报价和订单标签。

#### Scenario: 首次打开报价和下单

- **WHEN** 买家打开报价
- **THEN** 可按站查价并选价下单

#### Scenario: 定位订单及交割任务

- **WHEN** 买家打开订单
- **THEN** 只显示本企业订单，无订单时提示先选价
