# Proposal

## Why

目前课堂底座已跑通任务 01（卖家发价、买家查价），但买家企业资金账户余额为 `0.00 元`，运营后台的「到账登记」（`/?page=ops-deposits`）仍为待实现占位，买家无法完成备款入账以进入后续选价下单。按[学生任务卡 02](../../../docs/student-tasks/README.md)实现运营登记到账闭环，使运营核对收款记录后按付款单号安全入账，且同一张付款单重复登记绝不重复加账，运营与买家看到的账户余额实时一致。

## What Changes

- **数据库 v5 迁移（`005-deposits-ledger.sql`）**：
  - 新增 `deposits` 表（持久化保存付款单号全局唯一 `payment_no`、买家企业、资金账户、正整数分到账金额 `amount_fen`、经办运营与入账时间）。
  - 同步新增 `ledger_entries` 资金流水表（在到账登记的同一事务内写入 `entry_type = 'DEPOSIT'` 流水及余额快照，兼顾任务 02 原子对账与后续任务 03/05/06 的冻结/扣款/流水查询扩展）。
  - 兼容全新空库初始化与已有 v4 课堂库无损升级，保留既有基础资料、报价与账户余额。
- **服务端到账接口（`server/deposits.js`）**：
  - `POST /api/deposits`：仅允许运营身份（且非只读模式）为已审核买家且处于 `ACTIVE` 状态的资金账户登记到账；以付款单号 `paymentNo` 做幂等防重——同单号同企业同金额返回 HTTP 200 原记录且**不重复加账**，同单号但企业或金额不同返回 HTTP 409 `CONFLICT`；首次有效登记在同一 `BEGIN IMMEDIATE` 事务内原子写入 `deposits`、增加 `accounts.total_fen`（`reserved_fen` 不变，故可用余额同步增加）并写入一条 `DEPOSIT` 流水，返回 HTTP 201。
  - `GET /api/deposits`：仅允许运营身份查询已登记到账记录列表（按入账时间倒序），支持前端核对与刷新读回。
- **运营后台「到账登记」页面（`/?page=ops-deposits`）**：
  - 替换待实现占位并启用顶部刷新按钮；保持运营端纯净风格（不接入 AI 悬浮助手）。
  - 主区域直接展示买家账户余额概览与「已登记到账」列表（支持按付款单号/企业搜索），工具栏提供 `+ 登记到账` 模态弹窗（`<dialog>`），支持选择买家、填写付款单号与实收金额（元转整数分安全换算），提交后即时刷新到账记录与账户余额，并与 `/?page=ops-accounts` 及买家 H5 `/buyer/` 余额保持完全一致。
- **保留其余未实现边界**：卖家「订单履约」、运营「资金流水」（`/api/ledger`）与买家「我的订单」仍保留待实现占位与 404 接口边界。

## Capabilities

### New Capabilities

- `deposits`: 覆盖运营登记买家到账、付款单号幂等防重与冲突拦截、账户余额与到账流水事务一致性、权限与只读边界、v5 数据库无损迁移及运营到账页面交互。

### Modified Capabilities

- `classroom-foundation`: 更新「保留课堂实现边界」与「卖家和运营交易准备页」，开放运营「到账登记」功能，保留运营「资金流水」、卖家「订单履约」与买家「我的订单」的待实现占位。

## Impact

- **服务端**：新增 `server/migrations/005-deposits-ledger.sql`、新增 `server/deposits.js`，更新 [server/database.js](../../../server/database.js) 与 [server/index.js](../../../server/index.js)。
- **前端**：新增 `web/features/ops-deposits.js`，更新 [web/app.js](../../../web/app.js)。
- **测试**：新增 `tests/deposits.test.js`，更新 [tests/server.test.js](../../../tests/server.test.js) 中仅与 `/api/deposits` 和 `ops-deposits` 相关的留白断言。
- **共享令牌与依赖**：复用现有 [web/tokens.css](../../../web/tokens.css) 与 `<dialog>` 模态弹窗样式，不新增第三方依赖。
