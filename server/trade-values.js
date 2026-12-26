export class TradeError extends Error {
  constructor(status, code, message, details = {}) {
    super(message);
    Object.assign(this, { status, code, ...details });
  }
}

export function invalid(message) {
  throw new TradeError(400, 'INVALID_INPUT', message);
}

export function safeInteger(value, label = '金额') {
  const result = Number(value);
  if (!Number.isSafeInteger(result) || result < 0) invalid(label + '超出安全范围。');
  return result;
}

export function decimal(value, places, label, positive = false) {
  if (typeof value !== 'string' || !new RegExp(`^[0-9]+(?:[.][0-9]{1,${places}})?$`).test(value))
    invalid(label + `必须是最多 ${places} 位小数的十进制数。`);
  if (value.length > 30) invalid(label + '超出安全范围。');
  const [whole, fraction = ''] = value.split('.');
  const result = safeInteger(
    BigInt(whole) * 10n ** BigInt(places) + BigInt(fraction.padEnd(places, '0')),
    label,
  );
  if (positive && result === 0) invalid(label + '必须大于零。');
  return result;
}

export const yuanToFen = (value, positive = false) => decimal(value, 2, '金额或单价', positive);
export const tonsToKg = (value) => decimal(value, 3, '吨数', true);
export function amountFen(priceFenPerTon, quantityKg) {
  safeInteger(priceFenPerTon);
  safeInteger(quantityKg, '数量');
  return safeInteger((BigInt(priceFenPerTon) * BigInt(quantityKg) + 500n) / 1000n);
}

export function instant(value, label = '时间') {
  const match =
    typeof value === 'string' &&
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2})$/.exec(
      value,
    );
  if (!match) invalid(label + '须为含时区的标准日期时间。');
  const [, year, month, day, hour, minute, second = '0', , zone] = match;
  const date = new Date(Date.UTC(+year, +month - 1, +day));
  if (
    +year < 1000 ||
    date.getUTCFullYear() !== +year ||
    date.getUTCMonth() !== +month - 1 ||
    date.getUTCDate() !== +day ||
    +hour > 23 ||
    +minute > 59 ||
    +second > 59 ||
    (zone !== 'Z' && (+zone.slice(1, 3) > 23 || +zone.slice(4) > 59))
  )
    invalid(label + '无效。');
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime())) invalid(label + '无效。');
  return parsed.toISOString();
}

export function text(value, label, max = 100) {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.trim().length > max ||
    [...value].some((character) => character.charCodeAt(0) < 32)
  )
    invalid(label + '不正确。');
  return value.trim();
}
