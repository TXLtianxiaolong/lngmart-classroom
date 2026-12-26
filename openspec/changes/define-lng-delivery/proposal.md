## Why

把六张课堂任务卡拆成可独立验收的模块，以同一订单的凭证版本和资金记录贯穿三方。

## What Changes

- 依照 [PRD v0.4](design.md) 和 [开发顺序及验收清单](tasks.md) 分阶段实现。
- 在前两轮决定上补充新版确认释放多余补冻、旧版补款按当前有效版本核差、发车前协商取消。

## Capabilities

### New Capabilities

- [`lng-quotes`](specs/lng-quotes/spec.md) 报价与查价
- [`lng-deposits`](specs/lng-deposits/spec.md) 到账与补冻
- [`lng-orders`](specs/lng-orders/spec.md) 选价建单
- [`lng-delivery`](specs/lng-delivery/spec.md) 接单与交货
- [`lng-settlement`](specs/lng-settlement/spec.md) 交割与结算
- [`lng-ledger`](specs/lng-ledger/spec.md) 流水与对账

### Modified Capabilities

- [`classroom-foundation`](specs/classroom-foundation/spec.md) 将三项交易占位要求调整为真实交易入口，保留既有路由和基础资料。

## Impact

计划涉及 SQLite 升级、同源 API、后台与买家 H5、测试和课堂说明。本轮仅规划，现行规格保持不变。
