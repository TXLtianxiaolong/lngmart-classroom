# Tasks

> **并行开发说明**：以下第 1–6 组任务拥有完全互斥的文件归属（见 `design.md` 并行分轨矩阵），可分配给最多 6 个 Agent 同步并行开发；第 7 组为最终单点汇合集成与全量验收。

## 1. [并行轨道 B1] 后端核心：意图解析与 Function Calling 路由

- [x] 1.1 新建 `server/ai/parser.js` 与 `server/ai/router.js`，按 `design.md` 冻结契约实现中文规则解析（货源匹配、十进制元转分、北京时间截止时间解析、吨数解析、卖家/买家意图分流）、`POST /api/ai/assistant` 鉴权（401/403/405/400/413/415）、截图元数据校验与只读工具调度器；编写 `tests/ai-parser.test.js` 并运行 `node --test tests/ai-parser.test.js`，验证各类中文句式解析、越权/非法输入拦截及路由调度契约。

## 2. [并行轨道 B2] 后端卖家工具集

- [x] 2.1 新建 `server/ai/seller-tools.js`，按 `design.md` 实现 `runSellerTool` 及 5 个只读/起草工具（`draft_quotes` 含停用拦截/替代提醒/异常低价/不可配送/超合同期校验与截图预设、`list_quotes`、`list_source_sites`、`list_routes`、`list_orders` 预留提示）；编写 `tests/ai-seller-tools.test.js` 并运行 `node --test tests/ai-seller-tools.test.js`，验证全部风控告警、零写库副作用及严格不泄露买家站点隐私字段。

## 3. [并行轨道 B3] 后端买家工具集

- [x] 3.1 新建 `server/ai/buyer-tools.js`，按 `design.md` 实现 `runBuyerTool` 及 4 个只读工具（`query_buyer_quotes` 含单站/多站最低到站价推荐、整数分预计货款与备款差额试算、截图预设与切站动作，`get_buyer_profile`、`list_delivery_addresses`、`list_buyer_orders` 预留提示）；编写 `tests/ai-buyer-tools.test.js` 并运行 `node --test tests/ai-buyer-tools.test.js`，验证到站价与备款整数分精度、合同/停用/过期过滤、拒绝越权发价及零写库副作用。

## 4. [并行轨道 F1] 前端共用底部悬浮 AI 对话框组件

- [x] 4.1 新建 `web/features/ai-dock.js` 与 `web/ai-dock.css`，按 `design.md` 实现 `mountAiDock`：底部紧凑悬浮入口与最高层级放大聊天浮窗（支持 `Esc`/收起按钮、同角色 `sessionStorage` 会话保持与跨角色隔离）、快捷指令、多轮消息流与 `toolCalls` 折叠标签、浏览器语音转文字及降级提示、截图点击/拖拽/粘贴预览与 5MB 校验、卖家草稿行内编辑与人工勾选确认发布（逐条调 `POST /api/quotes` 带 `Idempotency-Key`，只读禁用）以及买家切站/页面跳转按钮；运行 `pnpm exec eslint web/features/ai-dock.js` 验证无语法与规范问题。

## 5. [并行轨道 F2] 前端卖家端：列表优先 + `+` 发价弹窗 + 卖家壳层接入

- [x] 5.1 新建 `web/features/quote-modal.js` 实现 `+ 发布报价` 按钮与原生 `<dialog>` 模态弹窗（仅含启用货源、元/吨安全换算分、有效期校验与 `Idempotency-Key` 防重），更新 `web/features/seller-quotes.js` 移除顶部大块常驻表单、直接展示「已发布报价」列表并在工具栏挂载 `+ 发布报价`（只读隐藏）；更新 `web/app.js` 与 `web/index.html` 仅为 `seller` 角色挂载 `mountAiDock`（严禁在 `ops` 运营后台挂载）并在草稿发布后自动刷新报价列表；运行 `pnpm exec eslint web/app.js web/features/quote-modal.js web/features/seller-quotes.js` 验证通过。

## 6. [并行轨道 F3] 前端买家端：H5 壳层接入与收货站联动

- [x] 6.1 更新 `web/buyer/app.js`、`web/buyer/quotes.js`、`web/buyer/index.html` 与 `web/buyer/styles.css`，在买家 H5 全部页面挂载 `mountAiDock`（定位在 `.buyer-tabs` 上方并增加底部安全留白，确保 390px 窄屏无遮挡），实现 AI 推荐卡片点击「查看该站报价」直接切换当前收货站或跳转至 `/buyer/?page=quotes&deliveryAddressId=...`；运行 `pnpm exec eslint web/buyer/app.js web/buyer/quotes.js` 验证通过。

## 7. [汇合阶段 INT] 路由集成、端到端测试与双端浏览器验收

- [x] 7.1 在 `server/index.js` 注册 `POST /api/ai/assistant` 路由与新增前端静态资源映射（`/features/ai-dock.js`、`/features/quote-modal.js`、`/ai-dock.css`），更新 `tests/server.test.js` 并新建 `tests/ai-assistant-http.test.js`；运行 ESLint、Prettier、`pnpm spec:check` 与全部单元测试确认 100% 通过。
- [x] 7.2 在可运行服务（`http://127.0.0.1:3000`）上分别对卖家后台、买家 H5 与运营后台完成桌面（1280×800）及窄屏（390×844）浏览器实测：验证卖家报价页纯列表 + `+ 发布报价` 弹窗发价、卖家底部悬浮 AI 跨页聊天（查货源/查线路/查报价/查订单预留/自然语言与截图起草并确认发布刷新列表）、买家底部悬浮 AI 查价算备款与一键切站、运营后台无 AI 入口、390px 无遮挡与 0 控制台报错，记录完整验收证据。

## Workflow follow-up

- 待同学复核交付说明与浏览器实测结果后，执行 OpenSpec 归档。
