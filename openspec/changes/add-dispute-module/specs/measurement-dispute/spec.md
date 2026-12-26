# Spec Delta

## Purpose

计量争议以一次异议与一次终局裁决收敛，证据双方互见、裁决不动资金，结算量以裁决结果为准。

## ADDED Requirements

### Requirement: 买家一次异议

买家 SHALL 在 PENDING_BUYER_CONFIRM 发起至多一次异议（理由 + 证据引用必填）→ DISPUTED，货款继续冻结；重复异议 MUST 409 DISPUTE_ALREADY_OPEN，裁决后再异议 MUST 409 DISPUTE_FINAL；自提单重量异议 MUST 被拒绝。

#### Scenario: 异议进入复核

- **WHEN** 买家对超差订单填写理由与证据发起异议
- **THEN** 状态 DISPUTED、冻结不变、无额外资金流水，disputes 记录 OPEN 且证据含 party=buyer

#### Scenario: 异议次数限制

- **WHEN** DISPUTED 中再次异议，或裁决后买家再次异议，或自提单发起重量异议
- **THEN** 分别 409 DISPUTE_ALREADY_OPEN、409 DISPUTE_FINAL 与 422 VALIDATION_FAILED 拒绝（该码为 §6.4 未列情形的补充约定），状态与资金不变

### Requirement: 补证不改状态

争议期间双方 SHALL 可追加凭证/说明（dispute_evidence），订单状态 MUST 保持 DISPUTED；双方证据 MUST 互相可见；DISPUTED 唯一出口为运营裁决。

#### Scenario: 卖家补证

- **WHEN** 卖家在 DISPUTED 追加磅单说明与照片引用
- **THEN** 证据追加成功、状态不变，买家可见该证据；除裁决外任何动作不能使订单离开 DISPUTED

### Requirement: 运营终局裁决

运营裁决 SHALL 默认维持合同口径量；ADJUST 复核结算量 MUST 落在 [min(实装,实收), max(实装,实收)] 区间（越界 422 RESOLUTION_OUT_OF_RANGE），裁决 MUST 引用履约记录版本号；偏离默认 MUST 另选理由类别并附凭证引用；裁决 → PENDING_BUYER_CONFIRM、settlement_source=ADJUDICATED，理由对买卖双方展示，MUST 不动账户与流水；自提裁决仅可 KEEP。

#### Scenario: 裁决继续交割

- **WHEN** 运营对 DISPUTED 订单按默认口径量裁决 KEEP
- **THEN** 订单回 PENDING_BUYER_CONFIRM，双方可见裁决理由，冻结不变；买家确认后按口径量完成结算

#### Scenario: 越界与缺类别

- **WHEN** ADJUST 复核量超出装卸净重区间，或偏离默认量未选理由类别，或自提单提交任何 ADJUST
- **THEN** 均被拒绝（422），争议保持 OPEN、资金不变

### Requirement: 裁决后确认与标记保留

裁决后买家 SHALL 只能确认收货，预计扣款 MUST 按复核结算量重算并重新授权；二次不服仅记录意见不阻断；over_tolerance 原始标记 MUST 永久保留，裁决不消除。

#### Scenario: 复核量结算

- **WHEN** 裁决 ADJUST 指定复核量后买家确认、卖家最终确认
- **THEN** 结算金额 = U3(复核量 × 到站价)，over_tolerance 标记仍展示，二次不服意见留痕但流程继续
