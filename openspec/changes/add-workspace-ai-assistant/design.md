# Design

## Context

`add-seller-buyer-quotes` 已归档，项目现有基础资料（货源地、配送线路、收货地、合同、账户）与报价读写接口（`POST /api/quotes`、`GET /api/quotes`）已稳定运行。本次变更确立「底部悬浮 AI 对话框主交互 + 页面列表优先 + `+` 弹窗手动兜底」形态（仅卖家后台与买家 H5，运营后台暂不接入），并按 **前后端按端拆、后端按模块拆** 的边界设计，支持多 Agent 在零文件冲突下并行开发。详见 [proposal.md](proposal.md) 与 [specs/workspace-ai-assistant/spec.md](specs/workspace-ai-assistant/spec.md)。

## Goals / Non-Goals

**Goals:**

- **多 Agent 零冲突并行边界**：将后端拆为 3 个独立模块、前端拆为 3 个独立端/组件模块，各并行轨道独占文件与测试，仅在最终集成步单点汇合 `server/index.js`。
- **契约先行**：冻结 `POST /api/ai/assistant` HTTP 契约、Tool Function 签名与前端 `mountAiDock` 挂载接口，使各轨道无需互相等待即可并行编码和单测。
- **高优先级底部悬浮聊天窗**：在卖家后台与买家 H5 常驻挂载，层级高于表格、侧栏与 Leaflet 地图（`z-index: 1100` 以上），同时避让买家 `.buyer-tabs` 与列表内容。
- **安全只读 + 人工确认**：所有 AI 工具在服务端严格只读、不写 SQLite；发价草稿在对话框内供人工审核/编辑后再逐条调用现有 `POST /api/quotes`（含 `Idempotency-Key`）。

**Non-Goals:**

- 不接入任何外部大模型或视觉 OCR API，不新增第三方 npm 依赖。
- 不改动 SQLite 表结构，不向运营后台（`ops`）挂载 AI 助手。
- 不实现订单创建、到账登记、履约或交割写接口（`list_orders` / `list_buyer_orders` 仅预留工具契约并如实告知待实现）。

## Parallel Ownership Matrix（并行分轨与文件归属）

| 并行轨道                       | 归属范围                                              | 独占新增/修改文件（零重叠）                                                                    | 前置依赖                                                |
| ------------------------------ | ----------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| **Track B1（后端核心）**       | 中文规则解析 + Function Calling 调度路由              | `server/ai/parser.js`、`server/ai/router.js`、`tests/ai-parser.test.js`                        | 遵循本文冻结的工具契约                                  |
| **Track B2（后端卖家工具）**   | 卖家 5 个只读/起草 Tool                               | `server/ai/seller-tools.js`、`tests/ai-seller-tools.test.js`                                   | 复用现有 `bootstrap.js`/`quotes.js` 表结构              |
| **Track B3（后端买家工具）**   | 买家 4 个只读查价与资料 Tool                          | `server/ai/buyer-tools.js`、`tests/ai-buyer-tools.test.js`                                     | 复用现有 `bootstrap.js`/`quotes.js` 表结构              |
| **Track F1（前端共用悬浮窗）** | 底部悬浮 AI 聊天组件与样式                            | `web/features/ai-dock.js`、`web/ai-dock.css`                                                   | 遵循本文 `POST /api/ai/assistant` 与 `mountAiDock` 契约 |
| **Track F2（前端卖家端）**     | 卖家报价页列表优先 + `+ 发布报价` 弹窗 + 卖家壳层接入 | `web/features/quote-modal.js`、`web/features/seller-quotes.js`、`web/app.js`、`web/index.html` | 按 `mountAiDock` 契约调用                               |
| **Track F3（前端买家端）**     | 买家 H5 壳层接入 + 收货站切站联动 + 底部避让样式      | `web/buyer/app.js`、`web/buyer/quotes.js`、`web/buyer/index.html`、`web/buyer/styles.css`      | 按 `mountAiDock` 契约调用                               |
| **Track INT（汇合集成）**      | 路由注册、静态白名单、端到端测试与双端浏览器验收      | `server/index.js`、`tests/server.test.js`、`tests/ai-assistant-http.test.js`                   | 等待上述 6 条轨道完成                                   |

## Decisions

### 1. 冻结 HTTP 契约：`POST /api/ai/assistant`

- **请求头**：`Authorization: Bearer classroom-seller | classroom-buyer`，`Content-Type: application/json`。
- **请求体**（最大 64KB，允许字段白名单：`prompt`、`currentPage`、`deliveryAddressId`、`attachment`）：
  ```json
  {
    "prompt": "启海明天下午6点前出厂价4800，澄港4650，江阴4500",
    "currentPage": "seller-quotes",
    "deliveryAddressId": "address-01",
    "attachment": { "name": "quote.png", "mimeType": "image/png", "size": 102400 }
  }
  ```
  - 规则：`prompt`（≤ 600 字）与 `attachment` 至少提供一项；`attachment` 若存在须满足 `mimeType ∈ {image/png, image/jpeg, image/webp}`、`name` 非空、`size` 为 `1 .. 5242880` 整数。
  - 只传轻量截图元数据，避免大 Base64 报文，浏览器本地负责类型/体积校验与缩略图预览。
- **统一响应体（HTTP 200）**：
  ```json
  {
    "mode": "preset",
    "role": "seller",
    "reply": "已调用 draft_quotes 解析出 3 条报价草稿（2 条可发布，1 条被拦截）。请核对后点击确认发布。",
    "notice": "本地预设助手 · 模拟 Function Calling（未接入外部 API）",
    "toolCalls": [
      {
        "name": "draft_quotes",
        "arguments": { "itemCount": 3, "hasAttachment": false },
        "summary": "生成 3 条报价草稿并完成风控预检"
      }
    ],
    "drafts": [],
    "items": [],
    "recommendations": [],
    "actions": [{ "type": "navigate", "label": "查看配送线路", "href": "/?page=routes" }]
  }
  ```
  - `actions` 支持两类前端联动动作：
    - `{ type: "navigate", label, href }`：站内页面直达链接；
    - `{ type: "select_station", label, deliveryAddressId }`：买家端一键切换至对应收货站报价视图。

### 2. 后端三模块接口契约（`server/ai/`）

1. **`server/ai/parser.js`（纯函数，无 DB 依赖，Track B1）**
   - `parseYuanToFen(text)`：十进制字符串安全转正整数分（上限 `100_000_000`）。
   - `parseChineseDeadline(text, nowMs)`：解析 `今天/明天/后天` + `上午/中午/下午/晚上` + `N点(半/NN分)` 或 `YYYY-MM-DD HH:mm`（按北京时间 `+08:00` 归一为 UTC ISO；未匹配返回 `null`）。
   - `parseTons(text, defaultTons = 20)`：解析 `(\d+(?:\.\d{1,2})?)\s*吨` 并限制在安全范围（`0.1 .. 500`）。
   - `detectSellerIntent(prompt, hasAttachment)`：返回 `{ tool: 'draft_quotes' | 'list_quotes' | 'list_source_sites' | 'list_routes' | 'list_orders', filters }`。
   - `detectBuyerIntent(prompt, hasAttachment)`：返回 `{ tool: 'query_buyer_quotes' | 'get_buyer_profile' | 'list_delivery_addresses' | 'list_buyer_orders' | 'unsupported_write', filters }`。
   - `extractQuoteDraftItems(prompt, sourceDirectory, nowMs)`：按标点/换行切分子句，匹配本方货源（全称、编码或简称）并抽取价格与有效期，返回 `{ items, unresolved }`。

2. **`server/ai/seller-tools.js`（只读 DB 工具集，Track B2）**
   - 导出：`runSellerTool(db, sellerId, toolName, args, { nowMs })`（在 `BEGIN` / `COMMIT` 只读事务内读取 SQLite，绝不写库）。
   - 支持工具：
     - `draft_quotes`：基于 `args.items`（或仅截图时的课堂预设样例 `source-01` 4800、`source-02` 4650、`source-08` 4500）逐条做确定性预检：货源停用拦截（`publishable: false, checked: false`）、无生效合同拦截、超合同北京时间到期日拦截、无启用线路黄标（不可配送）、同货源已有有效价黄标（将替代 `QTE-xxx`）以及低价异常预警（低于原价 20% 或低于 1000 元/吨）。
     - `list_quotes`：按可选货源关键词/状态返回本方真实报价（复用 `quotes` + `source_sites` + 启用线路数，**严禁查询或返回任何买家站点字段**）。
     - `list_source_sites`：按可选关键词/启用状态返回本方货源地档案，并附 `/?page=sources` / `/?page=source-detail&id=...` 跳转动作。
     - `list_routes`：按可选货源/区域返回本方线路与每吨运费（严守隐私边界，不返回买家站点 ID/名称/地址/坐标），附 `/?page=routes` 动作。
     - `list_orders`：返回明确业务说明「卖家订单履约功能尚未开放（待任务 04 实现），当前暂无订单记录」。

3. **`server/ai/buyer-tools.js`（只读 DB 工具集，Track B3）**
   - 导出：`runBuyerTool(db, buyerId, toolName, args, { nowMs })`（只读事务快照）。
   - 支持工具：
     - `query_buyer_quotes`：查询匹配收货站（支持按站名/区域关键词、`deliveryAddressId` 或全部可用站对比）的真实有效报价，按 `deliveredFenPerTon` 升序推荐最低到站价；按 `tons`（支持小数吨如 20 吨，采用安全整数分算式 `Math.round(deliveredFenPerTon * tons)` 或十进制拆分避免浮点误差）计算 `estimatedFen`、读取账户 `availableFen` 与 `shortfallFen = Math.max(0, estimatedFen - availableFen)`，为每个命中站点生成 `{ type: 'select_station', label: '查看' + name + '报价', deliveryAddressId }` 动作；截图上传附「本地预设解析」说明。
     - `get_buyer_profile`：返回企业审核状态、合同状态/结算口径（按装结算等）/到期日及账户三项余额（总额/冻结/可用），附 `/buyer/` 跳转动作。
     - `list_delivery_addresses`：返回本企业可用收货地列表，附详情链接。
     - `list_buyer_orders`：返回「我的订单功能尚未开放（待任务 03 实现）」。

4. **`server/ai/router.js`（HTTP 入口适配器，Track B1）**
   - 导出：`AiAssistantError`、`handleAiAssistant(db, request)`。
   - 负责 Method 校验（405）、Bearer 认证（401）、角色拦截（`ops` 返回 403）、JSON 体积与白名单校验（400/413/415），调用 `parser.js` 判定工具，再路由到 `runSellerTool` 或 `runBuyerTool` 返回标准响应 JSON。

### 3. 前端三模块接口契约（`web/`）

1. **`web/features/ai-dock.js` + `web/ai-dock.css`（Track F1）**
   - 导出：`mountAiDock(options)`，返回 `{ setContext, open, close, destroy }`：
     ```js
     mountAiDock({
       role: 'seller' | 'buyer',
       token: 'classroom-seller' | 'classroom-buyer',
       writable: true | false,
       currentPage: 'seller-quotes',
       getContext: () => ({ deliveryAddressId: '...' }),
       onQuotesPublished: () => {},
       onSelectStation: (deliveryAddressId) => {},
       onNavigate: (href) => {
         location.href = href;
       },
     });
     ```
   - 视觉与层级规范：
     - 挂载于 `document.body` 末尾：紧凑悬浮触发条 `.ai-dock-bar`（`position: fixed; bottom: 16px`，买家端为 `bottom: calc(var(--bar-height, 64px) + env(safe-area-inset-bottom) + 12px)`，`z-index: 1100`）；展开态对话面板 `.ai-dock-sheet`（`z-index: 1200`，配轻柔遮罩 `.ai-dock-backdrop` `z-index: 1190`，高于侧栏与 Leaflet 地图控件）。
     - 页面底部增加适度 `padding-bottom`（如卖家 `.page` 与买家 `main`），避免滚到最底时最后一行被悬浮条遮挡。
     - 会话持久化：`sessionStorage.getItem('lngmart-ai-history-' + role)`，切页保留、跨角色天然隔离，提供「清空对话」按钮。
     - 卖家草稿卡片确认发布：每条勾选草稿维护独立 `Idempotency-Key`，点「确认发布已选草稿」逐条调 `POST /api/quotes`，展示逐条成功/失败状态并触发 `onQuotesPublished()`；`writable === false` 时禁用确认发布按钮。
     - 语音输入：探测 `window.SpeechRecognition || window.webkitSpeechRecognition`，`lang = 'zh-CN'`，不支持或异常时在状态区给出清晰提示。
     - 截图上传：点击/拖拽/粘贴 `image/png | image/jpeg | image/webp`（≤ 5MB），本地 `URL.createObjectURL` 预览并在清除/发送后 `revokeObjectURL`。

2. **卖家端 `web/features/quote-modal.js` + `web/features/seller-quotes.js` + `web/app.js` + `web/index.html`（Track F2）**
   - `web/features/quote-modal.js` 导出 `quoteEditorButton(sourceSites, requestOptions, { onPublished })`：渲染带 `+` 图标的「发布报价」按钮（复用 `.catalog-action` 风格），点击打开 `<dialog class="catalog-dialog quote-dialog">` 原生模态弹窗，保留完整货源选择（仅启用货源）、出厂价（元/吨安全换算分）、有效期与 `Idempotency-Key` 防重校验，发布成功后关闭弹窗并回调 `onPublished()`。
   - `web/features/seller-quotes.js` 移除顶部大块常驻发价面板，主区域直接展示「已发布报价」列表，可写模式下在 `.list-toolbar` 中放置 `+ 发布报价` 按钮；只读模式下隐藏按钮并显示只读提示。
   - `web/app.js` 在 `page.role === 'seller'` 且首次加载身份成功后挂载 `mountAiDock`（`page.role === 'ops'` **严禁挂载**），`onQuotesPublished` 在 `pageKey === 'seller-quotes'` 时调用 `loadPage()` 刷新列表。
   - `web/index.html` 引入 `<link rel="stylesheet" href="/ai-dock.css" />`。

3. **买家端 `web/buyer/app.js` + `web/buyer/quotes.js` + `web/buyer/index.html` + `web/buyer/styles.css`（Track F3）**
   - `web/buyer/quotes.js` 导出或通过返回句柄支持外部切站（`selectStation(deliveryAddressId)`）及读取当前选中站点 `getSelectedAddressId()`。
   - `web/buyer/app.js` 在买家页初始化后挂载 `mountAiDock({ role: 'buyer', ... })`，`onSelectStation(id)` 若当前已在 `quotes` 页直接切站并滚动至报价区，若在 `profile`/`orders` 页则跳转至 `/buyer/?page=quotes&deliveryAddressId=${id}`。
   - `web/buyer/index.html` 引入 `/ai-dock.css`，`web/buyer/styles.css` 为底部悬浮条预留底部安全留白，确保 390px 窄屏无遮挡。

## Risks / Trade-offs

- **[多 Agent 并行联调契约漂移]** → 本文已冻结全部模块导出函数名、参数名与 JSON 字段名；各后端轨道均有独立单测，Track INT 汇合测试会第一时间暴露任何契约不一致。
- **[底部悬浮条遮挡 390px 窄屏内容]** → 买家端通过 CSS 变量把悬浮条定位在 `.buyer-tabs` 上方，同时加大 `main` 底部留白；浏览器验收时强制实测 390×844 滚动到底部的元素边界距离。
- **[本地预设模式与真实视觉/语音能力边界]** → 所有回复显式展示「本地预设助手 · 模拟 Function Calling」徽章与调用工具详情，截图上传明确标注预设解析且草稿支持全字段手工修改，语音不支持时优雅降级。
