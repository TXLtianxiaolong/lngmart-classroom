# 配送交易

## Why

六个交易入口仍在占位，课堂无法从发价走到核账。

## What Changes

按学生任务卡 01～06 和九项决策接通报价、到账、下单、履约、确认和流水。保留原地址，不做库存、取消、拒单、争议和卖家账户。

## Capabilities

### New Capabilities

- `lng-trade` 约定三方交易与资金一致性。

### Modified Capabilities

- `classroom-foundation` 将交易占位页替换为可操作页面。

## Impact

新增 SQLite 迁移、同源交易接口、后台与 H5 共享组件、权限及账务测试。
