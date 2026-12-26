# Tasks

## 1. 发布与作废

- [x] 1.1 实现 POST /api/quotes 与校验（价格/供量 ≤ 0、有效期早于当前 422；货源地非本卖家 403、停用 409）。tests/quote-trading.test.js 覆盖成功、失败、权限、刷新读回，运行 `node --test tests/quote-trading.test.js`。
- [x] 1.2 实现作废与作废并重发：related_quote_id 关联保留；作废后买家不可选、已生成订单不受影响；不可原地改价。补测试验证 R1.4/R1.6。

## 2. 按站查价与合同摘要

- [x] 2.1 实现 GET /api/quotes 按站核价与默认到站价升序：三行价格 3,800+200=4,000 元/吨；五种不可选情形分别返回正确灰显原因；换站重新核价；未选站 400。
- [x] 2.2 实现自提口径：运价 0、到站价=出厂价、附配送运价比价锚点；实现 GET /api/contract 摘要（口径、允差、途损归属），验证复用 currentContracts 派生。
- [x] 2.3 可供量边界测试：恰好买断后 remaining=0 且报价灰显 SUPPLY_NOT_ENOUGH；拒单/撤单回补后可再下单（联测步骤，依赖 add-order-module，待其完成后勾选；此前可用 SQL fixture 调整 remaining 验证约束与灰显）。运行 `pnpm check`。
  - 已完成：deductSupply/restoreSupply 助手 + SQL fixture 验证恰好买断、remaining=0 灰显 SUPPLY_NOT_ENOUGH、超扣/超回补 409、事务回滚；真实 HTTP 全链路联测（发价 → 到账 → 买断灰显 → 拒单回补再下单 → 撤单回补再下单，tests/quote-trading.test.js「2.3 全链路联测」）。全量 `pnpm check` 由协调者在波次边界统一运行。
