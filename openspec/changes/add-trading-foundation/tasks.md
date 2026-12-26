# Tasks

## 1. 迁移与预置

- [ ] 1.1 编写迁移 004（全部新表、contracts.tolerance_bp、部分唯一索引与 CHECK），seed.json 增加 toleranceBp=30、truckCapacityKg=22000 并幂等回填 contract-01。新建 tests/trading-foundation.test.js：新空库 version 0→4、旧库 3→4 后 contract-01.tolerance_bp=30 且旧数据保留，运行 `node --test tests/trading-foundation.test.js`。
- [ ] 1.2 验证部分唯一索引与 CHECK：直接 SQL 插入同单第二条 FREEZE/DEDUCT/RELEASE、同 payment_ref 第二条 DEPOSIT、同 deposit 第二次 REVERSAL 均被拒；DEPOSIT 带 order_id 被 CHECK 拒绝。

## 2. 数值口径与状态机

- [ ] 2.1 实现 U3/U4 助手并补测试：19,950 kg 下单与结算金额同式一致；装 20,000/收 19,900 按 30bp 超差、恰好等于阈值算偏差内；按卸基准 59.7 kg 非整数阈值无浮点分歧；装货上限 20,060 kg 恰好放行、20,061 kg 拒绝。
- [ ] 2.2 实现状态机守卫与 order_events 写入器并补测试：§6.3 表内每条迁移放行且事件含前后状态与版本引用；表外动作 409 INVALID_STATE；终态 COMPLETED/REJECTED/CANCELLED 拒绝一切后续动作。

## 3. 横切语义

- [ ] 3.1 实现幂等助手并补测试：跨主体复用键 404、同键改载荷 409 IDEMPOTENCY_CONFLICT、同键同载荷 200 返回首次结果。
- [ ] 3.2 核对新写接口全部纳入 CLASSROOM_READ_ONLY=1 拦截（403 READ_ONLY）、无 token/坏 token 401。运行 `pnpm exec openspec validate add-trading-foundation --strict` 与 `pnpm check`，保留既有测试全绿。
