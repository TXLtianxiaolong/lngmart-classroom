# Design

## 接口

本变更不新增业务端点，提供模块共用助手：

- `moneyFen(unitPriceFenPerTon, quantityKg)`：U3 金额 = round(单价分/吨 × kg ÷ 1000)，下单与结算必须同式。
- `overTolerance(loadedKg, unloadedKg, basisKg, toleranceBp)` / `withinLoadCap(loadedKg, quantityKg, toleranceBp)`：U4 整数交叉相乘，等于阈值算偏差内/上限内。
- `assertTransition(order, action, actorRole)`：仅放行 §6.3 动作×角色×状态表，其余 409 INVALID_STATE；目标状态重放例外见 idempotentReply。
- `appendOrderEvent(db, {...})`：迁移与关键数据提交统一写 order_events（操作者、角色、动作、前后状态、数据版本引用）。
- `idempotentReply(existing, payload, ownerMatch)`：键命中先校验归属（非本主体 404）→ 载荷不一致 409 IDEMPOTENCY_CONFLICT → 一致返回首次结果 200。状态类动作：已处于目标状态返回当前订单 200，否则 409 INVALID_STATE。

## 业务数据与事务边界

- 迁移 004 单事务建表；ledger_entries 建 5 个部分唯一索引（FREEZE/DEDUCT/RELEASE 按 order_id、DEPOSIT 按 payment_ref、REVERSAL 按 reversal_of_id）与 CHECK（DEPOSIT/REVERSAL 必有 payment_ref/关联且 order_id 为 NULL；FREEZE/DEDUCT/RELEASE 相反）。
- orders：order_no UNIQUE（LNG-yyyymmdd-序号）、UNIQUE(buyer_id, request_id)、价格/口径/允差/单车载量快照（R3.6）、settlement_source(CONTRACT/ADJUDICATED)、waived_fen 默认 0；over_tolerance、seal_abnormal、arrival_overdue、待补款为派生只读不落列。
- fulfillments PK(order_id, version) 追加不覆盖，当前版本 = max(version)。
- disputes.order_id UNIQUE（每单至多一次异议）；contracts.tolerance_bp CHECK >= 0。
- 关联写入一律 BEGIN IMMEDIATE；accounts CHECK（total ≥ 0，0 ≤ reserved ≤ total）为最后防线。

## 界面状态

无页面改动；页面在三个前端产品变更中实现。

## 复用与约束

沿用 findIdentity、readBody/fields 校验、错误格式 { error: { code, message } } 与底座 401/404/405/400/413/415；业务校验 422；新写接口统一 READ_ONLY 403。预置 ID 与课堂身份不变。
