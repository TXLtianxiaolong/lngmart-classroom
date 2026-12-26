import { formatYuan } from '../ui.js';

export function yuan(fen) {
  return Number.isSafeInteger(fen) ? formatYuan(fen) + ' 元' : '—';
}
export function tons(kg) {
  if (!Number.isSafeInteger(kg)) return '—';
  const n = BigInt(kg);
  return (
    String(n / 1000n) +
    (n % 1000n
      ? '.' +
        String(n % 1000n)
          .padStart(3, '0')
          .replace(/0+$/, '')
      : '') +
    ' 吨'
  );
}
export function dateTime(iso) {
  if (!iso || !Number.isFinite(Date.parse(iso))) return '—';
  const value = new Date(iso);
  return new Intl.DateTimeFormat('zh-CN', {
    year: value.getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(value);
}
function decimal(value, digits, label) {
  const text = String(value).trim();
  const [whole, fraction = ''] = text.split('.');
  if (text.length > 22 || !/^\d+(\.\d+)?$/.test(text) || fraction.length > digits)
    throw new Error(label + '应为非负数，最多 ' + digits + ' 位小数。');
  const n = Number(whole + fraction.padEnd(digits, '0'));
  if (!Number.isSafeInteger(n)) throw new Error(label + '超出范围。');
  return n;
}
export const parseYuan = (value) => decimal(value, 2, '金额（元）');
export const parseTons = (value) => decimal(value, 3, '重量（吨）');
export function amount(priceFenPerTon, kg) {
  if (![priceFenPerTon, kg].every((n) => Number.isSafeInteger(n) && n >= 0))
    throw new Error('请检查单价和重量。');
  const value = Number((BigInt(priceFenPerTon) * BigInt(kg) + 500n) / 1000n);
  if (!Number.isSafeInteger(value)) throw new Error('金额超出范围。');
  return value;
}
export async function api(options, path, body, method = body ? 'POST' : 'GET') {
  const timeout = AbortSignal.timeout(15000);
  const signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout;
  const headers = new Headers(options.headers);
  if (body) headers.set('Content-Type', 'application/json');
  let response, data;
  try {
    signal.throwIfAborted();
    response = await fetch('/api' + path, {
      headers,
      signal,
      method,
      mode: 'same-origin',
      redirect: 'error',
      body: body ? JSON.stringify({ requestId: crypto.randomUUID(), ...body }) : undefined,
    });
    data = await response.json();
    signal.throwIfAborted();
  } catch {
    options.signal?.throwIfAborted();
    if (body)
      throw Object.assign(new Error('未收到提交结果，请先刷新核对原记录，避免重复提交。'), {
        code: 'UNKNOWN_RESULT',
      });
    throw new Error('连接失败，请检查网络后重试。');
  }
  if (!response.ok)
    throw Object.assign(new Error(data?.error?.message || '请求失败，请重试。'), {
      code: data?.error?.code,
      status: response.status,
    });
  return data;
}
