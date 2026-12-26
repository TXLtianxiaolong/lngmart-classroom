# Proposal

## Why

FR-02 要求运营登记到账与错账冲正（D5），且买家/卖家/运营三端余额必须出自同一 accountQuery。资金模块是下单冻结与结算扣款的前置（R2.1–R2.6、R6.3、N2/N3）。

## What Changes

- POST /api/deposits：登记到账，paymentRef 全局唯一幂等 + 载荷校验；疑似重复（同企业同金额 10 分钟内）警示确认；账户非 ACTIVE 拒绝。
- POST /api/deposits/:id/reverse：红字冲正——等额反向、关联原 deposit、理由必填、可用余额校验；一笔到账至多冲正一次；不受账户停用限制。
- GET /api/deposits?paymentRef=：按单号查到账（含冲正关联）。
- 统一 accountQuery（总/冻结/可用三值）供三端复用；/api/bootstrap 买家数据新增在途冻结明细。
- DEPOSIT/REVERSAL 流水与账户同一事务，含 balance_after_fen 快照；account_events 审计。

## Capabilities

### New Capabilities

- `funds-ledger` 覆盖到账登记、冲正、余额三值一致与冻结明细。

### Modified Capabilities

无。

## Impact

依赖 add-trading-foundation。server/index.js 注册 3 个端点 + accountQuery 助手；新增 tests/funds-ledger.test.js。订单/结算模块复用本模块的账户与流水写入助手。
