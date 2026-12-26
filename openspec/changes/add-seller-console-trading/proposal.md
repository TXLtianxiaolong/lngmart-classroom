# Proposal

## Why

卖家后台（/?page=seller-*）是卖家产品：发价、接单配送、装货、结算量提交、补证与最终确认。需求 §6.6 要求替换 seller-quotes / seller-orders 占位页，接单承诺、装货上限、补差三选项等展示义务必须落到页面（FR-01/04/05/07/08 卖家侧）。

## What Changes

- seller-quotes：报价列表 + 发布表单（出厂价/可供量/有效期/deliverBy/提货方式）；作废与作废并重发（二次确认，复制原参数改价）。
- seller-orders 接单区：待接单详情明示收货站、采购量、提货方式、要求到站时间与报价时效（接单即承诺）；接单/拒单操作。
- seller-orders 履约区：派车报备（可改）、开始配送、装货记录表单（车重/磅单照片/铅封）、提交结算量（建议值只读）、撤回重提（一次）。
- seller-orders 确认区：DISPUTED 补证入口与双方证据展示；最终确认（补差/封顶/等待补款三选项按 R5.4 露出，waived 明示）；完成详情（结算量、单价、金额、补差/封顶、流水号）。
- 交互质量：防重复点击、空态/错误/重试、刷新读回、标记文字+颜色、390px。

## Capabilities

### New Capabilities

- `seller-trading-console` 覆盖卖家产品的报价管理与订单履约确认页面。

### Modified Capabilities

无（替换 web/app.js 的 pending 占位）。

## Impact

依赖后端 quote/order/fulfillment/settlement/dispute 模块接口。web/app.js 及样式；沿用 design/tokens。验收记录桌面 + 390px 点验证据。
