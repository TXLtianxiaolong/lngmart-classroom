# Proposal

## Why

运营后台（/?page=ops-*）是运营产品：登记到账与冲正、账户与对账、流水与裁决、停滞处置。需求 §6.6 要求替换 ops-deposits / ops-accounts / ops-ledger 占位页，疑似重复警示、差额标红、证据并列与停滞时长等展示义务必须落到页面（FR-02/05/06/07 运营侧）。

## What Changes

- ops-deposits：登记到账表单（企业/付款单号/金额/回单引用/备注）+ 疑似重复警示确认 + 冲正入口（理由必填）+ 最近登记列表（含冲正关联）。
- ops-accounts：账户三值 + 停用/恢复（理由）+ 对账校验（I1/I2/I3 差额标红、流水重放结果）。
- ops-ledger：流水查询（五类型徽标、按单号/订单/企业过滤）+ CSV 导出 + 争议裁决工作台（双方证据并列、默认口径量、类别+理由+版本引用）+ 停滞订单列表（停滞时长、代确认/强制结算入口）。
- 交互质量：防重复点击、空态/错误/重试、刷新读回、390px。

## Capabilities

### New Capabilities

- `ops-trading-console` 覆盖运营产品的资金登记、对账管理与争议停滞处置页面。

### Modified Capabilities

无（替换 web/app.js 的 pending 占位）。

## Impact

依赖后端 funds/reconciliation/settlement/dispute 模块接口。web/app.js 及样式；沿用 design/tokens。验收记录桌面 + 390px 点验证据。
