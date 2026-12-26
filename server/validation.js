import { invalid } from './errors.js';

export function hasControlChars(value) {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

const DECIMAL = /^(\d+)(?:\.(\d+))?$/;
const LOCAL_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/;
const ZONED_TIME =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2})$/;

export function requireObject(value, allowedKeys, label = '提交的数据') {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw invalid(label + '格式不正确。');
  }
  for (const key of Object.keys(value)) {
    if (!allowedKeys.includes(key)) throw invalid('不支持的字段：' + key + '。');
  }
  return value;
}

// 金额（元，最多 2 位小数）与吨位（最多 3 位小数）都以十进制字符串提交，按整数缩放避免浮点误差。
function parseDecimal(value, { scale, label, positive = true }) {
  if (typeof value !== 'string') throw invalid(label + '必须以十进制字符串填写。');
  const text = value.trim();
  const match = DECIMAL.exec(text);
  if (!match) throw invalid(label + '格式不正确。');
  const [, whole, fraction = ''] = match;
  if (fraction.length > scale) throw invalid(label + '最多保留 ' + scale + ' 位小数。');
  if (whole.length > 15) throw invalid(label + '超出可填写范围。');
  const digits = whole + fraction.padEnd(scale, '0');
  const significant = digits.replace(/^0+(?=\d)/, '');
  if (significant.length > 15) throw invalid(label + '超出可填写范围。');
  const amount = Number(digits);
  if (!Number.isSafeInteger(amount)) throw invalid(label + '超出可填写范围。');
  if (positive && amount <= 0) throw invalid(label + '必须大于 0。');
  return amount;
}

export function parseYuanToFen(value, label, { positive = true } = {}) {
  return parseDecimal(value, { scale: 2, label, positive });
}

export function parseTonsToKg(value, label) {
  return parseDecimal(value, { scale: 3, label, positive: true });
}

export function parseId(value, label = '编号') {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return value;
  if (typeof value === 'string') {
    const text = value.trim();
    if (/^[1-9]\d{0,14}$/.test(text)) {
      const result = Number(text);
      if (Number.isSafeInteger(result)) return result;
    }
  }
  throw invalid(label + '不正确。');
}

export function parsePositiveInteger(value, label) {
  return parseId(value, label);
}

export function requireText(value, label, { min = 1, max = 64 } = {}) {
  if (typeof value !== 'string') {
    throw invalid(label + '必须填写 ' + min + ' 至 ' + max + ' 个字符。');
  }
  const text = value.trim();
  if (text.length < min || text.length > max || hasControlChars(text)) {
    throw invalid(label + '必须填写 ' + min + ' 至 ' + max + ' 个字符。');
  }
  return text;
}

export function optionalText(value, label, { max = 200 } = {}) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw invalid(label + '不能超过 ' + max + ' 个字符。');
  const text = value.trim();
  if (!text) return null;
  if (text.length > max || hasControlChars(text)) {
    throw invalid(label + '不能超过 ' + max + ' 个字符。');
  }
  return text;
}

export function requirePhone(value, label = '司机手机号') {
  if (typeof value !== 'string' || !/^1\d{10}$/.test(value.trim())) {
    throw invalid(label + '请填写以 1 开头的 11 位数字。');
  }
  return value.trim();
}

export function requireChoice(value, choices, label, message) {
  if (!choices.includes(value)) throw invalid(message ?? label + '不正确。');
  return value;
}

export function requireBoolean(value, label) {
  if (typeof value !== 'boolean') throw invalid(label + '必须为是或否。');
  return value;
}

export function requireRequestKey(value) {
  if (typeof value !== 'string') throw invalid('请求号必须为 1 至 64 个字符。');
  const text = value.trim();
  if (!text || value.length > 64 || text.length > 64 || hasControlChars(value)) {
    throw invalid('请求号必须为 1 至 64 个字符且不含控制字符。');
  }
  return text;
}

export function safeAdd(left, right, label) {
  if (!Number.isSafeInteger(left) || !Number.isSafeInteger(right)) {
    throw invalid(label + '超出可计算范围。');
  }
  const result = left + right;
  if (!Number.isSafeInteger(result)) throw invalid(label + '超出可计算范围，请降低金额或数量。');
  return result;
}

// 金额（分） = 重量（kg） × 单价（分/吨） ÷ 1000，四舍五入到分；全程整数运算并校验安全整数。
export function amountFenFor(kg, fenPerTon, label = '金额') {
  if (!Number.isSafeInteger(kg) || !Number.isSafeInteger(fenPerTon) || kg < 0 || fenPerTon < 0) {
    throw invalid(label + '超出可计算范围。');
  }
  if (kg !== 0 && fenPerTon > Math.floor(Number.MAX_SAFE_INTEGER / kg)) {
    throw invalid(label + '超出可计算范围，请降低数量或单价。');
  }
  const product = kg * fenPerTon;
  if (!Number.isSafeInteger(product)) throw invalid(label + '超出可计算范围，请降低数量或单价。');
  const base = Math.floor(product / 1000);
  const remainder = product - base * 1000;
  const rounded = remainder * 2 >= 1000 ? base + 1 : base;
  if (!Number.isSafeInteger(rounded)) throw invalid(label + '超出可计算范围。');
  return rounded;
}

export function formatYuan(fen) {
  const sign = fen < 0 ? '-' : '';
  const absolute = Math.abs(fen);
  const cents = String(absolute % 100).padStart(2, '0');
  const whole = String(Math.floor(absolute / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return sign + whole + '.' + cents;
}

export function formatTons(kg) {
  const sign = kg < 0 ? '-' : '';
  const absolute = Math.abs(kg);
  const fraction = String(absolute % 1000).padStart(3, '0');
  return sign + Math.floor(absolute / 1000) + '.' + fraction;
}

function buildDate(match, offsetMinutes, label) {
  const [, year, month, day, hour, minute, second = '0', millisecond = '0'] = match;
  const values = [year, month, day, hour, minute, second].map(Number);
  const [y, mo, d, h, mi, s] = values;
  const ms = Number(millisecond.padEnd(3, '0'));
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) {
    throw invalid(label + '格式不正确。');
  }
  const utcMs = Date.UTC(y, mo - 1, d, h, mi, s, ms) - offsetMinutes * 60_000;
  const date = new Date(utcMs);
  const local = new Date(utcMs + offsetMinutes * 60_000);
  if (
    !Number.isFinite(utcMs) ||
    local.getUTCFullYear() !== y ||
    local.getUTCMonth() !== mo - 1 ||
    local.getUTCDate() !== d ||
    local.getUTCHours() !== h ||
    local.getUTCMinutes() !== mi ||
    local.getUTCSeconds() !== s
  ) {
    throw invalid(label + '不是有效的日期时间。');
  }
  return date;
}

// 接受带时区的 ISO 时间（Z 或 ±HH:MM），或无时区的 YYYY-MM-DDTHH:mm（按北京时间 +08:00 解析）。
export function parseTime(value, label) {
  if (typeof value !== 'string') throw invalid(label + '格式不正确。');
  const text = value.trim();
  const zoned = ZONED_TIME.exec(text);
  if (zoned) {
    const zone = zoned[8];
    let offset = 0;
    if (zone !== 'Z') {
      const hours = Number(zone.slice(1, 3));
      const minutes = Number(zone.slice(4, 6));
      if (hours > 23 || minutes > 59) throw invalid(label + '格式不正确。');
      offset = (zone[0] === '+' ? 1 : -1) * (hours * 60 + minutes);
    }
    return buildDate(zoned, offset, label);
  }
  const local = LOCAL_TIME.exec(text);
  if (local) return buildDate(local, 8 * 60, label);
  throw invalid(label + '格式不正确，请使用带时区的 ISO 时间或 YYYY-MM-DDTHH:mm。');
}

export function beijingDate(nowMs) {
  return new Date(nowMs + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export function normalizeTicketNo(ticketNo) {
  return ticketNo.trim().toLowerCase();
}

export function roundPercent(rate) {
  return Math.round(rate * 100 * 10_000) / 10_000;
}
