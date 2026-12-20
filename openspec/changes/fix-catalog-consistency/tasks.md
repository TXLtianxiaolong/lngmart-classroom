# Tasks

## 1. 修复与回归

- [x] 1.1 修复换点污染。执行 `node --test tests/location-picker.test.js`，在买家、卖家表单连续换点，核对手动修正和缺项拦截。
- [x] 1.2 统一线路状态展示与停用边界。执行 `node --test tests/catalog.test.js`，从货源停用、线路筛选到配置停用和恢复逐步回查。
- [x] 1.3 统一合同有效期判断。执行 `node --test tests/contract-status.test.js`，对照昨天、当天、明天以及显式失效状态。

## 2. 交付检查

- [x] 2.1 用独立 SQLite 在桌面和 390px 复测，保存证据，执行 `pnpm check` 和 OpenSpec 严格校验。
