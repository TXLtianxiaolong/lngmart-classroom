// Keep a single unresolved purchase in this tab and scope it to its classroom enterprise.
const key = (buyerId) => 'lngmart:pending-order:' + buyerId;

export function savePurchase(buyerId, purchase, storage = sessionStorage) {
  if (!buyerId) throw new Error('买家身份缺失。');
  storage.setItem(key(buyerId), JSON.stringify(purchase));
}

export function readPurchase(buyerId, storage = sessionStorage) {
  const raw = storage.getItem(key(buyerId));
  if (raw === null) return null;
  const value = JSON.parse(raw);
  if (
    value?.action !== 'order' ||
    !['requestId', 'addressId', 'quoteId', 'arrivalAt'].every(
      (name) => typeof value[name] === 'string' && value[name].length > 0,
    ) ||
    !Number.isFinite(Date.parse(value.arrivalAt)) ||
    !Number.isSafeInteger(value.weightKg) ||
    value.weightKg <= 0 ||
    !Number.isSafeInteger(value.deliveredFenPerTon) ||
    !['LOADED_WEIGHT', 'UNLOADED_WEIGHT'].includes(value.settlementBasis)
  ) {
    throw new Error('无法读取上次采购记录，请先查看订单。');
  }
  // Rebuild the request from allowed fields only, even if browser storage was edited.
  const {
    action,
    requestId,
    addressId,
    quoteId,
    weightKg,
    deliveredFenPerTon,
    settlementBasis,
    arrivalAt,
  } = value;
  return {
    action,
    requestId,
    addressId,
    quoteId,
    weightKg,
    deliveredFenPerTon,
    settlementBasis,
    arrivalAt,
  };
}

export function clearPurchase(buyerId, requestId, storage = sessionStorage) {
  if (readPurchase(buyerId, storage)?.requestId === requestId) storage.removeItem(key(buyerId));
}
