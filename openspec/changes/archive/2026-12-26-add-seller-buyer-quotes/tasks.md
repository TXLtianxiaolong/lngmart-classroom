# Tasks

## 1. 数据库迁移与报价表

- [x] 1.1 新增 `server/migrations/004-quotes.sql` 并在 `server/database.js` 将 `classroomSchemaVersion` 升至 `4`，创建 `quotes` 表及索引；编写 `tests/quotes.test.js` 迁移用例并运行 `node --test tests/quotes.test.js`，验证新库初始化与已有 v3 课堂库（含自定义地点与余额）无损升级到 v4 后原数据不变。

## 2. 报价服务端接口与权限校验

- [x] 2.1 新建 `server/quotes.js` 实现卖家发布报价（`POST /api/quotes`）、卖家查询本方报价（`GET /api/quotes`）及买家按收货站查价（`GET /api/quotes?deliveryAddressId=...`），并在 `server/index.js` 注册路由与静态脚本映射（`/features/seller-quotes.js`、`/buyer/quotes.js`）。
- [x] 2.2 在 `tests/quotes.test.js` 补充完整接口测试并更新 `tests/server.test.js` 中仅与报价相关的留白断言（保留订单、到账、流水留白断言）；运行 `node --test tests/quotes.test.js tests/server.test.js`，验证发价持久化与重启读回、到站价整数分计算、换站筛选、停用货源/停用线路/过期报价/过期合同过滤、卖家隐私边界、只读模式与角色越权失败路径。

## 3. 卖家后台发布报价页面

- [x] 3.1 新建 `web/features/seller-quotes.js` 并在 `web/app.js` 接入 `seller-quotes` 页面及刷新按钮（同步调整必要样式），提供仅限启用货源地的发价表单（元/吨安全换算整数分、有效期校验、提交防重与只读禁用）及已发布报价列表（含状态、可用启用线路数、空态与错误重试）。验证方式：在桌面与 390px 宽度浏览器访问 `http://127.0.0.1:3000/?page=seller-quotes`，依次确认空态、发价成功、刷新后读回、表单非法输入提示、失败重试与键盘焦点可见。

## 4. 买家 H5 采购报价页面

- [x] 4.1 新建 `web/buyer/quotes.js` 并更新 `web/buyer/app.js` 与 `web/buyer/styles.css`，移除 `quotes` 标签待实现占位，实现收货站切换（同步 URL 与取消在途请求）、出厂价/运费/到站价与有效期展示，以及无报价空态、加载态和失败重试。验证方式：在桌面与 390px 宽度浏览器访问 `http://127.0.0.1:3000/buyer/?page=quotes`，验证查看到卖家已发布报价及三项价格计算无误、切换收货站重新查价、空态提示、错误恢复与底部导航不遮挡内容。

## 5. 全量集成验证与点验留证

- [x] 5.1 运行 `pnpm check` 确认设计令牌、格式化、ESLint、OpenSpec 严格校验及全部单元测试通过，并在可运行服务上完成卖家后台与买家 H5 在桌面及 390px 视口下的端到端浏览器联调点验（含角色切换隔离、刷新读回与失败恢复），记录完整验收结果。

## 6. 业务评审修订（重发覆盖、停用作废与不可配送状态）

- [x] 6.1 扩展 `server/migrations/004-quotes.sql`、`server/database.js`、`server/quotes.js` 与 `server/catalog.js`：增加报价持久化状态（`ACTIVE`/`SUPERSEDED`/`REVOKED`）与 `Idempotency-Key` 幂等防重；同货源重发自动将旧有效价置为 `SUPERSEDED`；停用货源在同一事务内永久作废旧有效价（`REVOKED`）；校验卖家存在生效合同且有效期不晚于合同北京时间到期日终；卖家列表对无线路/合同失效显示 `UNROUTABLE`（不可配送）。运行 `node --test tests/quotes.test.js` 覆盖上述全部正反向用例。
- [x] 6.2 更新 `web/features/seller-quotes.js`：发价请求携带并复用草稿级 `Idempotency-Key`（表单变更或发布成功后刷新），并在表格中准确渲染「有效中」「不可配送」「已替代」「已作废」「已过期」「货源已停用」状态；在浏览器中实测同货源先发 4000 再发 4800（旧价变已替代、买家仅见 4800），并运行 ESLint、Prettier、OpenSpec 严格校验与单元测试确认全绿。

## Workflow follow-up

- 待同学复核交付说明与浏览器点验证据后，勾选任务并执行 OpenSpec 归档。
