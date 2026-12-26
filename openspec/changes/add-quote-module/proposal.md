# Proposal

## Why

FR-01 要求卖家发价、买家按站比价，FR-08 要求报价声明提货方式并给自提比价锚点。报价是订单的入口，价格构成、可供量与灰显原因必须服务端统一核定（R1.1–R1.7、R8.1–R8.2）。

## What Changes

- POST /api/quotes：卖家发布报价（出厂价、可供量、有效期、可选 deliver_by、pickup_modes），requestId 幂等。
- POST /api/quotes/:id/void：作废与作废并重发（?reissue=1 返回预填参数，保留 related_quote_id）；不可原地改价。
- GET /api/quotes?deliveryAddressId=：按站核价，默认到站价升序，返回三行价格、口径允差、时效与五类灰显原因；自提附配送运价锚点。
- GET /api/contract：买家合同摘要只读（口径、允差、途损归属），复用 currentContracts 派生逻辑。
- 可供量扣减/回补钩子：下单成功扣减、拒单/撤单回补（由订单模块调用），允许恰好买断。

## Capabilities

### New Capabilities

- `quote-trading` 覆盖发布、按站查价、作废重发、可供量与自提报价。

### Modified Capabilities

无。

## Impact

依赖 add-trading-foundation（quotes 表、幂等与错误码）。server/index.js 注册 4 个端点；新增 tests/quote-trading.test.js。买家 H5 与卖家后台页面在对应产品变更实现。
