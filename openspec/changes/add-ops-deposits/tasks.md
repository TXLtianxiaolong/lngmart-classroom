# Tasks

> **并行开发说明**：第 1 组（后端）与第 2 组（前端）文件完全互斥，可分配给两个 Agent 同步并行开发；第 3 组为单点汇合集成与跨角色双端验收。

## 1. [并行轨道 B1] 后端 v5 迁移与到账登记服务

- [x] 1.1 新增 `server/migrations/005-deposits-ledger.sql` 并在 `server/database.js` 将 `classroomSchemaVersion` 升至 `5`，创建 `deposits` 与 `ledger_entries` 表及唯一约束；新建 `server/deposits.js` 实现 `createDeposit`（`POST /api/deposits`）与 `readDeposits`（`GET /api/deposits`），保证单事务原子写入到账、余额与 `DEPOSIT` 流水、同付款单号幂等防重与异单冲突拦截、角色/前置状态/只读与安全整数校验；编写 `tests/deposits.test.js` 并运行 `node --test tests/deposits.test.js`，验证新库与 v4 已有库无损升级、首次入账余额及流水一致、重复付款单账户只增一次、同单号异金额/异企业 409 冲突、越权与只读拦截及重启读回。

## 2. [并行轨道 F1] 前端运营「到账登记」页面与弹窗

- [x] 2.1 新建 `web/features/ops-deposits.js` 实现买家账户余额概览、可搜索的已登记到账列表及工具栏 `+ 登记到账` 原生 `<dialog>` 模态弹窗（仅可选已审核且账户正常买家、十进制元转分安全换算、提交防重、区分首次成功与重复单幂等提示、只读隐藏写入入口），并更新 `web/app.js` 替换 `ops-deposits` 的 `pending: true` 与启用刷新按钮（保持运营端不挂载 AI 助手）；运行 `pnpm exec eslint web/features/ops-deposits.js web/app.js` 验证无错误。

## 3. [汇合阶段 INT] 路由集成、测试与跨角色双端浏览器验收

- [x] 3.1 在 `server/index.js` 注册 `/api/deposits` 路由（仅允许 `GET`/`POST`）与 `/features/ops-deposits.js` 静态脚本，更新 `tests/server.test.js` 中仅与 `ops-deposits` 和 `/api/deposits` 相关的留白断言（保留 `seller-orders`、`ops-ledger`、`/api/orders`、`/api/ledger` 404 断言）；运行 ESLint、Prettier、`pnpm spec:check` 与全部单元测试确认全绿。
- [x] 3.2 在可运行服务（`http://127.0.0.1:3000`）上完成桌面（1280×800）与窄屏（390×844）端到端浏览器验收：运营在 `/?page=ops-deposits` 查空态、弹窗登记 `PAY-20261226-001` 到账 `100000` 元、刷新后读回、用同付款单号重复提交确认余额只增一次且出现明确提示、提交同单号异金额确认 409 报错拦截、切到 `/?page=ops-accounts` 与买家 H5 `/buyer/` 确认总余额与可用余额均一致为 `100,000.00` 元（且买家 AI 试算 20 吨备款显示余额充足），0 控制台报错，记录完整验收证据。

## Workflow follow-up

- 待同学复核交付说明与浏览器实测结果后，执行 OpenSpec 归档。
