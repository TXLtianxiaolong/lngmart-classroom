import { element } from '../ui.js';

export const ORDER_STATUS_LABELS = {
  PENDING_ACCEPTANCE: '待接单',
  ACCEPTED: '已接单',
  IN_FULFILLMENT: '履约中',
  PENDING_BUYER_CONFIRM: '待买家确认',
  PENDING_SELLER_CONFIRM: '待卖家确认',
  COMPLETED: '已完成',
  CANCELLED: '已取消',
};

const ORDER_STATUS_BADGE_CLASSES = {
  COMPLETED: 'badge positive',
  IN_FULFILLMENT: 'badge order-status-fulfillment',
  PENDING_ACCEPTANCE: 'badge order-status-pending',
  ACCEPTED: 'badge order-status-accepted',
  PENDING_BUYER_CONFIRM: 'badge order-status-confirm',
  PENDING_SELLER_CONFIRM: 'badge order-status-confirm',
  CANCELLED: 'badge order-status-cancelled',
};

export function orderStatusBadge(status) {
  const label = Object.hasOwn(ORDER_STATUS_LABELS, status) ? ORDER_STATUS_LABELS[status] : '待核对';
  return element('span', label, ORDER_STATUS_BADGE_CLASSES[status] ?? 'badge');
}

const DECIMAL_TONS = /^(\d+)(?:\.(\d{1,2}))?$/;

export function parseTonsToHundredths(raw) {
  let text;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0 || raw > 500) return null;
    text = String(raw);
  } else if (typeof raw === 'string') {
    text = raw.trim();
  } else {
    return null;
  }

  const match = DECIMAL_TONS.exec(text);
  if (!match) return null;

  const whole = Number(match[1]);
  const fraction = Number((match[2] ?? '').padEnd(2, '0'));
  if (!Number.isSafeInteger(whole) || whole > 500) return null;

  const hundredths = whole * 100 + fraction;
  if (!Number.isSafeInteger(hundredths) || hundredths < 10 || hundredths > 50000) return null;
  return hundredths;
}

export function formatTonsHundredths(hundredths) {
  if (!Number.isSafeInteger(hundredths)) return '—';
  const sign = hundredths < 0 ? '−' : '';
  const abs = Math.abs(hundredths);
  const whole = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, '0');
  return `${sign}${whole}.${frac} 吨`;
}

export function formatTonsDiff(loadedHundredths, unloadedHundredths) {
  if (!Number.isSafeInteger(loadedHundredths) || !Number.isSafeInteger(unloadedHundredths)) {
    return '—';
  }
  const diff = unloadedHundredths - loadedHundredths;
  const sign = diff > 0 ? '+' : diff < 0 ? '−' : '';
  const abs = Math.abs(diff);
  const whole = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, '0');
  return `${sign}${whole}.${frac} 吨`;
}

export function formatTons(tons, tonsHundredths) {
  if (Number.isFinite(tons)) return String(tons) + ' 吨';
  if (Number.isSafeInteger(tonsHundredths)) return String(tonsHundredths / 100) + ' 吨';
  return '—';
}
