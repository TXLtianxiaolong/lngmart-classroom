# Spec Delta

## Purpose

运营以流水、对账恒等式与账户状态管理核验资金账实一致，任何在途订单的停滞都可见可处置。

## ADDED Requirements

### Requirement: 流水与单据查询

运营 SHALL 按付款单号查一笔到账（含冲正关联）、按订单号查一次冻结 + 一次扣款或一次释放；流水 MUST 追加式只增不改不删、金额恒正、每条含交易后余额快照。

#### Scenario: 按单号核对

- **WHEN** 运营按订单号查询已完成订单流水
- **THEN** 恰好一 FREEZE 一 DEDUCT，DEDUCT 金额 = 结算金额（封顶时为冻结额且 waived 留痕），结算后本单不占用冻结

#### Scenario: CSV 导出

- **WHEN** 运营导出某企业流水 CSV
- **THEN** 导出内容与页面查询数据一致，含类型、金额与余额快照

### Requirement: 对账自动校验

系统 SHALL 按企业自动重算 I1（总 = ΣDEPOSIT − ΣDEDUCT − ΣREVERSAL）、I2（冻结 = ΣFREEZE − Σreleased − ΣRELEASE = Σ在途冻结）、I3（0 ≤ 冻结 ≤ 总），与账户三值比对并返回差额；SHALL 支持流水重放核验。

#### Scenario: 全程对账通过

- **WHEN** 课堂基准流程（到账 80,000 → 下单冻结 → 按装结算）完成后触发对账
- **THEN** 三值全 0，I1/I2/I3 全部通过，流水重放结果等于账户三值

#### Scenario: 差额可见

- **WHEN** 账户值与流水重算不一致
- **THEN** 返回各恒等式期望值、实际值与差额，供页面标红提示

### Requirement: 账户停用与恢复

运营 SHALL 可停用/恢复企业账户（理由必填、account_events 审计）；停用 MUST 禁新单与新到账，存量订单 MUST 允许完成结算，冲正 MUST 不受停用限制。

#### Scenario: 停用口径

- **WHEN** 账户停用后买家下新单、运营登记新到账，同时在途订单走最终确认
- **THEN** 新单与新到账 409 ACCOUNT_DISABLED，存量订单正常完结；恢复后新单与新到账可行

### Requirement: 停滞订单可见

运营 SHALL 查看停留在待买家确认/待卖家确认的订单列表与停留时长，作为代确认/强制结算的处置入口。

#### Scenario: 停滞列表

- **WHEN** 存在停留于两个确认态的订单时运营查询停滞列表
- **THEN** 返回订单、当前状态与停留时长，并标记可用的处置动作（代确认/强制结算）
