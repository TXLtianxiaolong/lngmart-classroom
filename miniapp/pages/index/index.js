const { readBuyerBootstrap } = require('../../services/buyer-bootstrap');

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
});
