## Why

处理下单结果未知、磅单核查和资金纠错问题，让课堂三方能按同一订单复核交割全过程。

## What Changes

在 PR #8 现有六段交易上扩展五项能力，原按装场景和旧库继续可用。

## Capabilities

### New Capabilities

- `order-recovery` 刷新恢复
- `weighbridge-evidence` 磅单上传与核对
- `contract-metering` 计量快照
- `ledger-audit` 冲正与自动对账
- `funds-history` 资金时间线

### Modified Capabilities

基础课堂身份与目录保持不变。

## Impact

交易服务、SQLite 升级、卖家与运营后台、买家 H5 和回归测试。
