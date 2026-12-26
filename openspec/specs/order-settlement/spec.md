# order-settlement Specification

## Purpose

规范 LNG 配送订单的买家确认收货记录与卖家最终确认交割结算流程，确保仅订单归属方按顺序确认、双方不能替对方确认、最终确认在单事务内原子完成解冻与实扣并写入资金流水，且重复提交只扣款一次。

## Requirements

### Requirement: 买家确认收货记录

服务端 SHALL 提供 `POST /api/orders/{id}/buyer-confirm`，仅允许已认证、处于可写实例且为订单归属方的买家对 `PENDING_BUYER_CONFIRM`（待买家确认）状态的订单确认收货记录，将订单推进至 `PENDING_SELLER_CONFIRM`（待卖家确认）并记录 `buyerConfirmedAt`，且 MUST NOT 变更账户余额、冻结金额或写入资金流水。

#### Scenario: 买家确认收货记录后进入待卖家确认且资金维持冻结

- **WHEN** 归属买家对 `PENDING_BUYER_CONFIRM` 状态的订单调用 `POST /api/orders/{id}/buyer-confirm`
- **THEN** 返回 HTTP 200，订单状态变为 `PENDING_SELLER_CONFIRM` 并记录 `buyerConfirmedAt`
- **AND** 账户总余额、冻结金额、可用余额与资金流水条数均保持不变；买卖双方查询 `GET /api/orders` 均看到「待卖家确认」

#### Scenario: 拒绝越权角色、非归属订单、非法状态与只读模式

- **WHEN** 卖家或运营调用 `buyer-confirm` 返回 403 `FORBIDDEN`，未认证返回 401，只读模式返回 403 `READ_ONLY`，不存在或非本买家订单返回 404，非 `POST` 返回 405
- **WHEN** 买家对非 `PENDING_BUYER_CONFIRM` 订单（如履约中或已确认过的订单）调用 `buyer-confirm`
- **THEN** 返回 HTTP 409 `CONFLICT`，原订单状态与确认时间保持不变

### Requirement: 卖家最终确认交割并原子解冻扣款

服务端 SHALL 提供 `POST /api/orders/{id}/confirm`，仅允许已认证、处于可写实例且为订单归属方的卖家对 `PENDING_SELLER_CONFIRM`（待卖家确认）状态的订单执行最终确认。服务端 MUST 在同一数据库事务内按锁定到站价与合同结算量确定实际结算金额 `settledFen`，解除本单冻结额度并写入 `UNFREEZE` 流水、扣除账户总余额并写入 `DEDUCT` 流水、将订单置为 `COMPLETED`（已完成）且将本单 `frozenFen` 归零，且重复提交 MUST 只能结算一次。

#### Scenario: 卖家最终确认完成等额或少装结算并同步账户与流水

- **WHEN** 买家确认后，归属卖家对锁定到站价 `500000` 分/吨、冻结 `10000000` 分、结算量 `19.9` 吨（`settlementFen = 9950000`）的 `PENDING_SELLER_CONFIRM` 订单调用 `POST /api/orders/{id}/confirm`
- **THEN** 返回 HTTP 200 与更新后的订单，不向卖家返回买家账户或幂等键：订单状态变为 `COMPLETED`、`settledFen = 9950000`、`frozenFen = 0` 并记录 `sellerConfirmedAt`
- **AND** 账户 `reserved_fen` 减少 `10000000`、`total_fen` 减少 `9950000`、`available_fen` 增加 `50000`（多冻差额自动释放），数据库生成本单唯一的 `UNFREEZE`（`10000000`）与 `DEDUCT`（`9950000`）流水记录，重启服务后数据持久一致

#### Scenario: 超装余额充足时按实扣款，不足时整笔回滚

- **WHEN** 订单实际结算金额大于原冻结金额（如冻结 `10000000` 分、结算 `10500000` 分）且买家解冻后余额足够覆盖
- **THEN** 最终确认成功，解除 `10000000` 分冻结并实扣 `10500000` 分，余额与流水一致
- **WHEN** 买家解冻本单冻结额后的可用资金不足以覆盖实际结算金额
- **THEN** 返回 HTTP 409 `INSUFFICIENT_BALANCE` ，提示买家需补款且不披露具体账户余额或缺口，事务完整回滚，订单保持 `PENDING_SELLER_CONFIRM` 且账户与流水均无变化

#### Scenario: 防止跳过买家确认、防替签与防重复扣款

- **WHEN** 卖家对 `PENDING_BUYER_CONFIRM`（买家尚未确认）的订单调用 `confirm`，或买家/运营尝试替卖家调用 `confirm`
- **THEN** 跳过买家确认返回 HTTP 409 `CONFLICT`，非卖家身份返回 HTTP 403 `FORBIDDEN`，账户金额与流水不变
- **WHEN** 订单已完成结算后，卖家携带相同 `Idempotency-Key` 再次调用 `confirm`
- **THEN** 返回 HTTP 200（标记 `duplicate: true`），账户不二次扣款、不重复写入流水
- **WHEN** 订单已完成结算后，卖家未携带或携带不同 `Idempotency-Key` 再次调用 `confirm`
- **THEN** 返回 HTTP 409 `CONFLICT`，账户不二次扣款、不重复写入流水

#### Scenario: 跨单复用幂等键与并发提交

- **WHEN** 同一卖家用已经结算其他订单的键确认本单
- **THEN** 返回 409，不改变本单及资金。并发确认同一订单时仅一次写入，后续请求遵循上述重放规则

#### Scenario: 保护其余冻结与失败回滚

- **WHEN** 同账户另有订单冻结，卖家确认本单
- **THEN** 仅释放本单冻结。若账户不可用、冻结不足或可用资金不足则拒绝结算，若第二条流水写入失败则回滚本次所有变更，解决原因后可重试

#### Scenario: 仅允许本方按契约提交

- **WHEN** 卖家确认请求缺少身份、处于只读实例、访问他人订单、使用错误方法或尝试指定金额
- **THEN** 分别返回 401、403、404、405 或 400，订单与账务不变

### Requirement: 订单交割确认字段无损迁移

课堂 SQLite 数据库 SHALL 通过 v8 迁移为 `orders` 表新增买家确认时间、卖家确认时间、最终确认幂等键字段及索引，兼容全新空库与已有 v7 课堂库无损升级并 MUST 保留既有订单、报价、到账、流水与余额。

#### Scenario: v7 已有课堂库无损升级到 v8

- **WHEN** 使用已有 `PENDING_BUYER_CONFIRM` 订单与冻结余额的 v7 课堂数据库启动服务
- **THEN** 数据库无损升级到 v8，既有订单履约记录、冻结余额与资金流水完好保留并可立即执行买家确认与卖家最终结算

### Requirement: 双端交割确认界面、进度联动与一致性约束

买家 H5 `/buyer/?page=orders` 与卖家后台 `/?page=seller-orders` SHALL 复用统一订单状态与数值格式化模块且不使用内联样式；买家端提供 5 步配送交割进度与「确认收货记录」操作，卖家端仅在买家确认后提供「确认结算」核对弹窗，只读模式隐藏双方写操作，并在桌面与 390px 窄屏宽度下均可正常使用。

#### Scenario: 买卖双方接力完成交割确认并在双端与 AI 助手同步可见

- **WHEN** 买家在 `/buyer/?page=orders` 点击「确认收货记录」后，卖家在 `/?page=seller-orders` 打开「确认结算」弹窗核对金额并确认完成结算
- **THEN** 买家端订单依次更新为「待卖家确认」与「已完成」，展示实扣结算货款与双方确认时间；卖家端列表与交货记录弹窗显示已结算金额与完整时间线；双端 AI 助手订单查询同步返回已结算状态与实扣金额

#### Scenario: 等待与恢复

- **WHEN** 买家已确认且卖家尚未确认
- **THEN** 买家看到等待卖家和仍冻结的说明，卖家可核对实扣与解冻金额。双端仅在已完成时展示实扣金额
- **WHEN** 列表为空、读取中、断网或提交失败
- **THEN** 分别显示空态、进度、重试或错误提示，恢复后能读到当前订单，切换身份后不显示上一身份的操作
