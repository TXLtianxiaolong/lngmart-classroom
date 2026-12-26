# ui-consistency Specification

## Purpose

统一卖家后台与买家 H5 的界面呈现与交互细节：订单状态徽标和数值格式只有一个来源、弹窗表单提供逐字段内联错误与合理的聚焦策略、动效支持减少动态偏好、颜色由共享设计变量驱动，且不得改变任何业务流程与接口行为。

## Requirements

### Requirement: 订单状态与数值展示唯一来源

卖家后台订单列表、装卸凭证/交货记录弹窗与买家 H5 订单卡片 SHALL 使用同一共享模块渲染订单状态标签与状态徽标，并 MUST 对同一订单状态呈现一致的中文标签与一致的状态色语义；装卸净重、结算量与装卸吨差 SHALL 使用同一共享格式化函数，吨差负值 MUST 使用排版减号 `−`。

#### Scenario: 同一订单在双端呈现一致

- **WHEN** 卖家打开 `/?page=seller-orders` 或交货记录弹窗、买家打开 `/buyer/?page=orders` 查看同一笔 `PENDING_BUYER_CONFIRM` 订单
- **THEN** 双端状态标签均为「待买家确认」且状态色语义一致，装卸吨差均显示为 `−0.10 吨` 形式（非 ASCII 连字符 `-`），金额与吨数数值一致

### Requirement: 弹窗表单逐字段内联错误

发布报价、登记到账、选价下单与提交装卸凭证弹窗 SHALL 在校验失败时于出错字段下方显示对应的内联错误文本，通过 `aria-describedby` 与字段关联并将出错字段标记 `aria-invalid`，同时 MUST 保留表单级汇总提示并聚焦首个出错字段；用户修正输入后对应内联错误 MUST 被清除。

#### Scenario: 提交非法装卸净重

- **WHEN** 卖家在提交装卸凭证弹窗将装货净重留空或填入超过两位小数的数值并提交
- **THEN** 装货净重字段下方显示该字段的内联错误、字段被标记 `aria-invalid` 并获得焦点，表单不发请求；修正输入后该内联错误消失

### Requirement: 弹窗与面板的聚焦策略

选价下单、提交装卸凭证弹窗与 AI 助手面板 SHALL 仅在精确指针设备（`pointer: fine`，桌面）打开时自动聚焦首要输入框，在触摸设备（`pointer: coarse`）打开时 MUST NOT 自动聚焦以避免弹出软键盘遮挡内容；原生 `<dialog>` 的 Esc 关闭与焦点圈定行为保持不变。

#### Scenario: 窄屏触摸环境打开下单弹窗

- **WHEN** 买家在 390px 触摸环境打开选价下单弹窗或 AI 助手面板
- **THEN** 输入框不自动聚焦、软键盘不被唤起，用户可完整阅读订单摘要后手动点选输入框

### Requirement: 动效支持减少动态偏好

加载 spinner 与脚本触发的平滑滚动 SHALL 提供 `prefers-reduced-motion` 降级：减少动态偏好下旋转动画 MUST 停止或替换为静态呈现，`scrollIntoView` MUST 使用即时跳转而非平滑滚动。

#### Scenario: 减少动态偏好用户加载页面

- **WHEN** 操作系统开启减少动态偏好的用户打开任意工作台页面或触发 AI 选站跳转
- **THEN** 加载指示不旋转，页面滚动即时完成，不出现持续平滑动画

### Requirement: 颜色经共享设计变量驱动

本次触及的焦点环、输入边框与悬停边框等颜色 SHALL 由 `design/tokens.json` 生成的 `web/tokens.css` 变量提供，新增或修改的界面样式 MUST 复用共享变量而非新增硬编码色值；履约相关组件 MUST NOT 使用内联样式定义布局与配色，统一由 CSS 类承载。

#### Scenario: 修改设计变量后双端一致生效

- **WHEN** 修改 `design/tokens.json` 中的颜色变量并运行 `pnpm tokens`
- **THEN** 卖家后台与买家 H5 经 `pnpm tokens:check` 校验生成物最新，相关组件颜色同步变化且浏览器无样式回归
