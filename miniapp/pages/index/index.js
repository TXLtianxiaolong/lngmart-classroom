const { apiBaseUrl, classroomBuyerToken } = require('../../config');

const statusLabels = {
  ACTIVE: '生效中',
  APPROVED: '已审核',
  PENDING: '待审核',
  PENDING_REVIEW: '待审核',
  REJECTED: '审核未通过',
  SUSPENDED: '已停用',
  INACTIVE: '未启用',
  EXPIRED: '已过期',
};

function statusLabel(status) {
  return Object.prototype.hasOwnProperty.call(statusLabels, status)
    ? statusLabels[status]
    : '状态待核对';
}

function formatFen(fen) {
  const absolute = Math.abs(fen);
  const yuan = String(Math.floor(absolute / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const cents = String(absolute % 100).padStart(2, '0');
  return (fen < 0 ? '-' : '') + yuan + '.' + cents;
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function toBuyerView(payload) {
  if (!isRecord(payload)) return null;
  const { identity, scenario, buyer, contract, deliveryAddresses, account } = payload;
  if (
    !isRecord(identity) ||
    identity.role !== 'buyer' ||
    !isRecord(scenario) ||
    !Number.isFinite(scenario.plannedTons) ||
    !isRecord(buyer) ||
    typeof buyer.name !== 'string' ||
    !Array.isArray(deliveryAddresses)
  ) {
    return null;
  }

  if (
    contract !== null &&
    (!isRecord(contract) ||
      typeof contract.id !== 'string' ||
      typeof contract.expiresAt !== 'string')
  )
    return null;

  if (
    account !== null &&
    (!isRecord(account) ||
      ![account.totalFen, account.reservedFen, account.availableFen].every(Number.isSafeInteger))
  ) {
    return null;
  }

  if (
    !deliveryAddresses.every(
      (place) =>
        isRecord(place) &&
        typeof place.id === 'string' &&
        typeof place.name === 'string' &&
        typeof place.address === 'string',
    )
  ) {
    return null;
  }

  return {
    displayName: identity.displayName,
    buyerName: buyer.name,
    buyerStatus: statusLabel(buyer.status),
    buyerApproved: buyer.status === 'APPROVED',
    plannedTons: scenario.plannedTons,
    contract: contract && {
      id: contract.id,
      status: statusLabel(contract.status),
      active: contract.status === 'ACTIVE',
      expiresOn: contract.expiresAt.slice(0, 10),
    },
    deliveryAddresses: deliveryAddresses.map((place) => ({
      ...place,
      approved: place.status === 'APPROVED',
      status: statusLabel(place.status),
    })),
    account: account && {
      status: account.status === 'ACTIVE' ? '正常' : statusLabel(account.status),
      total: formatFen(account.totalFen),
      reserved: formatFen(account.reservedFen),
      available: formatFen(account.availableFen),
    },
  };
}

Page({
  data: {
    view: null,
    loading: true,
    error: '',
  },

  onLoad() {
    this.loadBootstrap();
  },

  onPullDownRefresh() {
    this.loadBootstrap();
  },

  loadBootstrap() {
    if (this.requestInProgress) return;
    this.requestInProgress = true;
    this.setData({ loading: true, error: '' });

    wx.request({
      url: apiBaseUrl.replace(/\/$/, '') + '/api/bootstrap',
      timeout: 8000,
      header: { Authorization: 'Bearer ' + classroomBuyerToken },
      success: (response) => {
        if (response.statusCode !== 200) {
          const apiError = response.data && response.data.error;
          const message =
            apiError && typeof apiError.message === 'string' && apiError.message.trim()
              ? apiError.message
              : '课堂服务暂时无法提供采购资料，请重试。';
          this.setData({ view: null, error: message });
          return;
        }

        const view = toBuyerView(response.data);
        this.setData({ view, error: view ? '' : '返回的买家资料不完整，请核对课堂服务后重试。' });
      },
      fail: () => {
        this.setData({ view: null, error: '无法连接课堂服务，请确认 API 已启动后重试。' });
      },
      complete: () => {
        this.requestInProgress = false;
        this.setData({ loading: false });
        wx.stopPullDownRefresh();
      },
    });
  },
});
