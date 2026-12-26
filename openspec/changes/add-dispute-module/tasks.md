# Tasks

## 1. 异议与补证

- [x] 1.1 实现 dispute：异议 → DISPUTED、冻结不变、无额外资金流水；理由/证据必填缺失 422；重复异议 409 DISPUTE_ALREADY_OPEN。tests/measurement-dispute.test.js 运行 `node --test tests/measurement-dispute.test.js`。
- [x] 1.2 实现 dispute-evidence：卖家/买家补证仅追加、状态不变、双方互见；DISPUTED 下非裁决动作不改状态。

## 2. 终局裁决

- [x] 2.1 实现 resolve：默认合同口径量；ADJUST 必须落在 [min(实装,实收), max(实装,实收)]，越界 422；偏离默认无类别被拒；裁决引用履约版本；→ PENDING_BUYER_CONFIRM、settlement_source=ADJUDICATED、理由双方可见。
- [ ] 2.2 裁决后再异议 409 DISPUTE_FINAL；裁决后确认按复核量重算授权并完成交割（交割为联测步骤，依赖 add-settlement-module，待其完成后勾选）；二次不服仅记录意见；over_tolerance 原始标记保留。（异议侧已实现并测试：DISPUTE_FINAL 409、二次不服意见留痕、标记保留；仅「裁决后确认→完成交割」待联测。）

## 3. 自提限制与对照案例

- [x] 3.1 自提重量异议被拒；凭证异常异议 → 裁决仅 KEEP，任何 ADJUST 值 422 RESOLUTION_OUT_OF_RANGE。
- [ ] 3.2 课堂对照：装 20,000/收 19,900；先将 contract-01 切为按卸、再下新单走全流程，结算 19,900 kg / 79,600 元（订单口径以下单快照为准，R3.6；交割为联测步骤，依赖 add-settlement-module）；差 100 kg > 阈值 60 kg 超差、恰好等于阈值算偏差内。全流程中异议→补证→裁决→买家确认阶段冻结不变、无额外资金流水；最终确认按正常规则解冻扣款（需求 FR-07 A3 措辞澄清）。运行 `pnpm check`。（争议侧已实现并测试：阈值边界、按卸默认 19,900 kg / 79,600 元、异议→补证→裁决阶段冻结不变无额外流水；「买家确认→最终结算」与 `pnpm check` 待结算模块完成后联测。）
