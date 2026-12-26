# Proposal

## Why

《LNG 课堂交易-需求文档-v0.2》要求三角色完成正向闭环与全部异常路径。所有后端模块都依赖同一套数据结构、数值口径、订单状态机与幂等语义；先落地共享底座，避免各模块各自建表、口径漂移（对应需求 §3、§4、§6.1–6.3、N1–N5）。

## What Changes

- 新增迁移 004：quotes、deposits、orders、fulfillments（版本化）、ledger_entries（追加式 + 部分唯一索引）、order_events、disputes、dispute_evidence、account_events；contracts 扩展 tolerance_bp。schema.sql 基线不动，classroomSchemaVersion 3→4。
- seed.json 新增 toleranceBp=30、truckCapacityKg=22000，仿 003 以 WHERE ... IS NULL 守卫幂等回填 contract-01；同一事务完成迁移，兼容新空库（0→4）与旧课堂库（3→4）。
- 落地单位与数值助手 U1–U5：整数分/整数千克、U3 金额同式取整、U4 整数交叉相乘偏差与装货上限判定（等于阈值算偏差内）。
- 落地订单状态机守卫（S1–S7）与 order_events 写入器；资金动作仅四处、每单恰好一 FREEZE + 一 DEDUCT 或 RELEASE。
- 统一幂等语义（归属 404 → 载荷比对 409 → 重放 200）与新增错误码；新写接口全部纳入 CLASSROOM_READ_ONLY=1 拦截。

## Capabilities

### New Capabilities

- `trading-foundation` 覆盖迁移双路径、数值口径、状态机与事件、幂等与只读横切。

### Modified Capabilities

无（不改 classroom-foundation 既有行为，仅扩展迁移与 seed）。

## Impact

server/migrations/004-*.sql（或 .js）、server/database.js、server/seed.json、server/index.js 横切助手；新增 tests/trading-foundation.test.js。后续 7 个后端模块变更与 3 个前端产品变更全部依赖本变更。
