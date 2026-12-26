import { formatYuan, settlementBasisLabel } from '../ui.js';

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
  return Object.hasOwn(statusLabels, status) ? statusLabels[status] : '状态待核对';
}

function contractLabel(status) {
  if (status === 'SUSPENDED') return '已暂停';
  if (status === 'DISABLED') return '已停用';
  if (status === 'INVALID') return '待核对';
  return statusLabel(status);
}

function hasText(value) {
  return typeof value === 'string' && value.trim() !== '';
}

function validAccount(account, buyerId) {
  const { totalFen, reservedFen, availableFen } = account;
  return (
    account.buyerId === buyerId &&
    hasText(account.status) &&
    [totalFen, reservedFen, availableFen].every(Number.isSafeInteger) &&
    reservedFen >= 0 &&
    availableFen >= 0 &&
    totalFen - reservedFen === availableFen
  );
}

function addressView(place) {
  const { id, code, name, address, province, city, district, updatedAt } = place;
  const { latitude, longitude } = place.location ?? {};
  const validPoint =
    Number.isFinite(latitude) &&
    Math.abs(latitude) <= 90 &&
    Number.isFinite(longitude) &&
    Math.abs(longitude) <= 180;
  return {
    id,
    code,
    name,
    address,
    province,
    city,
    district,
    updatedAt,
    approved: true,
    status: '可用',
    location: validPoint ? { latitude, longitude } : null,
  };
}

export function toBuyerView(payload) {
  const { identity, scenario, buyer, contract, deliveryAddresses, account } = payload ?? {};
  if (
    identity?.role !== 'buyer' ||
    !hasText(identity.displayName) ||
    !hasText(buyer?.id) ||
    identity.subjectId !== buyer.id ||
    !hasText(buyer.name) ||
    !hasText(buyer.status) ||
    !Number.isFinite(scenario?.plannedTons) ||
    !Array.isArray(deliveryAddresses)
  )
    return null;

  if (
    contract !== null &&
    (!hasText(contract?.id) ||
      !hasText(contract.status) ||
      (contract.status !== 'INVALID' && !hasText(contract.expiresAt)) ||
      (contract.buyerId !== undefined && contract.buyerId !== buyer.id))
  )
    return null;
  if (account !== null && (!account || !validAccount(account, buyer.id))) return null;
  if (
    !deliveryAddresses.every(
      (place) =>
        hasText(place?.id) &&
        hasText(place.name) &&
        hasText(place.address) &&
        hasText(place.status),
    )
  )
    return null;

  return {
    catalogWritable: payload.catalogWritable === true,
    displayName: identity.displayName,
    buyerName: buyer.name,
    buyerStatus: statusLabel(buyer.status),
    buyerApproved: buyer.status === 'APPROVED',
    plannedTons: scenario.plannedTons,
    contract: contract && {
      id: contract.id,
      status: contractLabel(contract.status),
      active: contract.status === 'ACTIVE',
      settlementBasis: settlementBasisLabel(contract.settlementBasis),
      expiresOn: contract.status === 'INVALID' ? '待核对' : contract.expiresAt.slice(0, 10),
    },
    account: account && {
      active: account.status === 'ACTIVE',
      status: account.status === 'ACTIVE' ? '正常' : statusLabel(account.status),
      total: formatYuan(account.totalFen),
      reserved: formatYuan(account.reservedFen),
      available: formatYuan(account.availableFen),
    },
    accountFen: account && {
      totalFen: account.totalFen,
      reservedFen: account.reservedFen,
      availableFen: account.availableFen,
    },
    truckCapacityKg: Number.isSafeInteger(scenario.truckCapacityKg)
      ? scenario.truckCapacityKg
      : null,
    frozenOrders: (Array.isArray(payload.frozenOrders) ? payload.frozenOrders : [])
      .filter(
        (row) =>
          row &&
          hasText(row.id) &&
          hasText(row.orderNo) &&
          hasText(row.status) &&
          Number.isSafeInteger(row.frozenFen) &&
          row.frozenFen >= 0,
      )
      .map(({ id, orderNo, status, frozenFen }) => ({ id, orderNo, status, frozenFen })),
    deliveryAddresses: deliveryAddresses
      .filter(
        (place) =>
          place.status === 'APPROVED' &&
          (place.buyerId === undefined || place.buyerId === buyer.id),
      )
      .map(addressView),
  };
}

export function findAddress(view, id) {
  if (!hasText(id) || !Array.isArray(view?.deliveryAddresses)) return null;
  return (
    view.deliveryAddresses.find((place) => place?.approved === true && place.id === id) ?? null
  );
}

const invalidData = '返回的买家资料不完整，请核对课堂服务后重试。';

export async function readBuyerProfile({ signal } = {}) {
  const request = new AbortController();
  const cancel = () => request.abort(signal.reason);
  signal?.throwIfAborted();
  signal?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(() => request.abort(), 8000);
  let response;
  let payload;
  try {
    response = await fetch('/api/bootstrap', {
      method: 'GET',
      mode: 'same-origin',
      redirect: 'error',
      headers: { Authorization: 'Bearer classroom-buyer' },
      signal: request.signal,
    });
    payload = await response.json();
    request.signal.throwIfAborted();
  } catch (error) {
    signal?.throwIfAborted();
    if (request.signal.aborted) throw new Error('读取买家资料超时，请重试。');
    if (error instanceof SyntaxError) throw new Error(invalidData);
    throw new Error('无法连接课堂服务，请确认服务已启动后重试。');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }

  if (!response.ok) {
    const message = payload?.error?.message;
    throw new Error(hasText(message) ? message : '课堂服务暂时无法提供买家资料，请重试。');
  }
  if (payload?.identity?.role && payload.identity.role !== 'buyer') {
    throw new Error('课堂服务返回的身份与当前买家不一致。');
  }
  const view = toBuyerView(payload);
  if (!view) throw new Error(invalidData);
  return view;
}
