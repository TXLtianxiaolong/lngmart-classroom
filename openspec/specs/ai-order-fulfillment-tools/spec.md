# ai-order-fulfillment-tools Specification

## Purpose

规范卖家 AI 助手的订单履约辅助工具（装卸凭证起草/修改草稿与接单/开始配送确认卡片），确保 AI 仅执行只读查询与风控预检，所有状态推进与凭证写入必须经卖家人工核对并主动点击确认后通过现有订单写接口完成。

## Requirements

### Requirement: 卖家 AI 装卸凭证起草与修改草稿工具

卖家 AI 助手 SHALL 提供 `draft_fulfillment` 工具（同时注册于实时 LLM Function Calling 工具表与本地预设解析回退），支持从自然语言、语音转写或磅单截图中提取目标订单、装卸净重、装卸凭证号、车牌号、铅封号与履约备注，在严格只读事务下核对订单归属、状态与合同结算口径并返回结构化 `fulfillmentDrafts` 草稿供人工核对修改后提交。

#### Scenario: 履约中订单起草首次提交装卸凭证草稿

- **WHEN** 卖家对处于 `IN_FULFILLMENT` 的归属订单发送包含装卸重量与凭证号的文本或上传磅单截图
- **THEN** `draft_fulfillment` 不写入数据库，返回 `mode: "create"`、`method: "POST"`、`endpoint: "/api/orders/{id}/fulfill"` 的可编辑草稿，包含实时试算的装卸吨差、合同结算口径、本单结算量与预计结算货款
- **AND** 若缺少必填项（如卸货凭证号），草稿仍可展示并标出待补全提示，便于卖家在卡片内补充后确认提交

#### Scenario: 待买家确认订单自动合并既有凭证生成修改草稿

- **WHEN** 卖家对处于 `PENDING_BUYER_CONFIRM` 的归属订单要求仅修改部分字段（如更正卸货净重或车牌号）
- **THEN** `draft_fulfillment` 自动保留原订单已提交的其他凭证字段并合并新值，返回 `mode: "edit"`、`method: "PUT"`、`endpoint: "/api/orders/{id}/fulfill"` 的草稿与重算后的预计结算货款
- **WHEN** 目标订单处于不可提交或不可修改状态（如 `PENDING_ACCEPTANCE`、`ACCEPTED`、`PENDING_SELLER_CONFIRM`、`COMPLETED`、`CANCELLED`）或不存在/非本方订单
- **THEN** 返回 `submittable: false` 与明确阻塞原因（或未匹配提示），禁止生成可提交写操作

### Requirement: 卖家 AI 接单与开始配送确认动作工具

卖家 AI 助手 SHALL 提供 `prepare_order_action` 工具（覆盖 `accept` 接单与 `start` 开始配送），在严格只读校验订单归属与前置状态后返回结构化 `orderActions` 确认卡片；前置状态不匹配时 MUST 返回不可执行说明而非越过状态机。

#### Scenario: 生成并人工确认接单或开始配送动作卡

- **WHEN** 卖家向 AI 助手提出对 `PENDING_ACCEPTANCE` 订单接单或对 `ACCEPTED` 订单开始配送（可附带车牌号与铅封号）
- **THEN** `prepare_order_action` 不修改数据库，返回 `executable: true` 的确认动作卡片（含目标订单号、线路、吨数、金额与目标写接口）
- **WHEN** 卖家对 `PENDING_ACCEPTANCE` 订单直接要求开始配送，或对已配送订单重复要求接单
- **THEN** 返回 `executable: false` 并以阻塞提示说明正确履约顺序

### Requirement: 悬浮 AI 助手履约草稿与确认卡片交互及权限隔离

卖家端悬浮 AI 助手 SHALL 渲染可编辑的装卸凭证草稿卡片与接单/发车确认卡片，提供实时结算试算、表单校验、防连点提交与页面列表自动刷新；只读实例下 MUST 禁用确认提交；买家身份与运营后台 MUST NOT 调用卖家履约工具。

#### Scenario: 卖家在 AI 卡片修改草稿并人工确认提交后同步列表

- **WHEN** 卖家在 AI 装卸凭证草稿卡片中核对或微调装卸重量与凭证号后点击确认提交（或在确认卡点击「确认接单」「确认开始配送」）
- **THEN** 前端调用对应的 `POST`/`PUT` 订单写接口，卡片更新为已提交状态并展示服务端返回的最新状态与结算金额，同时触发 `/?page=seller-orders` 列表刷新
- **WHEN** 当前实例处于只读模式，或买家尝试调用 `draft_fulfillment` / `prepare_order_action`
- **THEN** 卖家只读模式下禁用所有 AI 写确认按钮；买家调用卖家履约工具被服务端拒绝，不影响既有报价与查价能力
