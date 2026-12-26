# LNG 课堂交易 v0.2 · OpenSpec 拆分总览

依据：`需求文档/LNG课堂交易-需求文档-v0.2.md`（2026-12-26，D1–D6 已拍板）。
拆分原则：**后端按业务模块**（每个模块一个变更，独立可验收）、**前端按产品**（买家 H5、卖家后台、运营后台各一个变更）。每项变更含 proposal / specs / design / tasks。

## 变更清单与需求映射

| #   | 变更                       | 层                | 覆盖需求                                      | 能力（capability）     |
| --- | -------------------------- | ----------------- | --------------------------------------------- | ---------------------- |
| 1   | add-trading-foundation     | 后端·共享底座     | §3 U1–U5、§4 S1–S7、§6.1–6.3、N1–N5           | trading-foundation     |
| 2   | add-quote-module           | 后端·报价模块     | FR-01、R8.1/R8.2/R1.7                         | quote-trading          |
| 3   | add-funds-module           | 后端·资金模块     | FR-02、R6.3、D5                               | funds-ledger           |
| 4   | add-order-module           | 后端·订单模块     | FR-03、FR-04 接单/拒单、FR-08 下单、D2        | order-lifecycle        |
| 5   | add-fulfillment-module     | 后端·履约模块     | FR-04、FR-08 履约、D4                         | order-fulfillment      |
| 6   | add-settlement-module      | 后端·结算模块     | FR-05、D3、停滞处置                           | order-settlement       |
| 7   | add-dispute-module         | 后端·争议模块     | FR-07、R8.6、D1                               | measurement-dispute    |
| 8   | add-reconciliation-module  | 后端·对账模块     | FR-06、S7 停滞可见                            | ops-reconciliation     |
| 9   | add-buyer-h5-trading       | 前端·买家 H5 产品 | §6.6 买家侧（quotes/orders/profile）          | buyer-trading-h5       |
| 10  | add-seller-console-trading | 前端·卖家后台产品 | §6.6 seller-quotes / seller-orders            | seller-trading-console |
| 11  | add-ops-console-trading    | 前端·运营后台产品 | §6.6 ops-deposits / ops-accounts / ops-ledger | ops-trading-console    |

## 依赖与建议实施顺序

```
1 add-trading-foundation（迁移004/口径/状态机/幂等）
        │
        ├─► 2 add-quote-module ──┐
        ├─► 3 add-funds-module ──┼─► 4 add-order-module ─► 5 add-fulfillment-module ─► 6 add-settlement-module
        │                        │                                   │                        │
        │                        │                                   └─► 7 add-dispute-module ┘
        │                        └────────────────────────► 8 add-reconciliation-module（联测全闭环）
        │
        └─► 前端产品（依赖对应模块接口，可在模块完成后并行）：
             9 add-buyer-h5-trading（依赖 2/3/4/5/6/7）
            10 add-seller-console-trading（依赖 2/4/5/6/7）
            11 add-ops-console-trading（依赖 3/6/7/8）
```

- 后端 2、3 可并行；6、7 在 5 之后可并行；8 需要 6 的 DEDUCT 做全闭环对账。
- 前端三个产品互不阻塞，按各自依赖的模块接口就绪即可开工；联调验收以 §8 课堂基准数值 + 8+ 类异常边界为准。
- 联测步骤已在 tasks 内显式标注（依赖模块完成后方可勾选）：funds 2.2 与 quote 2.3 的下单/回补联测依赖 4；fulfillment 3.1 的 ADJUDICATED 联测依赖 7；dispute 2.2/3.2 的交割联测依赖 6；8 的全闭环对账依赖 6。

## 验收口径（所有变更共同遵守）

- 每个任务带可复跑验证：后端 `node --test tests/<对应>.test.js`，收尾 `pnpm check`（含 OpenSpec 严格校验）。
- 前端任务记录角色、浏览器、视口（桌面 + 390px）、用例与结果，截图交同伴复核。
- 课堂基准：到账 80,000 → 冻结 8,000,000 分 → 按装 DEDUCT 8,000,000 / 按卸 DEDUCT 7,960,000（差 400 元）；全程 I1/I2/I3 通过、流水重放 = 账户三值。
