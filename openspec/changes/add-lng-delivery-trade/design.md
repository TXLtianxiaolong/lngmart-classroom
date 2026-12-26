# Design

## Context

从已有 server/index.js 路由白名单、bootstrap 身份、catalog 目录和 SQLite 账户扩展。沿用 web/app.js、web/buyer/app.js 与 web/ui.js 的导航和共享 tokens.css。六个入口现为占位，目标见 proposal.md 与两份增量规格。

## Goals / Non-Goals

让前后端共享订单状态、凭证版本和账务口径。沿用课堂单服务，无独立支付、派车、消息服务或真实资料。

## Decisions

### 同源接口约定（拟定）

以下路径前缀 /api。沿用 Bearer 身份，服务端决定主体。GET /orders 和 /orders/:id 返回 orderNo、status、version、allowedActions、到站时间、成交快照和本角色可见资料。订单所属卖家在待接单时可核对目的站，线路目录不扩权。所有订单操作都是 POST /orders/:id/动作。

| 业务       | 调用和关键输入                                                                                 | 输出与状态                                                                                                              |
| ---------- | ---------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| 发价查价   | POST /quotes，sourceSiteId、factoryFenPerTon、expiresAt。GET /quotes，买家带 deliveryAddressId | quoteId、freightFenPerTon、deliveredFenPerTon、有效期                                                                   |
| 到账       | POST /deposits，buyerId、paymentNo、amountFen                                                  | 到账流水与账户三项金额，补款沿用此接口                                                                                  |
| 下单       | POST /orders，quoteId、deliveryAddressId、plannedKg、requiredArrivalAt、核对过的单价           | 服务端重算，价格变化返回冲突须重核。成功 PENDING_ACCEPTANCE                                                             |
| 卖家处置   | accept 或 reject(reason)，已接单后 dispatch                                                    | ACCEPTED 或 CLOSED，配送后 IN_TRANSIT                                                                                   |
| 两地凭证   | unloading 或 loading，按角色传重量 kg 和文件。GET /orders/:id/evidence/:evidenceId 按单授权    | 返回 evidenceId、类型、提交人、时间。仅履约中或待补正可追加                                                             |
| 汇总与退回 | submit 引用两地当前凭证，return(reason) 退回                                                   | PENDING_BUYER 或 CORRECTION_REQUIRED。重提生成新 revision，仍需买家确认                                                 |
| 双确认     | confirm-receipt 与 settle 均带 revision                                                        | PENDING_SELLER 后可结算。短缺转 AWAITING_FUNDS，返回 shortfallFen，买家、卖家可见。补足仍由卖家重试 settle 至 COMPLETED |
| 运营复核   | GET /ledger 按 paymentNo 或 orderNo，GET /settlements/:orderNo                                 | 企业、流水类型、金额、时间、冻结释放、合同计量、订单单价、结算量和实际扣款，只读                                        |

### 数据、重试与资金

1. 使用 quotes、orders、evidence、delivery_revisions、order_events、deposits、ledger 关联现有 ID。保留成交价格分项、计量依据、计划量和站点快照，避免目录变动重算旧单。小规模课堂凭证使用 SQLite 私有二进制存储，便于原件和元数据一同提交，避免公开静态路径。原始记录仅追加。
2. 客户端每次新动作生成 requestId，超时沿用。服务器先核身份、归属和请求指纹，再查已成功结果，最后检查状态与 version。相同重放返回原结果并重新读取详情，异参冲突。付款单号、订单冻结及扣款设独立唯一约束。409 提示刷新，422 提示修正，401/403 禁止继续。凭证变更增加 version，阻止旧页覆盖。
3. 每次写入在 SQLite 事务中复核。到账与流水同写。下单、冻结与流水同写。拒单、原因、关闭、解冻与释放记录同写。接拒单互斥。退回保留冻结并锁定旧版本。买家确认锁定本次凭证，运营不可代办。
4. 账户总额 T、全部冻结 R、本单冻结 F、应结 S，均为安全整数分。缺口为 max(0, S − F − (T − R))。不足只更新待补款状态和事件，定向补款等额增加 T、R、F，卖家续结时重新核算。足额时在同一事务内写 T−S、R−F、释放及扣款记录、订单完成。失败全回滚。释放只减冻结。以明细事件区分释放与实际扣款。
5. 为避免浮点误差，拟用整数千克传重量，界面以吨展示，按单价乘千克再除以 1,000。吨保留三位，元保留两位，最终金额按分四舍五入。API 时间带时区。前端不自行裁定金额和权限。

### 页面与恢复

卖家 seller-quotes、seller-orders，运营 ops-deposits、ops-ledger 及 ops-accounts，买家 quotes、orders、profile 各自读回 API。按 allowedActions 展示动作，提交中防重，切角色丢弃迟到响应。失败保留可重试输入，空结果提示下一步，未知金额不填零。后台与 H5 桌面及 390px 均需键盘可达、可看原件、可读错误。

## Risks / Trade-offs

- 旧版课堂包仍要求占位 → 先核对 prepare-classroom-development-kit 的归档顺序，若引入 classroom-interface 占位条款，同步准备替换后再合并，不直接修改其他变更。
- 补款到账后可能被其他订单占用 → 指定订单补款同步增加本单及企业冻结并记专款流水，卖家续结时按含专款的 F 重算。
- 旧库升级 → 先备份，新增表和索引，验证新库、已有库与二次启动。失败回滚迁移，已有交易后停写核账，保留增量记录，不用旧快照覆盖新账。

## Open Questions

无未定计量参数。文件暂采用 PNG、JPEG、PDF，单件最多 3 MiB。

## Implementation

详见 api.md。订单快照、事件和提交版本随订单聚合存储，磅单独立按订单鉴权。重放结果与写入同一事务持久化。运营可查最终确认版及历史原件，不能变更。
