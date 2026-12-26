import { randomUUID } from 'node:crypto';

export class TradeError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
export function fail(status, code, message) {
  throw new TradeError(status, code, message);
}
export function ensure(condition, status, code, message) {
  if (!condition) fail(status, code, message);
}
export function requiredText(value, label, max = 200) {
  ensure(
    typeof value === 'string' && value.trim() && value.trim().length <= max,
    400,
    'INVALID_INPUT',
    '请填写' + label + '，最多 ' + max + ' 个字符。',
  );
  return value.trim();
}
export function positive(value, label) {
  ensure(
    Number.isSafeInteger(value) && value > 0,
    400,
    'INVALID_INPUT',
    label + '应为正整数，请检查单位和小数位。',
  );
  return value;
}
export function amount(priceFenPerTon, kg) {
  positive(priceFenPerTon, '单价（分/吨）');
  ensure(Number.isSafeInteger(kg) && kg >= 0, 400, 'INVALID_INPUT', '重量应为非负整数千克。');
  const value = Number((BigInt(priceFenPerTon) * BigInt(kg) + 500n) / 1000n);
  ensure(
    Number.isSafeInteger(value),
    400,
    'OUT_OF_RANGE',
    '金额超过可处理范围，请检查单价和重量。',
  );
  return value;
}
export function newId(prefix) {
  return prefix + '-' + randomUUID().replaceAll('-', '').slice(0, 14).toUpperCase();
}
export function future(value, now, label) {
  const iso =
    typeof value === 'string' &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d{1,3})?)?(Z|[+-]\d\d:\d\d)$/.test(value);
  ensure(
    iso &&
      Date.parse(value) > Date.parse(now) &&
      new Date(value.slice(0, 10)).toISOString().slice(0, 10) === value.slice(0, 10),
    400,
    'INVALID_INPUT',
    label + '必须是有效的未来时间。',
  );
  return new Date(value).toISOString();
}
export function notFound() {
  fail(404, 'NOT_FOUND', '记录不存在或当前身份不可查看。');
}
