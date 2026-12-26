## ADDED Requirements

### Requirement: 资金时间线

系统 SHALL 支持以下规则。按订单展示冻结、补冻、解冻和扣款的时间、金额和凭据，按角色限制可见范围。

#### Scenario: 资金时间线核验

- **WHEN** 运营核查更正后完成的订单
- **THEN** 可沿序列还原冻结与唯一扣款，取消订单无扣款
