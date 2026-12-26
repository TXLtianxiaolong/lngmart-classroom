# Tasks

## 1. 双方确认

- [x] 1.1 实现 confirm-receipt：确认后 PENDING_SELLER_CONFIRM、冻结不变、记录补差授权；返回口径对照与预计扣款数据。tests/order-settlement.test.js 覆盖成功/失败/权限/刷新读回，运行 `node --test tests/order-settlement.test.js`。
- [x] 1.2 实现 confirm-settlement 主路径：按装 20,000 kg × 4,000 元/吨 → DEDUCT 8,000,000 分、total=0/reserved=0；按卸 19,900 kg → DEDUCT 7,960,000 分、total=40,000 分、可用 +400；DEDUCT 含 released_fen、冗余与余额快照。
- [x] 1.3 隔离与幂等：替确认 403、跳确认 409、重复最终确认（含并发）只扣一次、一条 DEDUCT，重复请求返回首次结果。

## 2. 补差三路径

- [x] 2.1 授权且余额足自动补差成功（DEDUCT 留痕补差额）；余额不足 CAP 封顶成功（settled=frozen、waived 留痕）；余额不足未选 CAP → 422 附缺口与选项、资金不变。
- [x] 2.2 等待补款：订单保持 PENDING_SELLER_CONFIRM + 待补款标记与缺口展示；运营登记补款后重试成功；19,950 kg 非整吨无假性补差。

## 3. 停滞处置

- [x] 3.1 实现 proxy-confirm：PROXY_CONFIRM 事件、无补差授权——代确认后可用充足也不得自动补差（只能 CAP 或等待补款）。
- [x] 3.2 实现 force-settle：按买家已确认结算量、与最终确认账务一致、可 mode=CAP、FORCE_SETTLE 事件、仍守一单一 DEDUCT。运行 `pnpm check`。
