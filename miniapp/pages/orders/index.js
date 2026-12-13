Page({
  data: {
    orders: [],
  },

  onShow() {
    this.loadOrders();
  },

  loadOrders() {
    // 学员接线：读取当前买家的订单列表，并使用真实订单 ID 打开详情。
  },

  openDeliveryForm() {
    wx.navigateTo({ url: '/pages/order-detail/index' });
  },
});
