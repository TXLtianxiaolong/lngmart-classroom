# Design

## 接口

- dispute（买家，PENDING_BUYER_CONFIRM）：reason + evidence 引用必填 → INSERT disputes(order_id UNIQUE, OPEN) + dispute_evidence(party=buyer) → orders(DISPUTED) + event。
- dispute-evidence（买家/卖家，DISPUTED）：追加 dispute_evidence（party_role/kind/ref/note），状态不变；双方证据互相可见。
- resolve（运营，DISPUTED 唯一出口）：resolution=KEEP/ADJUST、resolvedSettlementKg、reasonCategory（磅单差错/封签异常/偷液证据，偏离默认必填）、凭证引用、fulfillmentVersion；默认值 = 合同口径量；ADJUST 越界 422 RESOLUTION_OUT_OF_RANGE；自提任何 ADJUST 422。

## 业务数据与事务边界

裁决单事务：校验 OPEN ∧ 区间 ∧ 类别 → UPDATE disputes(RESOLVED, resolver, resolution_note) → UPDATE orders(settlement_source=ADJUDICATED, dispute_id, settlement_kg=复核量, 回 PENDING_BUYER_CONFIRM) → event → COMMIT；不动账户与流水。

- disputes.order_id UNIQUE 保证每单至多一次异议；status OPEN/RESOLVED。
- 超差 over_tolerance 为原始磅单差值派生只读，裁决不消除；裁决理由对买卖双方展示。
- 裁决后确认：预计扣款按复核结算量重算并重新授权；二次不服记录意见（dispute_evidence 追加 note），不再阻断。
- 自提：重量异议 422 拒绝；凭证真实性/铅封异常可异议一次，裁决仅 KEEP。

## 界面状态

无页面改动；买家异议入口、双方证据并列与裁决表单在前端产品变更实现。

## 复用与约束

状态机守卫来自 trading-foundation（S3：DISPUTED 唯一出口）；履约版本来自 fulfillment；U4 超差判定只读复用。
