# Design

## Context

任务 01–04 已落地报价、到账、下单冻结与履约界面。`web/ui.js` 提供 `element`/`button`/`formField`/`dataTable` 等共享助手，`design/tokens.json` 经 `pnpm tokens` 生成 `web/tokens.css` 供双端共用。审查确认三处订单展示代码重复（`seller-orders.js`、`fulfill-modal.js`、`buyer/orders.js`），`fulfill-modal.js` 与 `seller-orders.js` 含大量内联样式；四个写操作弹窗（`quote-modal.js`、`ops-deposits.js`、`order-modal.js`、`fulfill-modal.js`）结构高度相似，可统一改造。本变更为纯前端呈现层优化，服务端与 API 契约不动。

## Goals / Non-Goals

**Goals:**

- 订单状态标签、徽标与吨数格式化收敛为 `web/features/order-shared.js` 单一模块，双端色板语义一致。
- 履约相关内联样式全部迁移为 CSS 类；触及颜色并入 `design/tokens.json`。
- 四个弹窗统一逐字段内联错误（`formField` 增加错误槽位 + `aria-describedby`）。
- 弹窗/AI 面板按 `pointer: fine` 决定是否自动聚焦；spinner 与平滑滚动支持 `prefers-reduced-motion`。

**Non-Goals:**

- 不调整页面布局结构、信息架构、文案与业务文案口径。
- 不改动任何 API、数据库、订单状态机与金额计算。
- 不实施任务 05/06 功能，不做整站视觉重设计（暗色模式、新组件库）。
- 不处理 `location-picker`、`catalog-editor` 等本次审查未涉及页面的历史样式。

## Decisions

### 1. 新增 `web/features/order-shared.js` 作为唯一展示来源

- 导出 `ORDER_STATUS_LABELS`、`orderStatusBadge(status)`、`formatTonsHundredths(hundredths)`、`formatTonsDiff(loaded, unloaded)`、`parseTonsToHundredths(raw)`（自 `fulfill-modal.js` 迁入）。
- 状态色板采用买家端现有的逐状态语义色（待接单/已接单/履约中/待确认/已完成/已取消），卖家端放弃简单 positive 集合，双端统一调用 `orderStatusBadge`；买家端特有的 `order-status-*` 类迁移为共享类并保留原类名作别名以避免大面积 CSS 重写。
- `formatTonsDiff` 统一返回 `−`（U+2212），买家端 `formatTonDiff` 与 `formatTons` 一并收敛；`buyer/orders.js` 的 `formatTons` 兼容 `tons`/`tonsHundredths` 双入参的行为保留在共享模块中。
- 备选：仅导出常量不迁移函数；无法消除符号与色板分叉，不采用。

### 2. 内联样式迁移为 CSS 类

- `fulfill-modal.js` 的 `createSummaryCard`/`createPreviewMetric`/`createDetailSection` 与预览盒：新增 `fulfill-summary-card`、`fulfill-preview-box`、`fulfill-metric`、`fulfill-detail-section` 等类，放入 `catalog.css`（弹窗样式已集中于此）；数值强调色继续使用 `var(--color-accent-hover)` 等现有变量。
- `seller-orders.js` 的 `tonsCell`/`estimatedCell` 堆叠单元格与 `setBanner`：新增 `cell-stack`、`cell-stack-detail`、`list-banner`（含 `data-kind` 配色）类，成功/错误反馈条背景色改用既有 `--color-success-surface`/`--color-danger-surface`。
- `openDeliveryRecordModal` 的 body 内联布局同样改为类（`delivery-record-body`）。

### 3. `formField` 扩展错误槽位，四弹窗统一接入

- `web/ui.js` 的 `formField(label, control, attributes)` 返回结构保持为 `<label>`，追加可选 `p.field-error`（`role` 不设，避免重复播报；汇总 `role=status` 保留）。新增共享助手 `setFieldError(field, control, message)` / 清理逻辑：设置/移除 `aria-invalid`、`aria-describedby` 指向错误节点 id、更新错误文本；`input` 事件清除该字段错误（沿用各弹窗现有监听）。
- 各弹窗现有 `errors` 数组校验逻辑不变，仅把 `setResult('error', errors[0].message)` 扩展为「逐字段 `setFieldError` + 保留汇总首条 + 聚焦首错」，服务端返回的字段级错误（如 `field` 元数据）如有则同样落到对应字段。
- 备选：改为每字段独立 `<div>` 包裹结构；会改变既有 DOM 与样式假设，不采用。

### 4. 聚焦与动效策略

- 新增 `web/ui.js` 导出 `canAutofocus()`：`matchMedia('(pointer: fine)').matches`；`fulfill-modal.js`、`order-modal.js`、`ai-dock.js` 打开时仅在 `canAutofocus()` 为真时 `.focus()`。
- `styles.css` 增加 `@media (prefers-reduced-motion: reduce)` 块：`animation: none` 应用于 spinner，并将全局平滑滚动降级；`buyer/app.js` 的 `scrollIntoView` 按同一媒体查询选择 `behavior: 'auto'`。
- AI 面板内既有 reduced-motion 规则（`ai-dock.css`）保持不变。

### 5. 颜色收口到 tokens

- `design/tokens.json` 新增焦点环（现 `#487bef`）、输入边框（现 `#d5deea`）、输入悬停边框（现 `#a6b5ce`）等变量；`styles.css` 对应硬编码值替换为变量，随后运行 `pnpm tokens` 并以 `pnpm tokens:check` 验证。
- 新 CSS 类一律引用 `var(--color-*)`、`var(--radius-control)` 等既有变量，不引入新硬编码色值。

## Risks / Trade-offs

- **[风险] 买家端状态徽标 CSS 类重命名导致样式丢失** → 保留原 `order-status-*` 类选择器，共享模块输出相同类名，仅让卖家端复用同一套类；浏览器截图对比双端各状态。
- **[风险] `formField` 结构变化影响既有弹窗布局** → 错误节点默认空且 `hidden`，无错误时零布局影响；`pnpm lint` + 双端弹窗实测。
- **[风险] tokens 变更波及其他页面** → 仅新增变量与替换等值硬编码，色值不变，视觉无差异；`pnpm tokens:check` 与 `pnpm check` 中相关项复验。
