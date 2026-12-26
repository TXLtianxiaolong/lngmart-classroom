# Design

## 页面与状态

- seller-quotes：列表含状态（ACTIVE/VOIDED）、remaining/supply、有效期、deliverBy；发布表单字段校验提示（正数、未来时刻）；作废二次确认；重发预填原参数、展示 related 关联。
- seller-orders 详情按状态露出操作区：PENDING_ACCEPT（接单/拒单 + 要求到站时间明示）、ACCEPTED（报备可改 + 开始配送）、FULFILLING（装货表单 + 卸货只读 + 提交结算量）、PENDING_BUYER_CONFIRM（撤回重提一次）、DISPUTED（补证 + 证据并列）、PENDING_SELLER_CONFIRM（最终确认三选项）、终态只读。
- 装货表单：装前/装后车重输入、实装量服务端算差只读；超上限 422 错误文案；磅单号+照片引用、铅封号+封签照片。
- 最终确认：结算 ≤ 冻结直接确认；结算 > 冻结按授权与余额露出——自动补差说明 / 封顶结算（明示放弃超额 X 元）/ 等待补款（缺口与指引）；完成后展示结算量、单价、结算金额、补差/封顶信息、扣款流水号。
- 标记：seal_abnormal / over_tolerance / 待补款 / arrival_overdue 文字+颜色；停滞时长展示。

## 接口依赖

POST /api/quotes、/:id/void；GET /api/orders(+/:id)；POST /api/orders/:id/accept、/reject、/vehicle(PUT)、/dispatch、/load、/fulfillment(?resubmit=1)、/dispute-evidence、/confirm-settlement(mode=CAP)。

## 业务数据

金额元展示/分传输、重量吨展示（≤3 位小数）/kg 传输；建议结算量、净重、超差百分比全部服务端派生只读。

## 复用组件

沿用 web/app.js 后台布局、page 路由、tokens.css、表单/表格/弹窗组件；与运营页共用订单详情组件。
