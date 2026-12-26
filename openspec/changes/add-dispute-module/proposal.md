# Proposal

## Why

FR-07（D1）要求一次异议 + 一次运营终局裁决，DISPUTED 唯一出口为裁决；FR-08 要求自提不开放重量异议、裁决仅 KEEP。争议全程不动资金，裁决结果直接决定结算量（R7.1–R7.8、R8.6、S3）。

## What Changes

- POST /api/orders/:id/dispute：买家一次异议（理由 + 证据必填）→ DISPUTED，货款继续冻结；重复异议 409 DISPUTE_ALREADY_OPEN、裁决后再异议 409 DISPUTE_FINAL；自提重量异议被拒。
- POST /api/orders/:id/dispute-evidence：双方补证追加（不改状态），证据互相可见。
- POST /api/orders/:id/resolve：运营终局裁决——默认合同口径量；KEEP/ADJUST（复核量必须落在 [min(实装,实收), max(实装,实收)]，越界 422）；偏离默认必选理由类别 + 凭证引用 + 履约版本引用；→ PENDING_BUYER_CONFIRM，settlement_source=ADJUDICATED；自提仅 KEEP。
- 裁决后买家只能确认收货（预计扣款按复核量重算并重新授权）；二次不服仅记录意见不阻断。

## Capabilities

### New Capabilities

- `measurement-dispute` 覆盖异议、补证、终局裁决与自提限制。

### Modified Capabilities

无。

## Impact

依赖 add-trading-foundation、add-fulfillment-module（版本引用）、add-order-module。新增 tests/measurement-dispute.test.js；结算模块按 ADJUDICATED 复核量结算；运营裁决工作台在 ops-console 产品变更实现。
