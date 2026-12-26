# Tasks

## 1. OpenSpec 规划

- [x] 1.1 编写 proposal、design、lng-trading 增量规格与任务清单，运行 `node node_modules/@fission-ai/openspec/bin/openspec.js validate build-lng-trading-workflow --strict` 通过。

## 2. 后端基础与数据层

- [x] 2.1 新增 schema v4 迁移（`004-trading-workflow.sql/.js`）、数据库版本注册，验证新库初始化与 v3 旧库升级保留原记录与余额。
- [x] 2.2 新增 `server/errors.js`、`server/validation.js`、`server/trading/db.js`，实现金额/吨位/时间校验、事务与编号工具。
- [x] 2.3 新增 `server/trading/router.js` 并接入 `server/index.js`，支持鉴权、只读保护、JSON/二进制正文与统一错误结构。

## 3. 后端交易领域模块

- [x] 3.1 实现报价模块：发布、覆盖、修改留痕、卖家列表、买家按提货方式动态查价。
- [x] 3.2 实现到账模块：登记幂等/冲突、全额冲正、余额恒等式、到账与冲正流水；实现运营流水查询与对账摘要。
- [x] 3.3 实现下单模块：幂等请求号、按请求号查单、价格确认、余额与可供量校验、冻结与占用、接单、开始履约、超时关闭。
- [x] 3.4 实现车次履约模块：配送/自提车次增删改、核验、装货凭证、编号查重、铅封、在途、验封、卸货、自提限制。
- [x] 3.5 实现附件模块：类型魔数识别、5 MB 限制、落盘、用途与状态校验、鉴权读取。
- [x] 3.6 实现结算模块：交割版本、超量与超差校验、差异说明、买家确认/退回/版本校验、最终确认与运营关闭/代确认。
- [x] 3.7 实现订单详情按角色裁剪视图与卖家可见收货信息边界。

## 4. 前端产品化

- [x] 4.1 共享层：`web/trading-common.js`、`web/trading.css`、`web/features/trading-ui.js`、图标补充与静态资源注册。
- [x] 4.2 卖家后台：`seller-quotes` 报价管理（含修改记录）与 `seller-orders` 订单履约（车次、提交、最终确认）。
- [x] 4.3 运营后台：`ops-deposits` 到账与冲正、`ops-ledger` 流水与对账摘要、`ops-orders` 订单兜底。
- [x] 4.4 买家 H5：`quotes` 查价下单（配送/自提、请求号复用）、`orders` 列表与详情（确认、退回、版本校验、自提车次报备）。

## 5. 测试、验收与归档

- [x] 5.1 新增后端接口测试覆盖 S-01～S-06、权限、幂等、并发、版本校验、超时、附件、只读与旧库升级；替换原交易占位断言。
- [x] 5.2 运行 `pnpm format`、`pnpm lint`、`pnpm test` 与 `pnpm check` 全部通过。
- [x] 5.3 实际启动服务，通过 HTTP 与页面静态检查核对桌面与 390px 资源、角色入口与空态/失败提示；记录已验证范围。
- [x] 5.4 同步并归档 OpenSpec 变更：`openspec archive build-lng-trading-workflow --yes`，确认 `openspec validate --all --strict && openspec validate --archived --strict` 通过。
