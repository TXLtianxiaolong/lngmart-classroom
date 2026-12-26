# add-order-fulfillment 验收证据（任务 4.2）

- 验收时间：2026-12-26（Asia/Shanghai）
- 环境：本机 `http://127.0.0.1:3000`，真实课堂库 `data/classroom.sqlite`（已迁移至 v7），Node 24 + pnpm，Playwright 浏览器
- 角色：卖家「课堂卖家 A」（`/?page=seller-orders`）、买家「课堂买家 A」（`/buyer/?page=orders`）

## 自动化检查（任务 4.1）

- `pnpm lint`：通过，无报错。
- `pnpm spec:check`：11 个变更/规格 + 4 个归档全部通过。
- `pnpm test`：108 项中 103 项通过；5 项失败全部为 `tests/location-data.test.js` 既有 Windows 临时目录 `EPERM` 清理问题（任务 4.1 明确排除），与本变更无关。
- `node --test tests/fulfillment.test.js`：6/6 通过（空库 v7 初始化、v6→v7 无损迁移、按装/按卸全流程、越权/状态机/参数校验、重启持久性）。
- `node --test tests/ai-seller-tools.test.js tests/ai-buyer-tools.test.js`：15/15 通过。
- 预存问题：`pnpm check` 中的 `format:check` 对全仓 85 个既有文件（归档文档、旧页面等）报 Prettier 格式警告，非本变更引入；`tokens:check` 经 `pnpm tokens` 重新生成后通过（内容与 HEAD 一致，仅换行符差异）。

## 浏览器点验（任务 4.2）

说明：`ORD-001` 已在当日 13:32（实现阶段）真实执行过「接单 → 开始配送 → 提交装卸凭证（装货 20 吨 / 卸货 19.9 吨）」，接单/发车/提交凭证时间戳齐全。本次点验针对该真实订单核对最终状态、双端展示、只读交货记录弹窗与实时 AI 回答，未重复推进状态机（状态迁移与防重已由 `tests/fulfillment.test.js` 覆盖）。

| 检查项 | 结果 |
| --- | --- |
| 卖家列表（1280×800）：ORD-001 状态「待买家确认」，结算 20.00 吨，预计结算 100,000.00 元（冻结 100,000.00） | 通过 |
| 卖家「查看交货记录」弹窗：时间线、装卸净重 20.00/19.90 吨、吨差 −0.10 吨、凭证 LD/UL-20261226-01、车牌 沪A88201、铅封 SEAL-2026-01、按装结算、结算量 20 吨、预计结算 100,000.00 元、冻结未扣款提示 | 通过 |
| 卖家实时 AI（k3.2-flash，调用 `list_orders`）：准确回答待买家确认、装 20/卸 19.9 吨、按装结算 20 吨、预计结算 100,000.00 元 | 通过 |
| 买家 H5（1280×800）：4 步配送进度条（待接单✓ 已接单✓ 履约中✓ 待买家确认·当前）、交货与结算核对区块完整、冻结 100,000.00 元提示 | 通过 |
| 买家实时 AI（k3.2-flash，调用 `list_buyer_orders`、`get_buyer_profile`）：准确回答进度、装卸重量、凭证号、结算金额及冻结 100,000.00 元不变（总额 100,000.00 / 可用 0.00） | 通过 |
| 买家账户 API 复核：`totalFen=10000000`、`reservedFen=10000000`、`availableFen=0`，冻结金额未变 | 通过 |
| 390×844 窄屏：买家 H5 与卖家后台 `scrollWidth=375 ≤ innerWidth=390`，均无横向溢出（卖家表格 `.table-scroll` 容器内滚动） | 通过 |
| 控制台错误：卖家端与买家端全程 0 Errors / 0 Warnings | 通过 |

## 截图清单

- `seller-orders-desktop-1280.png`：卖家订单履约列表（桌面）
- `seller-delivery-record-dialog-desktop.png`：卖家「查看交货记录」只读弹窗（桌面）
- `seller-ai-fulfillment-answer-desktop.png`：卖家 k3.2-flash 履约问答（桌面）
- `seller-orders-mobile-390.png`：卖家订单履约列表（390px）
- `buyer-orders-desktop-1280.png`：买家订单进度条与交货核对（桌面，整页）
- `buyer-orders-mobile-390.png`：买家订单进度条与交货核对（390px，整页）
- `buyer-ai-fulfillment-answer-mobile-390.png`：买家 k3.2-flash 履约与冻结资金问答（390px）
