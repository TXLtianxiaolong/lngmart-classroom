# Design

## 页面与状态

- ops-deposits：登记表单（金额元输入换算整数分提交）；疑似重复返回时弹确认（同企业同金额 10 分钟内），确认后放行；冲正弹窗理由必填、展示原单金额与可用余额，不足时错误文案；最近登记列表含 payment_ref、金额、冲正状态与关联。
- ops-accounts：账户表格三值（元）；停用/恢复弹窗理由必填；对账面板逐项 I1/I2/I3 期望值/实际值/差额，不一致标红，附流水重放结果与 CSV 入口。
- ops-ledger：五类型徽标（DEPOSIT/FREEZE/DEDUCT/RELEASE/REVERSAL）+ 过滤器（paymentRef/orderId/buyerId）+ 导出按钮；裁决工作台：双方证据并列、默认值=合同口径量、KEEP/ADJUST 切换（ADJUST 输入区间提示 [min,max]）、偏离默认必选类别（磅单差错/封签异常/偷液证据）+ 凭证引用 + 履约版本选择；自提单仅 KEEP 可选。
- 停滞列表：订单号、当前状态、停滞时长；PENDING_BUYER_CONFIRM 露出代确认（凭装卸凭证）、PENDING_SELLER_CONFIRM 露出强制结算（按买家已确认量、可封顶）；操作二次确认。

## 接口依赖

POST /api/deposits、/:id/reverse；GET /api/deposits、/api/accounts、/api/ledger(+export)、/api/reconciliation；POST /api/accounts/:id/status、/api/orders/:id/resolve、/proxy-confirm、/force-settle。

## 业务数据

金额元展示/整数分传输；对账差额、停滞时长、裁决默认量全部服务端派生只读；CSV 与页面同源。

## 复用组件

沿用后台布局与 page 路由、tokens.css、表格/弹窗/表单组件；与卖家页共用订单详情与证据展示组件。
