# Design

## 接口

- confirm-receipt（买家，PENDING_BUYER_CONFIRM）：返回/记录补差授权（结算金额 > 冻结额时确认即授权从可用余额补扣）；超差单要求前端二次确认（服务端返回 overTolerance 标记与两种口径金额对照）。
- confirm-settlement（卖家，PENDING_SELLER_CONFIRM）：body 可选 mode=CAP；结算 ≤ 冻结走 R5.3；结算 > 冻结走 R5.4 三分支；不足且未选 CAP → 422 INSUFFICIENT_BALANCE 附缺口与封顶/补款选项。
- proxy-confirm（运营，PENDING_BUYER_CONFIRM 停滞）：凭装卸凭证代确认 → PENDING_SELLER_CONFIRM，无补差授权。
- force-settle（运营，PENDING_SELLER_CONFIRM 停滞）：按买家已确认的结算量执行同事务，可 mode=CAP。
- 角色隔离：替对方确认 403 FORBIDDEN_ROLE；跳过买家确认 409 INVALID_STATE。

## 业务数据与事务边界

最终确认/强制结算单事务：settled = U3(结算量 × 到站价) → 差额分支 → UPDATE accounts（reserved −= frozen_fen，total −= settled_fen）→ INSERT ledger(DEDUCT, released_fen=frozen_fen 全额, settlement_kg/unit_price 冗余, balance_after_fen) → UPDATE orders(COMPLETED, settled_fen, waived_fen) + event → COMMIT。

- R5.3：结算 ≤ 冻结，全额释放、只扣 settled，差额回可用（按卸例：释放 80,000、扣 79,600、可用 +400）。
- R5.4a：买家亲自确认含授权 ∧ 可用 ≥ 补差 → 自动补差，DEDUCT 留痕补差额。
- R5.4b：可用不足或代确认（无授权）→ CAP 封顶（settled=frozen、waived=结算−冻结）或等待补款（保持 PENDING_SELLER_CONFIRM + 待补款派生标记 + 缺口展示，补款后重试）。
- 幂等：重复最终确认只扣一次（部分唯一索引兜底），重复请求返回首次结果；账务不为负（CHECK 兜底），阻断时资金与冻结不变。

## 界面状态

无页面改动；确认页展示义务（口径对照 80,000/79,600、预计扣款授权文案、超差二次确认弹窗、三选项露出）由前端产品变更实现，本模块返回全部判定数据。

## 复用与约束

状态机守卫/幂等/U3 来自 trading-foundation；账户流水助手来自 funds-ledger；结算量与履约版本来自 fulfillment/dispute 模块；停滞时长由订单时间派生。
