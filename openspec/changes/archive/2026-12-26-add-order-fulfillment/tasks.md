# Tasks

## 1. Track B1：数据库 v7 迁移与履约状态机后端（可并行）

- [x] 1.1 新增 `server/migrations/007-order-fulfillment.sql` 并在 `server/database.js` 将 `classroomSchemaVersion` 升级至 `7`，支持空库初始化与 v6 既有库无损迁移；验证 `node --test tests/fulfillment.test.js` 中的全新空库与 v6 → v7 升级用例通过
- [x] 1.2 在 `server/orders.js` 扩展 `ORDER_SELECT`/`formatOrder` 并实现 `acceptOrder`、`startOrderFulfillment`、`fulfillOrder`（含角色归属校验、状态机守卫、只读拦截、合同结算口径裁决、`BigInt` 预计结算额计算及资金零变更保证），编写 `tests/fulfillment.test.js` 覆盖正常全流程、按装/按卸双口径、越权 401/403/404、跨步/重复 409、非法参数 400、只读 403 与重启持久性；验证 `node --test tests/fulfillment.test.js` 全部通过

## 2. Track F1：卖家后台履约操作与装卸凭证弹窗（可并行）

- [x] 2.1 新增 `web/features/fulfill-modal.js` 原生 `<dialog>` 组件，支持「提交装卸凭证」录入（装卸净重、装卸凭证号、可选车牌/铅封/备注、实时按合同口径预览结算量与预计结算额、客户端与服务端错误提示及防重复提交）与「查看交货记录」只读回看；验证语法与静态检查 `pnpm lint` 无报错
- [x] 2.2 更新 `web/features/seller-orders.js`，依据订单状态与 `catalogWritable` 渲染「接单」「开始配送」「提交装卸凭证」「查看交货记录」操作按钮、操作反馈条与局部列表刷新，并保留搜索与状态筛选；验证 `pnpm lint` 无报错

## 3. Track F2：买家 H5 配送进度/交货核对与 AI 订单摘要（可并行）

- [x] 3.1 更新 `web/buyer/orders.js` 与 `web/buyer/styles.css`，为买家订单卡片新增 4 步配送进度条（待接单 → 已接单 → 履约中 → 待买家确认）及交货与结算核对信息区块（装卸净重、装卸吨差、装卸凭证、车牌/铅封、合同结算口径、本单结算量与预计结算额），确保桌面与 390px 窄屏均无横向溢出；验证 `pnpm lint` 无报错
- [x] 3.2 更新 `server/ai/seller-tools.js`（`list_orders`）与 `server/ai/buyer-tools.js`（`list_buyer_orders`），在订单摘要中补充履约阶段、装卸净重、结算量、预计结算额与装卸凭证号（兼容旧库无履约列场景）；验证 `node --test tests/ai-seller-tools.test.js tests/ai-buyer-tools.test.js` 全部通过

## 4. Track INT：服务集成、边界回归与双端浏览器验收

- [x] 4.1 更新 `server/index.js` 注册 `/features/fulfill-modal.js` 静态脚本及 `POST /api/orders/{id}/accept`、`POST /api/orders/{id}/start`、`POST /api/orders/{id}/fulfill` 路由（非 POST 返回 405），更新 `tests/server.test.js` 与 `tests/orders.test.js` 的路由/版本断言（继续保持 `buyer-confirm`/`confirm`/`cancel`/`ledger` 为 404）；验证 `pnpm lint`、`pnpm spec:check` 及全部单元测试（除预存 Windows `location-data.test.js` 清理问题外）全部通过
- [x] 4.2 在运行中的 `http://127.0.0.1:3000` 上以桌面（1280×800）与窄屏（390×844）完成双端浏览器点验：卖家对真实 `ORD-001` 依次执行「接单」→「开始配送」→「提交装卸凭证（装货 20 吨 / 卸货 19.9 吨）」，核对状态为「待买家确认」、按装结算量 20 吨 / 100,000.00 元、买家冻结余额保持 100,000.00 元不变；买家 H5 核对 4 步进度条与交货记录；买卖双方实时 `k3.2-flash` AI 助手准确返回履约状态与交货核对详情；确认 0 控制台报错并保存截图证据
