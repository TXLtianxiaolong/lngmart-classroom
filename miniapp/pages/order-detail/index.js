Page({
  onLoad(options) {
    this.loadOrder(options.orderId);
  },

  loadOrder() {
    // 学员接线：凭订单 ID 读取订单状态、履约信息和结算数据。
  },

  confirmDelivery() {
    // 学员接线：仅待买家确认的订单开放此动作，成功后重新读取订单详情。
  },
});
