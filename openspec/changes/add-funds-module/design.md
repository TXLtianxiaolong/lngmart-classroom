# Design

## 接口

- POST /api/deposits（运营）：buyerId、paymentRef、amountFen > 0 整数、receiptRef、note；首次 201；同键同载荷 200 原结果；同键改金额/企业 409 IDEMPOTENCY_CONFLICT（提示"该单号已登记为 X 元"）；账户停用 409 ACCOUNT_DISABLED；企业不存在 404。
- POST /api/deposits/:id/reverse（运营）：reason 必填；可用余额 ≥ 冲正金额否则 409 REVERSAL_INSUFFICIENT；已冲正 409 ALREADY_REVERSED；原流水保留。
- GET /api/deposits?paymentRef=（运营）：返回该笔到账与冲正关联。
- accountQuery(accountId)：{ totalFen, reservedFen, availableFen }，可用为派生值不落库；买家冻结明细 = 在途订单 frozen_fen 列表。

## 业务数据与事务边界

- 登记：INSERT deposits（payment_ref UNIQUE）→ UPDATE accounts.total → INSERT ledger(DEPOSIT, balance_after_fen) 同一 BEGIN IMMEDIATE 事务；唯一冲突走幂等载荷比对。
- 冲正：校验未冲正 ∧ 可用 ≥ 金额 → INSERT ledger(REVERSAL, reversal_of_id, 理由) → UPDATE accounts.total −= 金额 → 回填 deposits.reversed_by_id + account_events(REVERSAL) → COMMIT。
- 疑似重复警示：同企业 + 同金额 + 10 分钟内已有登记时返回需确认标记，运营确认后放行（不同单号是不同笔）。
- 流水追加式只增不改不删；金额恒正，方向由 type 表达。

## 界面状态

无页面改动；ops-deposits 与买家 profile 在 ops-console / buyer-h5 产品变更实现。

## 复用与约束

复用底座零余额账户与 readBuyer 三值；幂等助手来自 trading-foundation；I1 恒等式（总 = ΣDEPOSIT − ΣDEDUCT − ΣREVERSAL）由对账模块校验。
