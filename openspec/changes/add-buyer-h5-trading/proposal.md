# Proposal

## Why

买家 H5（/buyer/）是买家产品：查价、下单、卸货登记、确认收货、异议与账户查看都在此完成。需求 §6.6 要求替换 pending 占位页，桌面与 390px 均可用，展示义务（口径对照、途损归属、授权文案、缺口指引）必须落到页面（FR-01/03/04/05/07/08 买家侧）。

## What Changes

- quotes 标签：选站 → 到站价升序报价卡（三行价格 + 口径允差 + 途损归属 + 时效 + 自提锚点）；五类灰显原因；下单确认页（预计货款 U3、可用余额、口径对照 400 元示例、自提"强制按装、装后损耗自担"明示、冻结与撤单说明）；余额不足展示缺口与补款指引。
- orders 标签：列表 + 详情时间线；待接单撤单；自提派车报备；配送履约中卸货与验封登记入口；确认收货页（口径对照/超差二次确认弹窗/预计扣款授权文案）；一次异议入口（理由 + 证据）；待补款缺口展示。
- profile 标签：账户三值 + 在途冻结明细 + 合同摘要只读。
- 标记体系：超差/封签异常/待补款/arrival_overdue 同时给文字与颜色；进度/空态/重试/回读、防重复点击、390px 响应式。

## Capabilities

### New Capabilities

- `buyer-trading-h5` 覆盖买家产品的比价下单、履约登记、确认异议与账户页面。

### Modified Capabilities

无（替换 web/buyer/app.js 的 pending 占位，不改资料页既有能力）。

## Impact

依赖后端 quote/order/fulfillment/settlement/dispute/funds 模块接口。web/buyer/app.js 及样式；沿用 design/tokens 与 pnpm tokens。验收记录桌面 + 390px 浏览器点验证据。
