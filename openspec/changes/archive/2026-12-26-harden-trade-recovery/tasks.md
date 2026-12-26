# Tasks

## 1. 服务端一致性

- [x] 1.1 实施草稿版本、只读查单、缺口计算及到账标识，运行 node --test tests/trade.test.js tests/trade-migrations.test.js 验证交叉写入、角色隔离、重试与资金。

## 2. 三角色页面

- [x] 2.1 拆分核对和采购，清理拒单提示，刷新余额与缺口，保留两组文件选择，自动更新列表和到账回执。运行 node scripts/verify-trade-recovery.js 验证断网与交叉提交。

## 3. 交付

- [x] 3.1 桌面和 390px 分别运行两套浏览器脚本，保存证据，更新接口与操作指南，运行 pnpm check 和严格规格校验。
