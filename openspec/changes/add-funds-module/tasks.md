# Tasks

## 1. 到账登记

- [x] 1.1 实现 POST /api/deposits 与事务、balance_after 快照。tests/funds-ledger.test.js：登记 80,000 元后 total=8,000,000 分且可用同增；金额 ≤ 0/非整数分 422、企业不存在 404、账户停用 409；运行 `node --test tests/funds-ledger.test.js`。
- [x] 1.2 幂等与并发：同 paymentRef Promise.all 重复提交只入账一次、流水一条；同键改金额 409 并提示原金额；疑似重复（同企业同金额 10 分钟内）返回确认警示、确认后放行。
- [x] 1.3 实现 GET /api/deposits?paymentRef= 查回该笔到账；买家与运营端三值一致（同一 accountQuery）。

## 2. 冲正与冻结明细

- [x] 2.1 实现冲正：等额反向、理由留痕、原流水保留、可用不足 409、重复冲正 409、停用账户仍可冲正；冲正后余额复原并可用新单号重新登记。
- [ ] 2.2 /api/bootstrap 买家数据新增在途冻结明细（联测步骤，依赖 add-order-module，待其完成后勾选）；运行 `pnpm check` 确认既有买家资料测试不受影响。
