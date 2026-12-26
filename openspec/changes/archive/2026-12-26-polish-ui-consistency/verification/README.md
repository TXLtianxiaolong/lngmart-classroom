# polish-ui-consistency 验收证据

- 验收时间：2026-12-26（Asia/Shanghai）
- 环境：`http://127.0.0.1:3000`（`node --watch` 开发服务），Playwright 浏览器；桌面 1280×800、窄屏 390×844（含 `hasTouch`/`isMobile` 触摸上下文）
- 范围：卖家后台、买家 H5 的呈现层优化，未改动业务接口与数据

## 自动化检查（任务 4.1）

- `pnpm lint`、`pnpm tokens:check`、`pnpm spec:check`：全部通过。
- `pnpm test`：108 项中 103 项通过；5 项失败均为 `tests/location-data.test.js` 预存 Windows 临时目录 `EPERM` 清理问题，与本变更无关。
- `buyer-confirm`/`confirm`/`cancel`/`ledger` 404 边界断言由 `tests/orders.test.js` 等保持通过。

## 浏览器复验（任务 4.2）

| 检查项 | 结果 |
| --- | --- |
| 卖家订单列表（桌面/390px）：状态徽标「待买家确认」accent 色 + 圆点；吨数/金额堆叠单元格渲染正常；无横向溢出 | 通过 |
| 交货记录弹窗：`[style]` 内联样式 0 处，`delivery-record-body` 计算样式 grid；徽标 `badge order-status-confirm`；装卸吨差 `−0.10 吨` | 通过 |
| 买家订单卡片（桌面/390px）：徽标 `badge order-status-confirm`、吨差 `−0.10 吨` 与卖家端一致；无横向溢出 | 通过 |
| 下单弹窗内联错误：非法吨数提交后字段下方显示错误、`aria-invalid=true`、汇总 `role=status` 保留、聚焦首错；输入后错误即时清除 | 通过 |
| 发布报价弹窗内联错误：非法出厂价提交后 `aria-invalid=true`、`aria-describedby=field-error-2`、字段下方错误文本正确 | 通过 |
| 移动端聚焦：390px 触摸上下文（`pointer: fine=false`）打开下单弹窗，焦点位于原生 dialog 默认关闭按钮而非吨数输入框，不唤起软键盘；桌面端保持自动聚焦 | 通过 |
| 减少动态偏好：`prefers-reduced-motion: reduce` 模拟下 loading spinner 计算样式 `animation-name: none`；AI 选站滚动代码按媒体查询降级为 `auto` | 通过 |
| 控制台：修复 `order-shared.js` 静态注册后，双端各页面导航均 0 错误 0 警告 | 通过 |

说明：复验初期出现一次 `/features/order-shared.js` 404，原因是服务端静态脚本白名单未包含新模块；已在 `server/index.js` 注册（开发服务 `--watch` 自动重载），此后导航无任何控制台错误。

## 截图清单

- `seller-orders-desktop-1280.png`：卖家订单列表（统一徽标与堆叠单元格）
- `seller-delivery-record-dialog-desktop.png`：交货记录弹窗（CSS 类化后）
- `quote-modal-inline-error-desktop.png`：发布报价逐字段内联错误
- `order-modal-mobile-no-autofocus.png`：390px 触摸环境打开下单弹窗不自动聚焦
- `buyer-orders-desktop-1280.png`：买家订单卡片（桌面整页）
- `buyer-orders-mobile-390.png`：买家订单卡片（390px 整页）
- `seller-orders-mobile-390.png`：卖家订单列表（390px）
