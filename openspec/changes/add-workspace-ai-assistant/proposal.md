# Proposal

## Why

当前卖家后台与买家 H5 仍以传统页面表单与手动切换为主，卖家发价页上方占据了大块常驻表单，且跨页面查询报价、货源地、配送线路、合同与余额时需要反复跳转。为确立“AI 交互为主 + 列表优先 + `+` 弹窗手动兜底”的现代工作台形态，并在无外部大模型 API 的条件下通过本地模拟 Function Calling 跑通端到端体验，同时便于多 Agent 按端按模块并行开发，需要规划一套清晰拆分的跨页悬浮 AI 助手与页面简化变更。

## What Changes

- **卖家后台与买家 H5 底部悬浮 AI 对话框（最高交互优先级，运营后台不接入）**：
  - 在卖家后台（`/` 卖家全部页面）与买家 H5（`/buyer/` 全部页面）底部挂载共用悬浮对话框入口；运营后台（`ops`）保持纯净，不加载 AI 悬浮组件。
  - 默认收起为底部悬浮入口（买家端自动避让底部导航栏），点击后以高于侧栏、表格与地图的层级展开多轮聊天浮窗，支持自然语言、浏览器语音转文字（不支持时友好降级）、截图上传（点击/拖拽/粘贴预览）以及 `Esc`/按钮收起；同角色切页保持对话，切换角色自动隔离清空。
- **页面列表优先 + `+` 弹窗兜底**：
  - **卖家「发布报价」页（`/?page=seller-quotes`）**：移除顶部大块常驻发价表单，主区域直接展示「已发布报价」列表；工具栏新增简洁的 `+ 发布报价` 按钮，点击弹出 `<dialog>` 模态弹窗（风格与现有「货源地」新增弹窗一致），保留完整手动发价与防重兜底。
  - 卖家「货源地」「配送线路」与买家 H5 维持列表优先与现有 `+` 弹窗；未实现的「订单履约」「我的订单」及运营菜单保持待实现边界。
- **本地模拟 Function Calling 后端架构（按模块拆分，零外部 API）**：
  - 新增统一只读接口 `POST /api/ai/assistant`，按 `router/parser`、`seller-tools`、`buyer-tools` 三个无冲突后端模块拆分，每条回复显式标注 `mode: "preset"` 与实际调用的工具记录 `toolCalls`，**绝不直接写入数据库**。
  - **卖家工具集**：`draft_quotes`（文字/语音/截图起草 1~N 条报价草稿并叠加停用拦截、替代提醒、异常低价预警、不可配送与合同到期校验，聊天卡片中人工审核微调后一键调 `POST /api/quotes`）、`list_quotes`、`list_source_sites`、`list_routes`（严守隐私边界，不返回买家站点明细）、`list_orders`（预留订单契约并如实告知待实现）。
  - **买家工具集**：`query_buyer_quotes`（查价/比价、最低到站价推荐、按吨数整数分试算预计货款与还需备款额、支持一键切站查看）、`get_buyer_profile`、`list_delivery_addresses`、`list_buyer_orders`（预留订单契约并如实告知待实现）；拒绝买家越权发价。
- **多 Agent 并行拆解**：
  - 在 `design.md` 中冻结跨模块接口与组件挂载契约；在 `tasks.md` 中按「后端 3 模块 + 前端 3 端模块 + 最终集成验收」划分文件零重叠的并行工作流。

## Capabilities

### New Capabilities

- `workspace-ai-assistant`: 覆盖卖家与买家共用的底部悬浮高优先级 AI 对话框、多模态输入（文本/语音/截图）、本地模拟 Function Calling 调度接口、卖家工具集与发价草稿人工确认发布、买家工具集与备款试算、角色隐私隔离及运营端不挂载边界。

### Modified Capabilities

- `quotes`: 更新卖家发价与买家查价页面体验，将卖家「发布报价」页升级为列表优先 + `+ 发布报价` 模态弹窗模式，并与底部悬浮 AI 助手联动刷新及切站。

## Impact

- **后端（按模块拆）**：新增 `server/ai/parser.js`、`server/ai/router.js`、`server/ai/seller-tools.js`、`server/ai/buyer-tools.js`，并在集成阶段更新 [server/index.js](../../../server/index.js)。
- **前端（按端拆）**：
  - 共用悬浮组件：新增 `web/features/ai-dock.js`、`web/ai-dock.css`。
  - 卖家端：新增 `web/features/quote-modal.js`，更新 [web/features/seller-quotes.js](../../../web/features/seller-quotes.js)、[web/app.js](../../../web/app.js)、[web/index.html](../../../web/index.html)。
  - 买家端：更新 [web/buyer/app.js](../../../web/buyer/app.js)、[web/buyer/quotes.js](../../../web/buyer/quotes.js)、[web/buyer/index.html](../../../web/buyer/index.html)、[web/buyer/styles.css](../../../web/buyer/styles.css)。
- **测试（分模块 + 集成）**：新增 `tests/ai-parser.test.js`、`tests/ai-seller-tools.test.js`、`tests/ai-buyer-tools.test.js`、`tests/ai-assistant-http.test.js`，更新 [tests/server.test.js](../../../tests/server.test.js)。
- **数据库与外部依赖**：不修改 SQLite 表结构，不新增第三方依赖，不调用外部 API。
