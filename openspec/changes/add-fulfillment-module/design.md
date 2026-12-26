# Design

## 接口

- vehicle：POST 报备 / PUT 修改（ACCEPTED 且未 dispatch；配送=卖家、自提=买家）；对单以最新报备为准，历史写事件。
- dispatch：ACCEPTED 且已报备 → FULFILLING；自提"开始提货"同接口。
- load（卖家，FULFILLING）：loadBeforeKg/loadAfterKg、loadTicketNo、loadTicketPhotoRef、loadedAt、sealNo、sealPhotoRef；loadedKg 服务端算差；实装 × 10000 ≤ 采购量 × (10000 + toleranceBp) 否则 422 LOAD_EXCEEDS_CAP。
- unload（买家，配送 FULFILLING 且已装货）：unloadBeforeKg/unloadAfterKg、unloadTicketNo、unloadTicketPhotoRef、unloadedAt、unloadSealNo、sealCheck(OK/ABNORMAL)、sealCheckPhotoRef、sealCheckNote；unloadedKg 与封号比对服务端计算；自提卸货字段 NULL。
- fulfillment（卖家）：提交结算量 → PENDING_BUYER_CONFIRM；结算量必须等于合同口径磅单净重（422 SETTLEMENT_BASIS_MISMATCH），settlement_source=ADJUDICATED 时取复核结算量；配送缺卸货 409 UNLOAD_NOT_RECORDED；resubmit=1 仅一次（FULFILLMENT_RESUBMIT 事件）。

## 业务数据与事务边界

- fulfillments PK(order_id, version)：装货、买家卸货、撤回重提都生成新版本，旧版本可回查；当前版本 = max(version)。
- 每次装卸/报备/提交写 order_events（含版本引用）；本模块不动资金。
- 验封异常或超差提交仍到 PENDING_BUYER_CONFIRM，订单带 seal_abnormal / over_tolerance 派生标记（原始磅单差值派生只读，裁决不消除）。
- 完成后比对实际卸货/提货时间与 requiredArrivalAt，超时派生 arrival_overdue（仅复盘展示）。

## 界面状态

无页面改动；表单、时间线、强提示与标记文案在前端产品变更实现，本模块返回全部派生值。

## 复用与约束

U4 助手与状态机守卫来自 trading-foundation；凭证为文本单号 + 本地图片引用；净重与封号比对前端只读。
