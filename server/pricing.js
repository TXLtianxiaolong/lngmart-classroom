import { delivered } from './quotes.js';
import { CatalogError, fields } from './catalog.js';
import { required } from './funds.js';

export function amount(price, kg) {
  if (!Number.isSafeInteger(price) || price <= 0 || !Number.isSafeInteger(kg) || kg <= 0)
    throw new CatalogError(400, 'INVALID_INPUT', '请填写正整数千克及有效单价。');
  const fen = Number((BigInt(price) * BigInt(kg) + 500n) / 1000n);
  if (!Number.isSafeInteger(fen) || fen <= 0)
    throw new CatalogError(400, 'INVALID_INPUT', '整单金额须至少一分且不超过有效范围。');
  return fen;
}
const prices = ['factoryFenPerTon', 'freightFenPerTon', 'deliveredFenPerTon'];
export const purchaseKeys = [
  'requestId',
  'quoteId',
  'deliveryAddressId',
  'quantityKg',
  'arrivalAt',
  ...prices,
];
export function purchase(data) {
  fields(data, purchaseKeys);
  return {
    ...data,
    requestId: required(data.requestId, '采购请求编号'),
    quoteId: required(data.quoteId, '报价'),
    deliveryAddressId: required(data.deliveryAddressId, '收货地'),
  };
}
export function reprice(db, buyerId, data) {
  if (
    !Number.isSafeInteger(data.arrivalAt) ||
    data.arrivalAt <= Date.now() ||
    data.arrivalAt > 8640000000000000
  )
    throw new CatalogError(400, 'INVALID_INPUT', '要求到站时间须晚于当前时间。');
  if (
    prices.some((key) => !Number.isSafeInteger(data[key])) ||
    data.factoryFenPerTon <= 0 ||
    data.freightFenPerTon < 0 ||
    data.deliveredFenPerTon !== data.factoryFenPerTon + data.freightFenPerTon
  )
    throw new CatalogError(400, 'INVALID_INPUT', '请确认完整报价。');
  const quote = delivered(db, buyerId, data.deliveryAddressId).find((q) => q.id === data.quoteId);
  if (!quote)
    throw new CatalogError(409, 'QUOTE_UNAVAILABLE', '所选报价或配送线路已失效，请重新查价。');
  const estimatedFen = amount(quote.deliveredFenPerTon, data.quantityKg);
  if (prices.some((key) => quote[key] !== data[key])) {
    const error = new CatalogError(409, 'PRICE_CHANGED', '价格已变化，请重新核对。');
    error.details = {
      latest: { ...Object.fromEntries(prices.map((key) => [key, quote[key]])), estimatedFen },
    };
    throw error;
  }
  return { ...quote, estimatedFen };
}
