const { readBuyerBootstrap } = require('../../services/buyer-bootstrap');
const { addressDetailUrl } = require('../../services/delivery-address');

Page({
  data: {
    view: null,
    deliveryAddressIndex: 0,
    loading: false,
    error: '',
  },

  onLoad(options = {}) {
    this.deliveryAddressId = options.deliveryAddressId;
    return this.loadBootstrap();
  },

  async loadBootstrap() {
    if (this.data.loading) return;
    this.setData({ loading: true, error: '' });
    try {
      const view = await readBuyerBootstrap();
      const deliveryAddressIndex = Math.max(
        0,
        view.deliveryAddresses.findIndex((address) => address.id === this.deliveryAddressId),
      );
      this.setData({ view, deliveryAddressIndex });
    } catch (error) {
      this.setData({ view: null, error: error.message });
    } finally {
      this.setData({ loading: false });
    }
  },

  onDeliveryAddressChange(event) {
    const index = Number(event.detail.value);
    const address = Number.isInteger(index) && this.data.view?.deliveryAddresses[index];
    if (!address) return;
    this.deliveryAddressId = address.id;
    this.setData({ deliveryAddressIndex: index });
  },

  openAddressDetail() {
    const address = this.data.view?.deliveryAddresses[this.data.deliveryAddressIndex];
    if (address?.approved) wx.navigateTo({ url: addressDetailUrl(address.id) });
  },

  submitOrder() {
    // 学员接线：核对选中报价、收货地和金额，提交订单后从服务端读回结果。
  },
});
