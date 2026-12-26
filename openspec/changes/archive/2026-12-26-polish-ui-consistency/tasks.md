# Tasks

## 1. 共享展示模块与样式收口

- [x] 1.1 新增 `web/features/order-shared.js`（订单状态标签/徽标、`parseTonsToHundredths`、`formatTonsHundredths`、`formatTonsDiff` 统一 `−` 符号、兼容吨数双入参格式化），并替换 `web/features/seller-orders.js`、`web/features/fulfill-modal.js`、`web/buyer/orders.js` 三处重复实现；验证 `pnpm lint` 通过且 `node --test tests/fulfillment.test.js tests/orders.test.js` 全绿
- [x] 1.2 将 `fulfill-modal.js`（摘要卡、预览盒、明细区、交货记录 body）与 `seller-orders.js`（堆叠单元格、反馈条）的内联样式迁移为 `catalog.css`/`styles.css` 中的 CSS 类，卖家端状态徽标复用共享色板类；验证 `pnpm lint` 通过且浏览器渲染与迁移前一致

## 2. 表单逐字段内联错误与聚焦策略

- [x] 2.1 在 `web/ui.js` 扩展 `formField` 错误槽位并新增 `setFieldError`/清除助手与 `canAutofocus()`（`pointer: fine`），错误节点默认 `hidden` 且零布局影响；验证 `pnpm lint` 通过
- [x] 2.2 在 `quote-modal.js`、`ops-deposits.js`、`order-modal.js`、`fulfill-modal.js` 接入逐字段内联错误（`aria-invalid` + `aria-describedby`、保留汇总首条、聚焦首错、输入即清除），并将 `fulfill-modal.js`、`order-modal.js`、`ai-dock.js` 的打开自动聚焦改为仅桌面；验证 `pnpm lint` 通过且四个弹窗提交非法输入时字段下方出现对应错误、移动端不自动聚焦

## 3. 动效降级与颜色 tokens 收口

- [x] 3.1 `styles.css` 增加 `prefers-reduced-motion` 降级块（spinner 停转），`buyer/app.js` 的 `scrollIntoView` 按媒体查询选择 `auto`；`design/tokens.json` 新增焦点环、输入边框/悬停边框变量并替换 `styles.css` 等值硬编码，运行 `pnpm tokens`；验证 `pnpm tokens:check`、`pnpm lint` 通过且色值无视觉变化

## 4. 全量回归与双端复验

- [x] 4.1 运行 `pnpm lint`、`pnpm spec:check`、`pnpm test`（除预存 Windows `location-data.test.js` 清理问题外全绿）；验证 `buyer-confirm`/`confirm`/`cancel`/`ledger` 仍为 404、业务测试无回归
- [x] 4.2 在 `http://127.0.0.1:3000` 以桌面 1280×800 与窄屏 390×844 复验：卖家订单列表与交货记录弹窗、买家订单卡片（状态徽标与 `−0.10 吨` 吨差一致）、装卸凭证/下单弹窗内联错误与移动端聚焦行为、减少动态偏好模拟下 spinner 与滚动表现，控制台 0 报错并保存截图至 `verification/`

## Workflow follow-up

- 验收通过后按 `openspec archive` 归档本变更。
