# Tasks

> **并行开发说明**：第 1–4 组任务拥有完全互斥的文件归属（见 `design.md` 并行分轨矩阵），可分配给 4 个 Agent 同步并行开发；第 5 组为单点汇合集成与跨三角色双端验收。

## 1. [并行轨道 B1] 后端 v6 迁移与订单核心服务

- [x] 1.1 新增 `server/migrations/006-orders.sql` 并在 `server/database.js` 将 `classroomSchemaVersion` 升至 `6`，创建 `orders` 表及索引；新建 `server/orders.js` 实现 `createOrder`（`POST /api/orders`）与 `readOrders`（`GET /api/orders`），支持瞬时锁价、`BigInt` 精确计算预计货款、余额不足返回 409 `INSUFFICIENT_BALANCE`、单事务原子建单 + 增加 `reserved_fen` + 写入 `FREEZE` 流水、`Idempotency-Key` 防重以及买卖双方各自归属查询；编写 `tests/orders.test.js` 并运行 `node --test tests/orders.test.js`，验证新库与 v5 旧库无损升级、下单冻结与余额/流水一致、余额不足不建单不变额、幂等防重与冲突、过期/停用拦截、锁价不受后续调价影响及重启读回。

## 2. [并行轨道 B2] 悬浮 AI 助手订单查询工具接入真实数据

- [x] 2.1 更新 `server/ai/seller-tools.js`（`list_orders`）与 `server/ai/buyer-tools.js`（`list_buyer_orders`），改为只读查询真实 `orders` 表并返回归属订单明细（订单号、状态、吨数、预计货款与跳转动作），无订单时给出清晰空态提示；更新 `tests/ai-seller-tools.test.js` 与 `tests/ai-buyer-tools.test.js` 并运行 `node --test tests/ai-seller-tools.test.js tests/ai-buyer-tools.test.js` 验证空态、有单展示与跨主体隔离。

## 3. [并行轨道 F1] 前端买家端：选价下单弹窗与「我的订单」页

- [x] 3.1 新建 `web/buyer/order-modal.js`（原生 `<dialog>` 选价下单弹窗，含实时 `BigInt` 预计货款与剩余可用余额试算、余额不足预警、草稿级 `Idempotency-Key` 防重与提交后订单号反馈）与 `web/buyer/orders.js`（买家「我的订单」卡片列表，含加载/空态/错误重试），更新 `web/buyer/quotes.js`（卡片增加「选此报价下单」按钮，只读隐藏）、`web/buyer/app.js`（开放 `orders` 标签并传刷新余额回调）与 `web/buyer/styles.css`；运行 `pnpm exec eslint web/buyer/order-modal.js web/buyer/orders.js web/buyer/quotes.js web/buyer/app.js` 验证无错误。

## 4. [并行轨道 F2] 前端卖家端：「订单履约」列表页

- [x] 4.1 新建 `web/features/seller-orders.js`（复用 `searchableList` 展示归属本卖家的订单号、状态「待接单」、买家企业、货源地、收货站、采购吨数、到站价、预计货款、要求到站时间与下单时间）并更新 `web/app.js` 替换 `seller-orders` 的 `pending: true` 并开启顶部刷新按钮；运行 `pnpm exec eslint web/features/seller-orders.js web/app.js` 验证无错误。

## 5. [汇合阶段 INT] 路由集成、测试同步与跨三角色双端浏览器验收

- [x] 5.1 在 `server/index.js` 注册 `/api/orders` 路由（仅允许 `GET`/`POST`）与新增静态脚本（`/buyer/order-modal.js`、`/buyer/orders.js`、`/features/seller-orders.js`），更新 `tests/server.test.js`、`tests/catalog.test.js`、`tests/deposits.test.js` 与 `tests/ai-assistant-http.test.js` 中对应的留白与版本断言（保留 `/api/orders/{id}/*` 与 `/api/ledger` 404 断言）；运行 ESLint、Prettier、`pnpm spec:check` 与全量单元测试确认全绿。
- [x] 5.2 在可运行服务（`http://127.0.0.1:3000`）上完成桌面（1280×800）与窄屏（390×844）跨三角色端到端浏览器验收：买家先尝试提交超余额吨数（如 25 吨预计 125,000 元 > 可用 100,000 元）验证清晰报错且不建单、余额不变；再提交 20 吨（预计 100,000.00 元）成功生成 `ORD-001`；分别在买家「我的订单」、卖家「订单履约」及双方悬浮 AI 助手核对相同订单号 `ORD-001` 与「待接单」状态；在买家「资料」与运营「企业账户」核对总余额 `100,000.00` 不变、冻结 `100,000.00`、可用 `0.00`；刷新读回且 0 控制台报错，记录完整验收证据。

## Workflow follow-up

- 待同学复核交付说明与浏览器实测结果后，执行 OpenSpec 归档。
