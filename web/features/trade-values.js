export const orderStates = {
  PENDING_ACCEPTANCE: '待接单',
  ACCEPTED: '已接单',
  FULFILLING: '履约中',
  AWAITING_BUYER_CONFIRMATION: '待买家确认',
  AWAITING_SELLER_CONFIRMATION: '待卖家确认',
  COMPLETED: '已完成',
};

export function decimalUnits(value, precision, { positive = false } = {}) {
  if (typeof value !== 'string' || !new RegExp(`^[0-9]+(?:[.][0-9]{1,${precision}})?$`).test(value))
    throw new Error(`请填写最多 ${precision} 位小数的${positive ? '正数' : '非负数'}。`);
  const [whole, fraction = ''] = value.split('.');
  const result = BigInt(whole) * 10n ** BigInt(precision) + BigInt(fraction.padEnd(precision, '0'));
  if (result > BigInt(Number.MAX_SAFE_INTEGER) || (positive && result === 0n))
    throw new Error('输入超出允许范围，请核对数值。');
  return Number(result);
}

export function expectedFen(deliveredFenPerTon, tons) {
  if (!Number.isSafeInteger(deliveredFenPerTon) || deliveredFenPerTon < 0)
    throw new Error('到站单价不可用，请重新查价。');
  const kg = decimalUnits(tons, 3, { positive: true });
  const fen = (BigInt(deliveredFenPerTon) * BigInt(kg) + 500n) / 1000n;
  if (fen > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('预计货款过大，请核对采购要求。');
  return Number(fen);
}

export function tonsText(kg) {
  if (!Number.isSafeInteger(kg) || kg < 0) return '未填写';
  return `${BigInt(kg) / 1000n}.${String(kg % 1000).padStart(3, '0')}`;
}

export function beijingInput(value) {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? ''
    : new Date(date.getTime() + 8 * 3600000).toISOString().slice(0, 16);
}

export function timeFromBeijing(value) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) throw new Error('请填写完整的北京时间。');
  const result = new Date(value + ':00+08:00');
  if (Number.isNaN(result.getTime()) || beijingInput(result.toISOString()) !== value)
    throw new Error('日期或时间无效，请重新填写。');
  return result.toISOString();
}

export function timeText(value) {
  const input = beijingInput(value);
  return input ? input.replace('T', ' ') + ' 北京时间' : '未填写';
}

// Whole-order rounding allows at most 499 thousandths of a fen above the balance.
export function affordableKg(availableFen, priceFenPerTon) {
  if (![availableFen, priceFenPerTon].every((v) => Number.isSafeInteger(v) && v >= 0))
    throw new Error('余额或到站价不可用。');
  if (priceFenPerTon === 0) return null;
  const max = (BigInt(availableFen) * 1000n + 499n) / BigInt(priceFenPerTon);
  return Number(max > BigInt(Number.MAX_SAFE_INTEGER) ? BigInt(Number.MAX_SAFE_INTEGER) : max);
}
