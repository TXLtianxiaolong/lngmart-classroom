# Proposal

## Why

FR-03 要求买家下单冻结与待接单撤单，FR-04 要求卖家接单/拒单（D2 最小退出包），FR-08 要求自提下单规则。订单是资金冻结的唯一入口，必须单事务保证订单、冻结、可供量、流水一致（R3.1–R3.4、S4/S5、N8）。

## What Changes

- POST /api/orders：下单校验（报价有效、可供量、单车载量 22,000 kg、合同派生效、账户 ACTIVE、可用余额）→ 订单快照 → 冻结 → 扣减可供量 → FREEZE 流水 + 事件，单事务；UNIQUE(buyer_id, request_id) 幂等。
- POST /api/orders/:id/cancel：买家待接单撤单，RELEASE + 回补可供量；接单后撤单 409。
- POST /api/orders/:id/accept、/reject：卖家接单（明示要求到站时间，接单即承诺）/拒单（RELEASE + 回补，复用下单逆事务）。
- GET /api/orders、/api/orders/:id：本主体列表/详情（履约版本、事件、结算、派生标记）；非本主体 404。
- 自提下单：运价 0、快照强制按装（忽略合同按卸口径）、收货站仅作目的地记录。

## Capabilities

### New Capabilities

- `order-lifecycle` 覆盖下单冻结、撤单、接单/拒单、订单查询与自提下单。

### Modified Capabilities

无。

## Impact

依赖 add-trading-foundation、add-quote-module（可供量助手）、add-funds-module（accountQuery/流水助手）。新增 tests/order-lifecycle.test.js；履约、结算、争议模块依赖本模块的状态机与查询。
