const { readBuyerBootstrap } = require('../../services/buyer-bootstrap');
const { addressDetailUrl } = require('../../services/delivery-address');

Page({
  data: {
    view: null,
    loading: false,
    error: '',
  },

  onLoad() {
    return this.loadBootstrap();
  },

  onPullDownRefresh() {
    return this.loadBootstrap();
  },

  async loadBootstrap() {
    if (this.data.loading) return;
    this.setData({ loading: true, error: '' });
    try {
      this.setData({ view: await readBuyerBootstrap() });
    } catch (error) {
      this.setData({ view: null, error: error.message });
    } finally {
      this.setData({ loading: false });
      wx.stopPullDownRefresh();
    }
  },

  openAddressDetail(event) {
    const address = this.data.view?.deliveryAddresses.find(
      (item) => item.id === event.currentTarget.dataset.id,
    );
    if (address?.approved) wx.navigateTo({ url: addressDetailUrl(address.id) });
  },
});
