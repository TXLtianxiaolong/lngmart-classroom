# Proposal

## Why

按 `web-design-guidelines`（Vercel Web Interface Guidelines）对卖家后台与买家 H5 的审查，发现三类影响「好看、简洁、统一」的问题：订单状态标签/徽标与吨数格式化在 `web/features/seller-orders.js`、`web/features/fulfill-modal.js`、`web/buyer/orders.js` 三处重复且口径不一（徽标配色两套、吨差符号 `-`/`−` 混用）；履约相关组件大量内联样式绕过共享设计变量；表单校验只有汇总单条错误、弹窗在移动端自动聚焦弹键盘、加载动画与平滑滚动未支持 `prefers-reduced-motion`。本次在不改动任何业务流程与 API 的前提下统一界面呈现与交互细节。

## What Changes

- **共享订单展示模块**：新增 `web/features/order-shared.js`，统一订单状态标签、状态徽标（卖家后台与买家 H5 同一套状态色板）、吨数/吨差格式化（统一使用排版符号 `−`），替换三处重复实现。
- **样式收口到 CSS 与设计变量**：清除 `fulfill-modal.js`、`seller-orders.js` 中的内联样式，提炼为 `catalog.css`/`styles.css` 类；焦点环、边框等硬编码色值并入 `design/tokens.json` 并重新生成 `web/tokens.css`。
- **表单逐字段内联错误**：发布报价、登记到账、选价下单、提交装卸凭证四个弹窗在保留汇总提示的同时，于对应字段下方显示内联错误并关联 `aria-describedby`，提交后仍聚焦首个错误字段。
- **弹窗仅桌面自动聚焦**：下单、装卸凭证与 AI 助手面板仅在 `pointer: fine`（桌面）环境自动聚焦输入框，移动端打开不再弹出键盘遮挡内容。
- **动效无障碍降级**：加载 spinner 与 `scrollIntoView` 平滑滚动支持 `prefers-reduced-motion`。
- **不改业务行为**：订单状态机、金额计算、接口契约、页面信息架构与既有文案保持不变。

## Capabilities

### New Capabilities

- `ui-consistency`: 卖家后台与买家 H5 的统一界面呈现规范——订单状态徽标与数值格式唯一来源、弹窗逐字段内联错误与聚焦策略、动效的 `prefers-reduced-motion` 降级、颜色经共享设计变量驱动。

### Modified Capabilities

（无：不改变既有规格中的业务行为要求。）

## Impact

- **前端共享模块**：新增 `web/features/order-shared.js`；更新 `web/ui.js`（`formField` 支持错误槽位）。
- **卖家/运营后台**：更新 `web/features/seller-orders.js`、`web/features/fulfill-modal.js`、`web/features/quote-modal.js`、`web/features/ops-deposits.js`、`web/features/ai-dock.js`、`web/styles.css`、`web/catalog.css`。
- **买家 H5**：更新 `web/buyer/orders.js`、`web/buyer/order-modal.js`、`web/buyer/app.js`、`web/buyer/styles.css`（如需承载新类）。
- **设计变量**：更新 `design/tokens.json` 并运行 `pnpm tokens` 重新生成 `web/tokens.css`。
- **验证**：`pnpm lint`、`pnpm spec:check`、`pnpm test`；桌面 1280×800 与窄屏 390×844 双端浏览器复验并保存截图。
