# Proposal

## Why

卖家已能发价，采购员仍无法把本站报价转成订单。需要贯通到账、采购、履约、交割和核账，让三方凭同一订单号验证交付重量和实际扣款。

## What Changes

- 落实 [PRD V1.1](../../../docs/product-requirements.md) 评审 01–08、10–14，任务 01 回归，任务 02–06 分段交付。
- 补齐采购重试、交货退回、争议暂停与双方恢复、运营只读核账及补款提示。
- 前端围绕角色业务操作拆分，后端围绕可复用的产品能力拆分。取消和拒单由 [P1](../close-pending-orders/proposal.md) 承接。

## Capabilities

### New Capabilities

- `enterprise-funds` 企业账户、到账与冻结
- `trade-pricing` 选价校验、计量精度和成交价格
- `delivery-orders` 采购订单、归属与状态
- `delivery-evidence` 履约记录、凭证和合同计量
- `trade-settlement` 双方确认与结算
- `funds-ledger` 资金流水与查账

### Modified Capabilities

- `classroom-foundation` 开放现有交易菜单，保留身份、资料和报价能力

## Impact

涉及后台、买家 H5、同源 API、SQLite 迁移及回归测试。当前规格要求部分菜单留白，本变更以 PRD 为交付依据替换对应条款。
