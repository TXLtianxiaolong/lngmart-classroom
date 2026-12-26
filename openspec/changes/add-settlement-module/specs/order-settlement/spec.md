# Spec Delta

## Purpose

买家确认授权、卖家最终确认扣款，补差与停滞处置全部有出口，资金闭环一单一 DEDUCT 且账务不为负。

## ADDED Requirements

### Requirement: 买家确认收货与补差授权

买家 SHALL 在 PENDING_BUYER_CONFIRM 确认收货并记录补差授权；确认页数据 MUST 含合同口径、实装/实收、超差值与百分比、两种口径金额对照与预计扣款金额；超差单 MUST 要求二次确认。确认 MUST 不动资金。

#### Scenario: 确认读回

- **WHEN** 买家核对口径对照（按装 80,000 / 按卸 79,600）后确认收货
- **THEN** 状态 PENDING_SELLER_CONFIRM、冻结不变；结算 > 冻结时授权被记录，超差单返回二次确认要求

#### Scenario: 角色隔离

- **WHEN** 卖家替买家确认，或卖家跳过买家确认直接最终确认
- **THEN** 分别 403 FORBIDDEN_ROLE 与 409 INVALID_STATE，状态与资金不变

### Requirement: 最终确认单事务扣款

卖家最终确认 SHALL 单事务完成 U3 结算、解冻与扣款：reserved −= frozen_fen、total −= settled_fen，DEDUCT 流水含全额 released_fen、结算量/单价冗余与余额快照；重复确认 MUST 只扣一次款、一条 DEDUCT。

#### Scenario: 课堂基准结算

- **WHEN** 按装 20,000 kg 订单最终确认（到站价 4,000 元/吨）
- **THEN** COMPLETED，DEDUCT 8,000,000 分，total=0、reserved=0、可用 0；按卸 19,900 kg 则 DEDUCT 7,960,000 分、total=40,000 分、差额回可用

#### Scenario: 重复确认

- **WHEN** 同订单并发重复最终确认
- **THEN** 只扣一次款、一条 DEDUCT，重复请求返回首次结果

### Requirement: 补差三路径

结算金额 > 冻结额时系统 SHALL 按 R5.4 分支：买家亲自确认含授权且可用 ≥ 补差额则自动补差；否则卖家可选封顶结算（settled=frozen、waived_fen 留痕）或等待补款（保持待卖家确认 + 待补款标记 + 缺口展示，补款后重试）；任何情况下账务 MUST 不为负，阻断时资金与冻结不变。

#### Scenario: 自动补差

- **WHEN** 买家已授权且可用余额足以支付补差额，卖家最终确认
- **THEN** 扣款 = 结算金额（冻结 + 补差），DEDUCT 留痕补差额，订单完成

#### Scenario: 封顶与等待补款

- **WHEN** 可用不足时卖家分别选择 mode=CAP 与不选
- **THEN** CAP：settled=frozen、waived=结算−冻结留痕、订单完成；不选：422 附缺口与选项，订单保持待卖家确认并带待补款标记，运营补款后重试成功

### Requirement: 运营停滞处置

买家停滞时运营 SHALL 可代确认（PROXY_CONFIRM 事件，不产生补差授权）；卖家停滞时运营 SHALL 可按买家已确认的结算量强制结算（FORCE_SETTLE 事件，可 mode=CAP），账务与最终确认一致且仍守一单一 DEDUCT。

#### Scenario: 代确认无授权

- **WHEN** 运营代确认后卖家用可用余额充足的账户尝试自动补差
- **THEN** 不自动补差，只能封顶结算或等待补款；事件 PROXY_CONFIRM 留痕

#### Scenario: 强制结算一致

- **WHEN** 运营对停滞订单按买家已确认结算量强制结算
- **THEN** 账务与正常最终确认一致、FORCE_SETTLE 事件留痕、恰好一条 DEDUCT，不做强制退款
