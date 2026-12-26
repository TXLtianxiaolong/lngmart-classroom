# Proposal

## Why

待接单订单若无法继续履约，买家仍会被占用采购额度。需要让双方在卖家接单前结束交易，并能追溯原因、操作身份及冻结释放结果。

## What Changes

- 落实 [PRD 评审 09](../../../docs/product-requirements.md)，在 [P0](../complete-delivery-trade/proposal.md) 完成后交付买家取消和卖家拒单。
- 接单、取消、拒单仅允许一次成功，不扩展到接单后退款或仲裁。

## Capabilities

### New Capabilities

- `pending-order-closure` 待接单终止、解冻与审计

### Modified Capabilities

无。复用 P0 的订单、账户和流水模块。

## Impact

涉及双方订单页、订单状态、企业余额与运营流水。保留正常接单及交割路径。
