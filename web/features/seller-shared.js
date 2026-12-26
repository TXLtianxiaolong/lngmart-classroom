// 卖家交易页共享组件（add-seller-console-trading）：
// 单位换算（元/分、吨/千克）、状态与标记徽标、请求封装、防重复提交与二次确认弹窗。
// 金额元展示/分传输，重量吨展示（≤3 位小数）/kg 传输；派生值一律只读展示服务端结果。
import { button, element, formatYuan } from '../ui.js';
import { icon } from '../icons.js';
import { dateLabel } from './location-display.js';

// 卖家页专用补充样式：复用 tokens.css 设计变量，经静态白名单放行的 JS 注入，
// 不改动共享 CSS 文件。标记同时提供文字与颜色（开发标准「文字与颜色」检查项）。
const sellerStyleText = `
.badge.info { color: var(--color-accent); }
.badge.info::before { background: var(--color-accent); }
.badge.warning { color: #8a5800; }
.badge.warning::before { background: #d99a06; }
.badge.danger { color: var(--color-danger); }
.badge.danger::before { background: var(--color-danger); }
.badge.muted { color: var(--color-muted); }
.button.danger { color: #fff; background: var(--color-danger); border-color: var(--color-danger); }
.button.danger:hover:not(:disabled) { color: #fff; background: #96222c; border-color: #96222c; }
.seller-stack { display: grid; gap: var(--space-4); min-width: 0; }
.seller-notice { padding: 12px 14px; border: 1px solid var(--color-border); border-radius: var(--radius-control); background: var(--color-canvas); font-size: 14px; overflow-wrap: anywhere; }
.seller-notice.info { border-color: #c9d9fb; background: var(--color-accent-soft); }
.seller-notice.warning { border-color: #ecd9a8; background: #fff7e4; color: #6d4a00; }
.seller-notice.error { border-color: #f0c4c8; background: var(--color-danger-surface); color: var(--color-danger); }
.seller-notice.success { border-color: #bfe6d4; background: var(--color-success-surface); color: var(--color-success); }
.seller-actions { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; }
.seller-detail-meta { display: flex; flex-wrap: wrap; gap: 10px 14px; align-items: center; }
.seller-detail-meta code { background: #edf0f6; border-radius: 6px; padding: 3px 9px; }
.seller-flags { display: inline-flex; flex-wrap: wrap; gap: 8px; }
.stall-label { color: var(--color-muted); font-size: 13px; white-space: nowrap; }
.readonly-value { display: block; min-height: 44px; padding: 10px 12px; border: 1px dashed var(--color-border); border-radius: var(--radius-control); background: var(--color-canvas); font-weight: 550; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.readonly-hint { color: var(--color-muted); font-size: 12px; }
.seller-form .form-grid { padding: 0; }
.seller-confirm .confirm-body { display: grid; gap: 12px; padding: var(--space-5) var(--space-5) 0; overflow-y: auto; }
.seller-confirm .form-result { margin-top: var(--space-4); }
.seller-evidence { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--space-4); }
.evidence-column { min-width: 0; }
.evidence-column h3 { font-size: 15px; margin-bottom: 6px; }
.evidence-item { border-top: 1px solid var(--color-border); padding: 10px 0; display: grid; gap: 4px; font-size: 13px; overflow-wrap: anywhere; }
.evidence-item .meta { color: var(--color-muted); }
.evidence-empty { color: var(--color-muted); font-size: 13px; padding: 10px 0; border-top: 1px solid var(--color-border); }
.seller-timeline { list-style: none; padding: 0; display: grid; }
.seller-timeline li { display: grid; grid-template-columns: minmax(128px, auto) minmax(0, 1fr); gap: 12px; padding: 10px 0; border-top: 1px solid var(--color-border); font-size: 13px; }
.seller-timeline time { color: var(--color-muted); white-space: nowrap; }
.seller-timeline .actor { color: var(--color-muted); }
@media (max-width: 700px) {
  .seller-evidence { grid-template-columns: minmax(0, 1fr); }
  .seller-timeline li { grid-template-columns: minmax(0, 1fr); gap: 2px; }
}
`;

export function sellerStyles() {
  if (document.getElementById('seller-trading-styles')) return;
  const style = element('style');
  style.id = 'seller-trading-styles';
  style.textContent = sellerStyleText;
  document.head.append(style);
}

// ---------- 单位换算（整数运算，避免浮点误差） ----------

function invalid(field, message) {
  throw Object.assign(new Error(message), { field });
}

export function yuanLabel(fen) {
  return Number.isSafeInteger(fen) ? formatYuan(fen) : '—';
}

export function tonsLabel(kg) {
  if (!Number.isSafeInteger(kg)) return '—';
  const absolute = Math.abs(kg);
  const whole = Math.trunc(absolute / 1000);
  const rest = absolute % 1000;
  const fraction = rest ? String(rest).padStart(3, '0').replace(/0+$/, '') : '';
  return (kg < 0 ? '−' : '') + whole + (fraction ? '.' + fraction : '');
}

export function kgFromTons(value, field, label, { allowZero = false } = {}) {
  if (!/^\d+(?:\.\d{1,3})?$/.test(value)) invalid(field, label + '请填写非负吨位，最多 3 位小数。');
  const [whole, fraction = ''] = value.split('.');
  const kg = Number(BigInt(whole) * 1000n + BigInt(fraction.padEnd(3, '0')));
  if (!Number.isSafeInteger(kg) || kg < 0 || (!allowZero && kg === 0))
    invalid(field, label + (allowZero ? '超出可接受范围。' : '必须大于 0 吨。'));
  return kg;
}

export function fenFromYuan(value, field, label) {
  if (!/^\d+(?:\.\d{1,2})?$/.test(value))
    invalid(field, label + '请填写正数金额（元），最多 2 位小数。');
  const [whole, fraction = ''] = value.split('.');
  const fen = Number(BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0')));
  if (!Number.isSafeInteger(fen) || fen <= 0) invalid(field, label + '必须大于 0 元。');
  return fen;
}

export function yuanInput(fen) {
  return Number.isSafeInteger(fen)
    ? Math.trunc(fen / 100) + '.' + String(fen % 100).padStart(2, '0')
    : '';
}

export function tonsInput(kg) {
  if (!Number.isSafeInteger(kg)) return '';
  const rest = kg % 1000;
  const fraction = rest ? String(rest).padStart(3, '0').replace(/0+$/, '') : '';
  return Math.trunc(kg / 1000) + (fraction ? '.' + fraction : '');
}

export function isoFromInput(value, field, label, { required = true, future = false } = {}) {
  if (!value) {
    if (required) invalid(field, '请选择' + label + '。');
    return null;
  }
  const time = Date.parse(value);
  if (!Number.isFinite(time)) invalid(field, label + '格式不正确，请重新选择。');
  if (future && time <= Date.now()) invalid(field, label + '必须晚于当前时间。');
  return new Date(time).toISOString();
}

export function inputFromIso(iso) {
  if (!iso) return '';
  const time = new Date(Date.parse(iso));
  if (Number.isNaN(time.getTime())) return '';
  const pad = (part) => String(part).padStart(2, '0');
  return (
    time.getFullYear() +
    '-' +
    pad(time.getMonth() + 1) +
    '-' +
    pad(time.getDate()) +
    'T' +
    pad(time.getHours()) +
    ':' +
    pad(time.getMinutes())
  );
}

// ---------- 状态、标记与口径文案 ----------

export const orderStatusLabels = {
  PENDING_ACCEPT: '待接单',
  ACCEPTED: '已接单',
  FULFILLING: '履约中',
  PENDING_BUYER_CONFIRM: '待买家确认',
  PENDING_SELLER_CONFIRM: '待卖家确认',
  DISPUTED: '争议中',
  COMPLETED: '已完成',
  REJECTED: '已拒单',
  CANCELLED: '已撤单',
};

export function orderBadge(status) {
  const label = orderStatusLabels[status] ?? '待核对';
  if (status === 'COMPLETED') return element('span', label, 'badge positive');
  if (status === 'DISPUTED') return element('span', label, 'badge danger');
  if (status === 'REJECTED' || status === 'CANCELLED') return element('span', label, 'badge muted');
  return element('span', label, 'badge info');
}

export function quoteBadge(quote) {
  if (quote.status === 'VOIDED') return element('span', '已作废', 'badge muted');
  if (Date.parse(quote.expiresAt) <= Date.now()) return element('span', '已过期', 'badge warning');
  return element('span', '生效中', 'badge positive');
}

const flagKinds = {
  over_tolerance: ['超差', 'warning'],
  seal_abnormal: ['验封异常', 'danger'],
  top_up_pending: ['待补款', 'warning'],
  arrival_overdue: ['到站超时', 'info'],
};

export function flagBadges(flags) {
  return Object.entries(flagKinds)
    .filter(([key]) => flags?.[key])
    .map(([, [label, kind]]) => element('span', label, 'badge ' + kind));
}

export function flagsCell(flags) {
  const badges = flagBadges(flags);
  if (!badges.length) return '—';
  const wrap = element('span', undefined, 'seller-flags');
  wrap.append(...badges);
  return wrap;
}

export function pickupLabel(mode) {
  return mode === 'DELIVERY' ? '配送' : mode === 'SELF_PICKUP' ? '自提' : '—';
}

export function pickupModesLabel(modes) {
  return modes === 'BOTH' ? '配送 / 自提' : pickupLabel(modes);
}

export function bpLabel(bp) {
  return Number.isSafeInteger(bp) ? bp / 100 + '%' : '—';
}

export function stallLabel(order) {
  if (['COMPLETED', 'REJECTED', 'CANCELLED'].includes(order.status)) return null;
  const elapsed = Date.now() - Date.parse(order.updatedAt);
  if (!Number.isFinite(elapsed) || elapsed < 0) return null;
  const minutes = Math.floor(elapsed / 60000);
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor(minutes / 60) % 24;
  const parts = [];
  if (days) parts.push(days + ' 天');
  if (hours) parts.push(hours + ' 小时');
  parts.push((minutes % 60) + ' 分');
  return '已停留 ' + parts.join(' ');
}

export const eventLabels = {
  CREATE: '买家下单',
  ACCEPT: '卖家接单',
  REJECT: '卖家拒单',
  CANCEL: '买家撤单',
  VEHICLE_REGISTERED: '派车报备',
  VEHICLE_CHANGED: '报备修改',
  DISPATCH: '开始配送/提货',
  LOAD: '装货登记',
  UNLOAD: '卸货登记',
  FULFILLMENT_SUBMIT: '提交结算量',
  FULFILLMENT_RESUBMIT: '撤回重提',
  CONFIRM_RECEIPT: '买家确认收货',
  PROXY_CONFIRM: '运营代确认',
  DISPUTE: '买家发起异议',
  ADD_EVIDENCE: '补充证据',
  RESOLVE: '运营裁决',
  CONFIRM_SETTLEMENT: '卖家最终确认',
  FORCE_SETTLE: '运营强制结算',
};

export const ledgerTypeLabels = {
  DEPOSIT: '到账',
  FREEZE: '冻结',
  RELEASE: '释放',
  DEDUCT: '扣款',
  REVERSAL: '冲正',
};

export const disputeCategoryLabels = {
  WEIGHT: '重量计量',
  TICKET_AUTHENTICITY: '装货凭证真实性',
  SEAL_ABNORMAL: '铅封异常',
};

export const reasonCategoryLabels = {
  TICKET_ERROR: '磅单差错',
  SEAL_ABNORMAL: '封签异常',
  THEFT_EVIDENCE: '偷液证据',
};

export const roleLabels = { buyer: '买家', seller: '卖家', ops: '运营' };

// ---------- 请求与动作反馈 ----------

// 同源请求：沿用 app.js 提供的角色请求头与中止信号；错误保留 code 与附加详情。
export async function requestJson(path, options, { method = 'GET', body } = {}) {
  const headers = { ...options.headers };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let response;
  try {
    response = await fetch(path, {
      method,
      headers,
      signal: options.signal,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (problem) {
    if (problem instanceof TypeError)
      throw new Error('无法连接课堂服务，请确认服务正在运行后重试。');
    throw problem;
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = data?.error;
    const error = new Error(detail?.message || '请求失败，请稍后重试。');
    error.code = detail?.code;
    error.status = response.status;
    error.details = detail ?? null;
    throw error;
  }
  return data;
}

export function formResult() {
  const result = element('p', undefined, 'form-result');
  result.setAttribute('role', 'alert');
  return result;
}

export function showFormError(target, problem) {
  target.textContent = problem.message;
  target.dataset.kind = 'error';
}

// 防重复点击：提交中禁用按钮并给出文案，结束后恢复；错误写入指定提示位。
export async function runAction(control, busyLabel, action, errorTarget) {
  if (control.dataset.busy === '1') return;
  control.dataset.busy = '1';
  const label = control.textContent;
  control.disabled = true;
  control.textContent = busyLabel;
  try {
    await action();
  } catch (problem) {
    if (errorTarget) showFormError(errorTarget, problem);
  } finally {
    control.dataset.busy = '';
    control.disabled = false;
    control.textContent = label;
  }
}

export function bindAction(control, busyLabel, action, errorTarget) {
  control.addEventListener('click', () => runAction(control, busyLabel, action, errorTarget));
}

// 二次确认弹窗：沿用 catalog-dialog 样式；确认动作失败时留在弹窗内提示。
export function confirmAction({
  title,
  message,
  confirmLabel,
  busyLabel = '提交中…',
  danger = false,
  action,
}) {
  const modal = element('dialog', undefined, 'catalog-dialog seller-confirm');
  const heading = element('h2', title);
  heading.id = 'seller-confirm-title';
  heading.prepend(icon(danger ? 'info' : 'check', 20));
  modal.setAttribute('aria-labelledby', heading.id);
  const close = button('', 'button', 'catalog-close');
  close.setAttribute('aria-label', '关闭');
  close.append(icon('close'));
  const header = element('header');
  header.append(heading, close);
  const form = element('form');
  form.noValidate = true;
  const body = element('div', undefined, 'confirm-body');
  body.append(typeof message === 'string' ? element('p', message) : message);
  const error = formResult();
  const footer = element('footer');
  const cancel = button('取消');
  const submit = button(confirmLabel, 'submit', 'button primary' + (danger ? ' danger' : ''));
  footer.append(cancel, submit);
  form.append(body, error, footer);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    runAction(
      submit,
      busyLabel,
      async () => {
        await action();
        modal.close();
      },
      error,
    );
  });
  for (const control of [cancel, close]) control.addEventListener('click', () => modal.close());
  modal.addEventListener('cancel', (event) => {
    if (submit.disabled) event.preventDefault();
  });
  modal.addEventListener('close', () => modal.remove(), { once: true });
  modal.append(header, form);
  document.body.append(modal);
  modal.showModal();
  cancel.focus();
}

// ---------- 表单与只读展示组件 ----------

function readFields(grid) {
  const values = {};
  for (const control of grid.querySelectorAll('input[name], select[name], textarea[name]')) {
    const value = control.value.trim();
    if (control.required && !value) {
      const label = control.labels?.[0]?.querySelector('.field-label')?.textContent ?? '必填项';
      invalid(control.name, (control.tagName === 'SELECT' ? '请选择' : '请填写') + label + '。');
    }
    values[control.name] = value;
  }
  return values;
}

// 内联动作表单：本地校验 + 服务端错误提示 + 防重复提交。
export function sellerForm({ submitLabel, busyLabel = '提交中…', onSubmit }) {
  const form = element('form', undefined, 'seller-form');
  form.noValidate = true;
  const grid = element('div', undefined, 'form-grid');
  const error = formResult();
  const actions = element('div', undefined, 'form-actions');
  const submit = button(submitLabel, 'submit', 'button primary');
  actions.append(submit);
  form.append(grid, error, actions);
  let busy = false;
  function clearError() {
    error.textContent = '';
    error.removeAttribute('data-kind');
    grid.querySelector('[aria-invalid]')?.removeAttribute('aria-invalid');
  }
  function report(problem) {
    showFormError(error, problem);
    const control = problem.field && grid.querySelector('[name="' + problem.field + '"]');
    if (control) {
      control.setAttribute('aria-invalid', 'true');
      control.focus();
    }
  }
  form.addEventListener('input', clearError);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy) return;
    clearError();
    let values;
    try {
      values = readFields(grid);
    } catch (problem) {
      report(problem);
      return;
    }
    busy = true;
    submit.disabled = true;
    const label = submit.textContent;
    submit.textContent = busyLabel;
    try {
      await onSubmit(values, form);
    } catch (problem) {
      report(problem);
    } finally {
      busy = false;
      submit.disabled = false;
      submit.textContent = label;
    }
  });
  return { form, grid, error, actions, submit };
}

export function notice(message, kind = 'info') {
  const note = element('p', message, 'seller-notice ' + kind);
  note.setAttribute('role', 'status');
  return note;
}

export function sectionCard(title, symbol = 'order') {
  const card = element('section', undefined, 'panel detail-card');
  const heading = element('h2', title, 'detail-title');
  heading.prepend(icon(symbol, 20));
  card.append(heading);
  return card;
}

// 卡片内只读字段列表（复用 detail-fields 样式）。
export function fieldPairs(pairs) {
  const terms = element('dl', undefined, 'detail-fields');
  for (const [label, value] of pairs) {
    const row = element('div', undefined, 'detail-field');
    const content = element('dd');
    if (value instanceof Node) content.append(value);
    else content.textContent = value ?? '—';
    row.append(element('dt', label), content);
    terms.append(row);
  }
  return terms;
}

export function readonlyField(label, value, hint) {
  const field = element('label', undefined, 'form-field');
  field.append(element('span', label, 'field-label'));
  const output = element('output', value ?? '—', 'readonly-value');
  field.append(output);
  if (hint) field.append(element('small', hint, 'readonly-hint'));
  return field;
}

export function timelineList(events) {
  const list = element('ul', undefined, 'seller-timeline');
  for (const event of events) {
    const item = element('li');
    const time = element('time', dateLabel(event.createdAt));
    time.dateTime = event.createdAt;
    const description = element('span');
    description.append(
      element('strong', eventLabels[event.action] ?? event.action),
      element('span', ' · ' + (roleLabels[event.actorRole] ?? event.actorRole), 'actor'),
    );
    item.append(time, description);
    list.append(item);
  }
  return list;
}
