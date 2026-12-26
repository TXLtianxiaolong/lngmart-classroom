# Spec Delta

## Purpose

运营登记到账与红字冲正后，企业账户与流水始终一致，三端余额同源可核对。

## ADDED Requirements

### Requirement: 登记到账幂等入账

运营 SHALL 按付款单号登记实际到账金额，登记与 DEPOSIT 流水同一事务且含交易后余额快照；payment_ref MUST 全局唯一，重复登记（含并发）只入账一次，载荷不一致返回 409 IDEMPOTENCY_CONFLICT。

#### Scenario: 正常登记三端一致

- **WHEN** 运营为课堂买家 A 登记付款单号到账 80,000 元
- **THEN** total=8,000,000 分、可用同额，买家端与运营端三值一致，流水含 balance_after_fen

#### Scenario: 重复与冲突

- **WHEN** 同单号并发重复提交，或同单号改金额/改企业重提
- **THEN** 只入账一次、流水一条；改载荷返回 409 并提示该单号已登记的原金额

#### Scenario: 输入校验失败

- **WHEN** 到账金额 ≤ 0 或非整数分
- **THEN** 返回 422 VALIDATION_FAILED（输入格式类沿用底座 400 INVALID_INPUT），不产生入账与流水

#### Scenario: 停用与疑似重复

- **WHEN** 账户非 ACTIVE 时登记，或同企业同金额 10 分钟内再次提交不同单号
- **THEN** 前者 409 ACCOUNT_DISABLED；后者返回疑似重复警示，运营确认后放行入账

### Requirement: 错账红字冲正

运营 SHALL 对已登记到账发起等额反向 REVERSAL：关联原 deposit、理由必填、原流水保留；前提可用余额 ≥ 冲正金额，一笔到账至多冲正一次；冲正 MUST 不受账户停用限制。

#### Scenario: 冲正复原

- **WHEN** 运营对误登的 80,000 元到账填写理由发起冲正
- **THEN** 总余额恢复原值，原流水与冲正流水均可查、理由留痕，可用新单号重新登记

#### Scenario: 冲正被拒

- **WHEN** 可用余额不足（钱已冻结或已扣款）时冲正，或对同一笔到账第二次冲正
- **THEN** 分别返回 409 REVERSAL_INSUFFICIENT 与 409 ALREADY_REVERSED，账户与流水不变

### Requirement: 余额三值与在途冻结明细

三端余额 SHALL 出自同一 accountQuery：总余额、冻结金额、可用余额（派生 = 总 − 冻结，不落库）；买家 SHALL 能查看本企业在途订单冻结明细。

#### Scenario: 冻结明细读回

- **WHEN** 买家存在在途冻结订单时打开资料页数据接口
- **THEN** 返回三值与逐单冻结明细，冻结合计等于 reserved_fen，刷新后一致
