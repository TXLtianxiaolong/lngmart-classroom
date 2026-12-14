const { readBuyerBootstrap } = require('../../services/buyer-bootstrap');
const { addressDetailUrl, validCoordinates } = require('../../services/delivery-address');

Page({
  data: {
    address: null,
    coordinates: null,
    mapLocation: null,
    markers: [],
    loading: false,
    missing: false,
    error: '',
    previewFailed: false,
    mapError: '',
    copyError: '',
  },

  onLoad(options = {}) {
    this.deliveryAddressId = options.deliveryAddressId;
    return this.loadAddress();
  },

  onPullDownRefresh() {
    return this.loadAddress();
  },

  async loadAddress() {
    if (this.data.loading) return;
    if (!this.deliveryAddressId) {
      this.setData({
        address: null,
        coordinates: null,
        mapLocation: null,
        markers: [],
        missing: true,
      });
      wx.stopPullDownRefresh();
      return;
    }
    this.setData({ loading: true, missing: false, error: '' });

    try {
      const buyer = await readBuyerBootstrap();
      const place = buyer.deliveryAddresses.find(
        (item) => item.id === this.deliveryAddressId && item.approved,
      );
      const location = validCoordinates(place?.location);
      const mapLocation = validCoordinates(place?.wechatLocation);
      this.setData({
        address: place
          ? {
              ...place,
              region: [place.province, place.city, place.district].filter(Boolean).join(' '),
            }
          : null,
        coordinates: location
          ? { latitude: location.latitude.toFixed(6), longitude: location.longitude.toFixed(6) }
          : null,
        mapLocation,
        markers: mapLocation
          ? [{ id: 1, ...mapLocation, iconPath: '/assets/location-pin.png', width: 24, height: 32 }]
          : [],
        missing: !place,
        previewFailed: false,
        mapError: '',
        copyError: '',
      });
    } catch (error) {
      this.setData({
        address: null,
        coordinates: null,
        mapLocation: null,
        markers: [],
        error: error.message,
      });
    } finally {
      this.setData({ loading: false });
      wx.stopPullDownRefresh();
    }
  },

  onShareAppMessage() {
    if (!this.data.loading && this.data.address) {
      return { title: '收货地详情', path: addressDetailUrl(this.data.address.id) };
    }
    return { title: '采购报价', path: '/pages/quotes/index' };
  },

  onMapPreviewError() {
    this.setData({ previewFailed: true });
  },

  openMap() {
    const { address, loading, mapLocation } = this.data;
    if (loading || !address || !mapLocation) return;
    if (typeof wx.openLocation !== 'function') {
      this.setData({ mapError: '当前微信环境无法打开地图，请核对页面中的地址与坐标。' });
      return;
    }
    this.setData({ mapError: '' });
    wx.openLocation({
      ...mapLocation,
      name: address.name,
      address: address.address,
      scale: 16,
      fail: () => {
        this.setData({ mapError: '微信地图打开失败，可重试或核对页面中的地址与坐标。' });
      },
    });
  },

  copyCoordinates() {
    const { coordinates, loading } = this.data;
    if (loading || !coordinates) return;
    if (typeof wx.setClipboardData !== 'function') {
      this.setData({ copyError: '请长按坐标手动复制。' });
      return;
    }
    this.setData({ copyError: '' });
    wx.setClipboardData({
      data: coordinates.latitude + ', ' + coordinates.longitude,
      fail: () => this.setData({ copyError: '复制失败，可长按坐标手动复制。' }),
    });
  },

  returnToQuotes() {
    wx.switchTab({ url: '/pages/quotes/index' });
  },
});
