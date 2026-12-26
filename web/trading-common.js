// Shared helpers for the seller / ops console and the buyer H5 trading pages.
// Pure formatting and request helpers; no DOM assumptions.

export const ROLE_TOKENS = {
  buyer: 'classroom-buyer',
  seller: 'classroom-seller',
  ops: 'classroom-ops',
};

export function formatYuan(fen) {
  if (!Number.isSafeInteger(fen)) return '—';
  const cents = BigInt(fen);
  const absolute = cents < 0n ? -cents : cents;
  const whole = new Intl.NumberFormat('zh-CN').format(absolute / 100n);
  const fraction = String(absolute % 100n).padStart(2, '0');
  return (cents < 0n ? '−' : '') + whole + '.' + fraction;
}

export function formatSignedYuan(fen) {
  if (!Number.isSafeInteger(fen)) return '—';
  return (fen > 0 ? '+' : '') + formatYuan(fen);
}

export function formatTons(kg) {
  if (!Number.isSafeInteger(kg)) return '—';
  const negative = kg < 0;
  const absolute = Math.abs(kg);
  const whole = Math.floor(absolute / 1000);
  const fraction = String(absolute % 1000).padStart(3, '0');
  return (negative ? '−' : '') + whole + '.' + fraction;
}

export function formatRateInline(fenPerTon) {
  return formatYuan(fenPerTon) + ' 元/吨';
}

export function fenToYuanInput(fen) {
  if (!Number.isSafeInteger(fen)) return '';
  const negative = fen < 0;
  const absolute = Math.abs(fen);
  const fraction = String(absolute % 100).padStart(2, '0');
  return (negative ? '-' : '') + Math.floor(absolute / 100) + '.' + fraction;
}

export function kgToTonsInput(kg) {
  if (!Number.isSafeInteger(kg)) return '';
  const whole = Math.floor(kg / 1000);
  const fraction = String(kg % 1000)
    .padStart(3, '0')
    .replace(/0+$/, '');
  return fraction ? whole + '.' + fraction : String(whole);
}

function beijingParts(iso) {
  const date = iso instanceof Date ? iso : new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const formatter = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const parts = {};
  for (const part of formatter.formatToParts(date)) {
    if (part.type !== 'literal') parts[part.type] = part.value;
  }
  return parts;
}

export function formatDateTime(iso) {
  const parts = beijingParts(iso);
  if (!parts) return '—';
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
}

export function formatDate(iso) {
  const parts = beijingParts(iso);
  if (!parts) return '—';
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function toBeijingDateTimeInput(iso) {
  const parts = beijingParts(iso);
  if (!parts) return '';
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

// Accepts ISO with an explicit offset, or a datetime-local value interpreted as Beijing time.
export function toIsoFromInput(value) {
  if (typeof value !== 'string') throw new Error('请填写有效的时间。');
  const text = value.trim();
  if (!text) throw new Error('请填写有效的时间。');
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(text)) {
    const normalized = text.length === 16 ? `${text}:00` : text;
    const date = new Date(`${normalized}+08:00`);
    if (Number.isNaN(date.getTime())) throw new Error('请填写有效的时间。');
    return date.toISOString();
  }
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) throw new Error('请填写有效的时间。');
  return date.toISOString();
}

function parseDecimal(value, maxDecimals, label) {
  const text = String(value ?? '').trim();
  if (!/^\d+(?:\.\d+)?$/.test(text)) throw new Error(`${label}应为大于等于 0 的数字。`);
  const [whole, fraction = ''] = text.split('.');
  if (fraction.length > maxDecimals) throw new Error(`${label}最多保留 ${maxDecimals} 位小数。`);
  const scale = 10n ** BigInt(maxDecimals);
  const scaled = BigInt(whole) * scale + BigInt(fraction.padEnd(maxDecimals, '0') || '0');
  const integer = Number(scaled);
  if (!Number.isSafeInteger(integer)) throw new Error(`${label}超出可处理范围。`);
  return integer;
}

export function parseMoneyInput(value, label = '金额') {
  return parseDecimal(value, 2, label);
}

export function parseSignedMoneyInput(value, label = '金额') {
  const text = String(value ?? '').trim();
  if (!text.startsWith('-')) return parseDecimal(text, 2, label);
  return -parseDecimal(text.slice(1), 2, label);
}

export function parseTonsInput(value, label = '吨数') {
  return parseDecimal(value, 3, label);
}

export function parsePositiveInteger(value, label = '数值') {
  const text = String(value ?? '').trim();
  if (!/^[1-9]\d*$/.test(text)) throw new Error(`${label}应为正整数。`);
  const number = Number(text);
  if (!Number.isSafeInteger(number)) throw new Error(`${label}超出可处理范围。`);
  return number;
}

export const PICKUP_LABELS = {
  DELIVERY: '配送',
  SELF_PICKUP: '自提',
};

export const ORDER_STATUS_META = {
  PENDING_ACCEPT: { label: '待接单', tone: 'waiting' },
  ACCEPTED: { label: '已接单', tone: 'info' },
  IN_DELIVERY: { label: '履约中', tone: 'info' },
  PENDING_BUYER_CONFIRM: { label: '待买家确认', tone: 'waiting' },
  PENDING_SELLER_CONFIRM: { label: '待卖家确认', tone: 'waiting' },
  COMPLETED: { label: '已完成', tone: 'success' },
  CLOSED: { label: '已关闭', tone: 'muted' },
};

export function orderStatusLabel(status, closeReason) {
  if (status === 'CLOSED') {
    if (closeReason === 'ACCEPT_TIMEOUT') return '已关闭（接单超时）';
    if (closeReason === 'OPS_CLOSE') return '已关闭（运营关闭）';
    return '已关闭';
  }
  return ORDER_STATUS_META[status]?.label ?? '状态待核对';
}

export function orderStatusTone(status) {
  if (status === 'CLOSED') return 'muted';
  return ORDER_STATUS_META[status]?.tone ?? 'muted';
}

export const CLOSE_REASON_LABELS = {
  ACCEPT_TIMEOUT: '接单超时',
  OPS_CLOSE: '运营关闭',
};

export const QUOTE_STATUS_META = {
  ACTIVE: { label: '有效', tone: 'success' },
  EXPIRED: { label: '已过期', tone: 'muted' },
  SUPERSEDED: { label: '已失效（被覆盖）', tone: 'muted' },
};

export const REPORT_STATUS_META = {
  PENDING_VERIFY: { label: '待核验', tone: 'waiting' },
  VERIFIED: { label: '已报备', tone: 'success' },
  REJECTED: { label: '已驳回', tone: 'danger' },
};

export const TICKET_TYPE_LABELS = {
  LOAD: '装货凭证',
  UNLOAD: '卸货凭证',
};

export const TRANSIT_TYPE_LABELS = {
  DEPART: '发车',
  TRANSIT: '在途',
  ARRIVE: '到达',
};

export const LEDGER_TYPE_META = {
  DEPOSIT: { label: '到账', tone: 'success' },
  REVERSAL: { label: '冲正', tone: 'danger' },
  FREEZE: { label: '冻结', tone: 'info' },
  CHARGE: { label: '扣款', tone: 'info' },
  UNFREEZE: { label: '解冻', tone: 'muted' },
};

export const DEPOSIT_STATUS_META = {
  VALID: { label: '有效', tone: 'success' },
  REVERSED: { label: '已冲正', tone: 'muted' },
};

export const SETTLEMENT_BASIS_LABELS = {
  LOADED_WEIGHT: '按装结算',
  UNLOADED_WEIGHT: '按卸结算',
};

export function settlementBasisLabel(basis) {
  return SETTLEMENT_BASIS_LABELS[basis] ?? (basis == null || basis === '' ? '未约定' : '待核对');
}

// ratio 0.005 -> "0.50%". Tolerates providers that already return a percent number.
export function formatDiffRate(rate) {
  if (rate == null || Number.isNaN(Number(rate))) return '—';
  const value = Number(rate);
  const percent = value > 1 ? value : value * 100;
  return percent.toFixed(2) + '%';
}

export function newRequestKey() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return 'REQ-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

export class TradeApiError extends Error {
  constructor(message, { status = 0, code = 'REQUEST_FAILED', details = undefined } = {}) {
    super(message);
    this.name = 'TradeApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export async function tradeApi(role, path, options = {}) {
  const { method = 'GET', body, headers = {}, signal, raw = false } = options;
  const token = ROLE_TOKENS[role];
  if (!token) throw new TradeApiError('未知的课堂角色。');
  const requestHeaders = { Authorization: 'Bearer ' + token, ...headers };
  let payload;
  if (body !== undefined) {
    if (raw) {
      payload = body;
    } else {
      requestHeaders['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
  }
  let response;
  try {
    response = await fetch(path, {
      method,
      mode: 'same-origin',
      redirect: 'error',
      headers: requestHeaders,
      body: payload,
      signal,
    });
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    throw new TradeApiError('无法连接课堂服务，请确认服务已启动后重试。');
  }
  const contentType = response.headers.get('content-type') || '';
  let data = null;
  if (contentType.includes('application/json')) {
    data = await response.json().catch(() => null);
  }
  if (!response.ok) {
    const message = data?.error?.message || '课堂服务暂时无法完成操作，请重试。';
    throw new TradeApiError(message, {
      status: response.status,
      code: data?.error?.code || 'REQUEST_FAILED',
      details: data?.error?.details,
    });
  }
  return data;
}

export async function tradeBlob(role, path, signal) {
  const token = ROLE_TOKENS[role];
  let response;
  try {
    response = await fetch(path, {
      method: 'GET',
      mode: 'same-origin',
      redirect: 'error',
      headers: { Authorization: 'Bearer ' + token },
      signal,
    });
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    throw new TradeApiError('无法读取图片，请检查网络后重试。');
  }
  if (!response.ok) {
    throw new TradeApiError('图片暂时无法读取。', {
      status: response.status,
      code: 'IMAGE_FAILED',
    });
  }
  return response.blob();
}

export function errorMessage(error) {
  if (error instanceof TradeApiError) return error.message;
  if (error instanceof Error && error.message) return error.message;
  return '操作失败，请重试。';
}

export function describeBalanceShortfall(details) {
  if (!details) return '';
  const parts = [];
  if (Number.isSafeInteger(details.requiredFen))
    parts.push('应付 ' + formatYuan(details.requiredFen) + ' 元');
  if (Number.isSafeInteger(details.availableFen))
    parts.push('可用 ' + formatYuan(details.availableFen) + ' 元');
  if (Number.isSafeInteger(details.shortfallFen))
    parts.push('差额 ' + formatYuan(details.shortfallFen) + ' 元');
  return parts.join('，');
}

export function describeSupplyShortfall(details) {
  if (!details) return '';
  const parts = [];
  if (Number.isSafeInteger(details.remainingKg))
    parts.push('剩余可供 ' + formatTons(details.remainingKg) + ' 吨');
  if (Number.isSafeInteger(details.requestedKg))
    parts.push('本次采购 ' + formatTons(details.requestedKg) + ' 吨');
  return parts.join('，');
}

export function describePriceChange(details) {
  if (!details || !Number.isSafeInteger(details.estimatedFen)) return '';
  const parts = ['最新订单单价 ' + formatRateInline(details.unitPriceFenPerTon)];
  parts.push('预计货款 ' + formatYuan(details.estimatedFen) + ' 元');
  return parts.join('，');
}
