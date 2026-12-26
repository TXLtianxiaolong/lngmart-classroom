# Tasks

## 1. 流水查询与导出

- [x] 1.1 实现 GET /api/ledger 三种过滤。tests/ops-reconciliation.test.js：按单号查到账/冻结/扣款（或释放），金额与订单一致、含余额快照与冲正关联；非运营 403；运行 `node --test tests/ops-reconciliation.test.js`。
- [x] 1.2 实现 CSV 导出并与页面数据逐行比对一致。

## 2. 对账校验

- [x] 2.1 实现 GET /api/reconciliation：到账 80,000 → 冻结 80,000 → 扣款 80,000 后三值全 0，I1/I2/I3 通过；流水重放 = 账户三值；人为构造差额时返回不一致数据供标红。
- [x] 2.2 覆盖拒单/撤单（RELEASE 计入 I2）、冲正（REVERSAL 计入 I1）、封顶（DEDUCT=frozen、waived 留痕）后的对账恒等式。

## 3. 账户状态与停滞可见

- [x] 3.1 实现停用/恢复（理由 + 审计）：停用后新单/新到账 409、存量订单可完结、冲正不受限；恢复后可新增。
- [x] 3.2 实现停滞订单列表数据（停留时长、可代确认/强制结算标记）。运行 `pnpm check` 完成全闭环回归。

## 验证记录（2026-12-26）

- `node --test tests/ops-reconciliation.test.js`：13 用例全部通过（流水三过滤/冲正关联/CSV 逐行一致/I1-I3 与流水重放/拒单-撤单-冲正-封顶恒等式/停用恢复口径与审计/停滞列表/HTTP 401-403-READ_ONLY）。
- `pnpm exec openspec validate add-reconciliation-module --strict`：通过。
- 全量 `pnpm check` 全闭环回归按波次约定由主协调者统一执行（3.2 的回归步骤待协调者波次边界跑完后确认）。
