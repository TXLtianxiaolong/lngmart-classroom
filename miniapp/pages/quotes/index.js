const { readBuyerBootstrap } = require('../../services/buyer-bootstrap');
const { addressDetailUrl } = require('../../services/delivery-address');

Page({
  data: {
    view: null,
    quotes: [],
    deliveryAddressIndex: 0,
    loading: false,
    error: '',
  },

  onLoad() {
    return this.loadQuotes();
  },

  onPullDownRefresh() {
    return this.loadQuotes();
  },

  async loadQuotes() {
    if (this.data.loading) return;
    this.setData({ loading: true, error: '' });
    try {
      const previousAddress = this.data.view?.deliveryAddresses[this.data.deliveryAddressIndex];
      const view = await readBuyerBootstrap();
      const deliveryAddressIndex = Math.max(
        0,
        view.deliveryAddresses.findIndex((address) => address.id === previousAddress?.id),
      );
      this.setData({ view, deliveryAddressIndex });
      // 学员接线：按当前收货地读取已发布报价，并用服务端结果更新 quotes。
    } catch (error) {
      this.setData({ view: null, quotes: [], error: error.message });
    } finally {
      this.setData({ loading: false });
      wx.stopPullDownRefresh();
    }
  },

  onDeliveryAddressChange(event) {
    const index = Number(event.detail.value);
    if (!Number.isInteger(index) || !this.data.view?.deliveryAddresses[index]) return;
    this.setData({ deliveryAddressIndex: index });
  },

  openAddressDetail() {
    const address = this.data.view?.deliveryAddresses[this.data.deliveryAddressIndex];
    if (address?.approved) wx.navigateTo({ url: addressDetailUrl(address.id) });
  },

  openOrderForm() {
    if (!this.data.view) return;
    const address = this.data.view.deliveryAddresses[this.data.deliveryAddressIndex];
    const query = address ? '?deliveryAddressId=' + encodeURIComponent(address.id) : '';
    wx.navigateTo({ url: '/pages/order-create/index' + query });
  },
});
