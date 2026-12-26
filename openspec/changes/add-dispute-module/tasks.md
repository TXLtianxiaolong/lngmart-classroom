# Tasks

## 1. 异议与补证

- [x] 1.1 实现 dispute：异议 → DISPUTED、冻结不变、无额外资金流水；理由/证据必填缺失 422；重复异议 409 DISPUTE_ALREADY_OPEN。tests/measurement-dispute.test.js 运行 `node --test tests/measurement-dispute.test.js`。
- [x] 1.2 实现 dispute-evidence：卖家/买家补证仅追加、状态不变、双方互见；DISPUTED 下非裁决动作不改状态。

## 2. 终局裁决

- [x] 2.1 实现 resolve：默认合同口径量；ADJUST 必须落在 [min(实装,实收), max(实装,实收)]，越界 422；偏离默认无类别被拒；裁决引用履约版本；→ PENDING_BUYER_CONFIRM、settlement_source=ADJUDICATED、理由双方可见。
- [x] 2.2 裁决后再异议 409 DISPUTE_FINAL；裁决后确认按复核量重算授权并完成交割（已与 add-settlement-module 真实 HTTP 联测：ADJUST 19,950 → confirm-receipt 重算授权 → confirm-settlement 结算 7,980,000 分、COMPLETED）；二次不服仅记录意见；over_tolerance 原始标记保留。

## 3. 自提限制与对照案例

- [x] 3.1 自提重量异议被拒；凭证异常异议 → 裁决仅 KEEP，任何 ADJUST 值 422 RESOLUTION_OUT_OF_RANGE。
- [x] 3.2 课堂对照：装 20,000/收 19,900；先将 contract-01 切为按卸、再下新单走全流程，结算 19,900 kg / 79,600 元（订单口径以下单快照为准，R3.6；已与 add-settlement-module 真实 HTTP 联测：DEDUCT 7,960,000 分、total 40,000 分、reserved 0）；差 100 kg > 阈值 60 kg 超差、恰好等于阈值算偏差内。全流程中异议→补证→裁决→买家确认阶段冻结不变、无额外资金流水；最终确认按正常规则解冻扣款（需求 FR-07 A3 措辞澄清）。运行 `pnpm check`（全量检查由协调者在波次边界统一执行；本模块已复跑 `node --test tests/measurement-dispute.test.js` 11 例全过与 `pnpm exec openspec validate add-dispute-module --strict`）。
