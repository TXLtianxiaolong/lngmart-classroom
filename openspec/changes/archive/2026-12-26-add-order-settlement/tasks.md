# Tasks

## 1. 数据与接口

- [x] 1.1 迁移 v8 确认时间与幂等键。运行 `node --test tests/fulfillment.test.js tests/settlement.test.js` 验证新库、旧库升级及重启保留订单。
- [x] 1.2 实现双方确认、路由与订单读回，验证 `node --test tests/settlement.test.js tests/server.test.js` 覆盖权限、只读、非法状态、金额、其他订单冻结、余额不足、回滚、重复提交与保留接口。

## 2. 交割与核对

- [x] 2.1 卖家弹窗复用交货记录，核对金额与时间并防重复提交。在订单履约页打开核对、取消、重试并确认。
- [x] 2.2 卖家列表按状态与写权限显示操作。验证待买家确认仅可看记录，结算后刷新展示已结算金额。

## 3. 买家与助手

- [x] 3.1 买家 H5 显示五步进度与确认入口。确认后检查仍冻结，卖家结算后刷新检查金额与时间。
- [x] 3.2 双端 AI 订单摘要区分预计与实扣，运行 `node --test tests/ai-seller-tools.test.js tests/ai-buyer-tools.test.js tests/settlement.test.js`。

## 4. 回归

- [x] 4.1 运行 `pnpm check`。分别在桌面与 390px 打开后台和买家 H5，检查加载、空态、错误与恢复、只读和完整交割，留存截图与结果。
