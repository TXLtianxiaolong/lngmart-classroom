# Tasks

## 1. 下单冻结

- [x] 1.1 实现 POST /api/orders 单事务与全部校验。tests/order-lifecycle.test.js：到账 80,000 元后下单 20 吨 × 4,000 元/吨 → 冻结 8,000,000 分、total 不变、可用 0；双方见同一 order_no、状态待接单；运行 `node --test tests/order-lifecycle.test.js`。
- [x] 1.2 失败与边界：余额不足 422 附可用/缺口/指引且三值不变；采购 50 吨 422 TRUCK_CAPACITY_EXCEEDED；报价过期/作废/停用/无线路/合同失效/账户停用分别 409；19,950 kg 下单金额与结算同式一致。
- [x] 1.3 幂等：同 requestId 重放只一单一冻结；跨买家复用他人 requestId 404；同键改数量 409 IDEMPOTENCY_CONFLICT；并发 Promise.all 只记一次账。

## 2. 退出通道与查询

- [x] 2.1 实现撤单/拒单逆事务：一 FREEZE 一 RELEASE、冻结与可供量复原；接单后撤单 409；非本主体操作 403/404。
- [x] 2.2 实现接单：卖家详情可见收货站、数量、提货方式、要求到站时间与报价时效；接单后双方读回已接单。
- [x] 2.3 实现 GET /api/orders 列表/详情（事件、履约版本、派生标记聚合）；自提单快照 SELF_PICKUP + 强制按装、运价 0。运行 `pnpm check`。
