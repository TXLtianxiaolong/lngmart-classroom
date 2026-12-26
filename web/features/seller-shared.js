// 卖家交易页共享组件（add-seller-console-trading）：
// 单位换算（元/分、吨/千克）、状态与标记徽标、请求封装、防重复提交与二次确认弹窗；
// UX 重做：待办横幅/摘要带/双列平衡布局/紧凑 kv、真实图片上传、车牌/手机号即时格式提示。
// 金额元展示/分传输，重量吨展示（≤3 位小数）/kg 传输；派生值一律只读展示服务端结果。
import { button, element, formatYuan } from '../ui.js';
import { icon } from '../icons.js';
import { dateLabel } from './location-display.js';
import { attachDropzone, livingStyles, pulseDot, toast } from './living.js';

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
.seller-timeline { list-style: none; padding: 0 0 0 20px; display: grid; position: relative; }
.seller-timeline::before { content: ''; position: absolute; left: 5px; top: 8px; bottom: 8px; width: 2px; background: var(--color-border); }
.seller-timeline li { position: relative; padding: 0 0 14px; font-size: 13px; }
.seller-timeline li:last-child { padding-bottom: 2px; }
.seller-timeline li::before { content: ''; position: absolute; left: -18px; top: 4px; width: 10px; height: 10px; border-radius: 50%; background: var(--color-accent); border: 2px solid var(--color-surface); box-shadow: 0 0 0 2px var(--color-accent-soft); }
.seller-timeline li.done::before { background: var(--color-success); box-shadow: 0 0 0 2px var(--color-success-surface); }
.seller-timeline .tt { font-weight: 700; }
.seller-timeline .ts { color: var(--color-muted); font-size: 12px; }
.seller-timeline .actor { color: var(--color-muted); font-weight: 500; }
.badge.live::before { display: none; }
.seller-todo { display: flex; align-items: center; gap: 18px; padding: 18px 22px; border: 1px solid #ecd9a8; border-radius: var(--radius-card); background: linear-gradient(135deg, var(--color-warning-surface), var(--color-surface) 75%); box-shadow: 0 1px 2px rgba(16, 33, 58, 0.04), 0 8px 24px rgba(16, 33, 58, 0.06); }
.seller-todo.ok { border-color: #bfe6d4; background: linear-gradient(135deg, var(--color-success-surface), var(--color-surface) 75%); }
.seller-todo .n { font-size: 34px; font-weight: 800; color: var(--color-warning); line-height: 1; font-variant-numeric: tabular-nums; }
.seller-todo.ok .n { color: var(--color-success); font-size: 26px; }
.seller-todo .t { font-weight: 800; font-size: 15px; display: flex; align-items: center; gap: 8px; }
.seller-todo .d { font-size: 13px; color: var(--color-muted); margin-top: 2px; overflow-wrap: anywhere; }
.seller-todo .button { margin-left: auto; flex: none; }
.seller-summary { display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); gap: 1px; background: var(--color-border); border: 1px solid var(--color-border); border-radius: var(--radius-card); overflow: hidden; box-shadow: 0 1px 2px rgba(16, 33, 58, 0.04), 0 8px 24px rgba(16, 33, 58, 0.06); }
.seller-summary .cell { background: var(--color-surface); padding: 14px 16px; min-width: 0; }
.seller-summary .ck { font-size: 12px; color: var(--color-muted); }
.seller-summary .cv { font-size: 17px; font-weight: 750; margin-top: 4px; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.seller-summary .cv.small { font-size: 14px; }
.seller-grid2 { display: grid; grid-template-columns: 1.05fr 0.95fr; gap: var(--space-4); align-items: start; }
.seller-side { display: grid; gap: var(--space-4); position: sticky; top: 16px; min-width: 0; }
.seller-groups { display: grid; gap: 12px; }
.seller-group-label { font-size: 12px; font-weight: 700; color: var(--color-muted); letter-spacing: 0.04em; }
.seller-divider { border-top: 1px solid var(--color-border); }
.seller-kv { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px 22px; }
.seller-kv .k { font-size: 12px; color: var(--color-muted); }
.seller-kv .v { font-size: 14px; font-weight: 600; margin-top: 2px; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.seller-kv .span2 { grid-column: 1 / -1; }
.seller-chips { display: flex; flex-wrap: wrap; gap: 8px; }
.seller-chip { background: var(--color-canvas); border: 1px solid var(--color-border); border-radius: 999px; padding: 5px 12px; font-size: 12.5px; color: var(--color-muted); }
.seller-chip b { color: var(--color-text); font-weight: 700; }
.button.block { width: 100%; }
.button.lg { padding: 13px 24px; font-size: 15px; }
.seller-side .seller-actions { display: grid; gap: 10px; }
.field-hint { color: var(--color-muted); font-size: 12px; }
.field-hint.bad { color: var(--color-danger); font-weight: 600; }
.lv-drop.bad { border-color: var(--color-danger); background: var(--color-danger-surface); }
.lv-drop.busy { opacity: 0.7; pointer-events: none; }
.seller-photo-link { display: inline-flex; align-items: center; gap: 8px; }
.seller-photo-link img { width: 44px; height: 44px; border-radius: 8px; object-fit: cover; border: 1px solid var(--color-border); }
@media (max-width: 940px) {
  .seller-grid2 { grid-template-columns: minmax(0, 1fr); }
  .seller-side { position: static; }
  .seller-summary { grid-template-columns: repeat(3, minmax(0, 1fr)); }
}
@media (max-width: 700px) {
  .seller-evidence { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 560px) {
  .seller-summary { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .seller-kv { grid-template-columns: minmax(0, 1fr); }
  .seller-todo { flex-wrap: wrap; }
  .seller-todo .button { margin-left: 0; width: 100%; }
}
`;

export function sellerStyles() {
  livingStyles();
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

// live=true 时以克制的脉搏点替代静态圆点（详情摘要/待办用，列表保持静态）。
export function orderBadge(status, { live = false } = {}) {
  const label = orderStatusLabels[status] ?? '待核对';
  const closed = ['COMPLETED', 'REJECTED', 'CANCELLED'].includes(status);
  const kind =
    status === 'COMPLETED'
      ? 'positive'
      : status === 'DISPUTED'
        ? 'danger'
        : closed
          ? 'muted'
          : 'info';
  const badge = element('span', label, 'badge ' + kind + (live && !closed ? ' live' : ''));
  if (live && !closed) badge.prepend(pulseDot(status === 'DISPUTED' ? 'warn' : ''));
  return badge;
}

export function quoteBadge(quote) {
  if (quote.status === 'VOIDED') return element('span', '已作废', 'badge muted');
  if (Date.parse(quote.expiresAt) <= Date.now()) return element('span', '已过期', 'badge warning');
  const badge = element('span', '生效中', 'badge positive live');
  badge.prepend(pulseDot('green'));
  return badge;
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
      const label =
        control.dataset.fieldLabel ??
        control.labels?.[0]?.querySelector('.field-label')?.textContent ??
        '必填项';
      const verb = control.dataset.upload
        ? '请上传'
        : control.tagName === 'SELECT'
          ? '请选择'
          : '请填写';
      invalid(control.name, verb + label + '。');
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
    for (const drop of grid.querySelectorAll('.lv-drop.bad')) drop.classList.remove('bad');
  }
  function report(problem) {
    showFormError(error, problem);
    const control = problem.field && grid.querySelector('[name="' + problem.field + '"]');
    if (control) {
      control.setAttribute('aria-invalid', 'true');
      control.closest('.form-field')?.querySelector('.lv-drop')?.classList.add('bad');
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

// 时间线：已发生事件为完成态绿点，末尾追加当前状态（脉搏点），重要进度一眼可读。
export function timelineList(events, currentLabel) {
  const list = element('ul', undefined, 'seller-timeline');
  for (const event of events) {
    const item = element('li', undefined, 'done');
    const title = element('div', undefined, 'tt');
    title.append(
      document.createTextNode(eventLabels[event.action] ?? event.action),
      element('span', ' · ' + (roleLabels[event.actorRole] ?? event.actorRole), 'actor'),
    );
    const time = element('time', dateLabel(event.createdAt), 'ts');
    time.dateTime = event.createdAt;
    const meta = element('div', undefined, 'ts');
    meta.append(time);
    item.append(title, meta);
    list.append(item);
  }
  if (currentLabel) {
    const item = element('li');
    const title = element('div', currentLabel, 'tt');
    title.prepend(pulseDot());
    title.style.display = 'flex';
    title.style.alignItems = 'center';
    title.style.gap = '7px';
    item.append(title, element('div', '当前状态', 'ts'));
    list.append(item);
  }
  return list;
}

// ---------- UX 重做：摘要带 / 分组 kv / chips ----------

// 顶部摘要带：状态/采购量/到站价/冻结/要求到站/停留，一眼扫完关键事实。
export function summaryStrip(cells) {
  const strip = element('div', undefined, 'seller-summary');
  for (const cell of cells) {
    const box = element('div', undefined, 'cell');
    box.append(element('div', cell.label, 'ck'));
    const value = element('div', undefined, 'cv' + (cell.small ? ' small' : ''));
    if (cell.value instanceof Node) value.append(cell.value);
    else value.textContent = cell.value ?? '—';
    box.append(value);
    strip.append(box);
  }
  return strip;
}

// 分组紧凑 kv：groups = [{ label, pairs: [[k, v, span2?]] }]，组间细分隔线。
export function kvGroups(groups) {
  const wrap = element('div', undefined, 'seller-groups');
  groups.forEach((group, index) => {
    if (index) wrap.append(element('div', undefined, 'seller-divider'));
    wrap.append(element('div', group.label, 'seller-group-label'));
    const grid = element('div', undefined, 'seller-kv');
    for (const [key, value, span2] of group.pairs) {
      const cell = element('div', undefined, span2 ? 'span2' : undefined);
      cell.append(element('div', key, 'k'));
      const v = element('div', undefined, 'v');
      if (value instanceof Node) v.append(value);
      else v.textContent = value ?? '—';
      cell.append(v);
      grid.append(cell);
    }
    wrap.append(grid);
  });
  return wrap;
}

// 接单核对 chips：label + 加粗事实值。
export function chipsRow(items) {
  const row = element('div', undefined, 'seller-chips');
  for (const [label, value] of items) {
    const chip = element('span', undefined, 'seller-chip');
    chip.append(document.createTextNode(label + ' '), element('b', value));
    row.append(chip);
  }
  return row;
}

// ---------- 车牌 / 手机号即时格式提示（服务端仍是最终权威） ----------

const platePattern =
  /^[京津沪渝冀豫云辽黑湘皖鲁新苏浙赣鄂桂甘晋蒙陕吉闽贵粤青藏川宁琼使领][A-HJ-NP-Z][A-HJ-NP-Z0-9]{4,5}[A-HJ-NP-Z0-9挂学警港澳]$/;

export function plateFormatOk(value) {
  return platePattern.test(value.replace(/[\s·•.-]/g, '').toUpperCase());
}

export function phoneFormatOk(value) {
  return /^1[3-9]\d{9}$/.test(value.replace(/\s/g, ''));
}

// 输入即时提示：空值/格式正确显示常规 hint，错误显示服务端同款文案；
// 不拦截提交，服务端 422 文案仍会展示在表单错误位（前端提示 + 服务端权威）。
export function formatHint(control, { kind, hint }) {
  const note = element('small', hint, 'field-hint');
  control.closest('.form-field')?.append(note);
  const errorText =
    kind === 'plate'
      ? '车牌号格式应为「省份简称 + 字母 + 5~6 位」，如 苏E12345。'
      : '司机手机号应为 11 位有效手机号，如 13812345678。';
  const check = () => {
    const value = control.value.trim();
    const ok = !value || (kind === 'plate' ? plateFormatOk(value) : phoneFormatOk(value));
    note.textContent = ok ? hint : errorText;
    note.classList.toggle('bad', !ok);
    if (ok) control.removeAttribute('aria-invalid');
    else control.setAttribute('aria-invalid', 'true');
  };
  control.addEventListener('input', () => queueMicrotask(check));
  check();
  return note;
}

// ---------- 真实图片上传（POST /api/uploads → ref 随表单提交） ----------

export async function uploadImage(file, options) {
  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('读取图片失败，请重试。'));
    reader.readAsDataURL(file);
  });
  const dataBase64 = String(dataUrl).split(',')[1];
  return requestJson('/api/uploads', options, {
    method: 'POST',
    body: { name: file.name, type: file.type, dataBase64 },
  });
}

function photoThumb(result, onRemove) {
  const thumb = element('div', undefined, 'lv-thumb');
  const img = element('img');
  img.src = result.url;
  img.alt = result.name;
  const remove = element('span', '×', 'x');
  remove.title = '移除照片';
  remove.addEventListener('click', onRemove);
  thumb.append(img, remove);
  return thumb;
}

// 上传字段：隐藏 input[name] 保存 ref（required，未上传本地拦截「请上传…」），
// 拖拽/点击选择 → FileReader.readAsDataURL → POST /api/uploads → 缩略图 + toast。
export function photoUploadField({
  name,
  label,
  options,
  hint = '支持 JPG / PNG / WebP，单张 ≤ 5MB',
}) {
  const field = element('div', undefined, 'form-field seller-photo-field');
  const hidden = element('input');
  hidden.type = 'hidden';
  hidden.name = name;
  hidden.required = true;
  hidden.dataset.fieldLabel = label;
  hidden.dataset.upload = '1';
  const picker = element('input');
  picker.type = 'file';
  picker.accept = 'image/jpeg,image/png,image/webp';
  picker.hidden = true;
  picker.dataset.photo = name;
  const drop = element('div', undefined, 'lv-drop');
  const dropTitle = element('div', '点击或拖拽上传' + label, 't');
  drop.append(element('div', '⬆', 'ic'), dropTitle, element('div', hint, 's'));
  const thumbs = element('div', undefined, 'lv-thumbs');
  const status = element('small', '', 'field-hint');
  field.append(element('span', label, 'field-label'), hidden, picker, drop, thumbs, status);
  let busy = false;
  function fail(message) {
    status.textContent = message;
    status.classList.add('bad');
    toast(message, 'err');
  }
  async function handle(files) {
    const file = files[0];
    if (!file || busy) return;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type))
      return fail('仅支持 JPG / PNG / WebP 图片。');
    if (file.size > 5 * 1024 * 1024) return fail('图片不能超过 5MB。');
    busy = true;
    drop.classList.add('busy');
    status.classList.remove('bad');
    status.textContent = '正在上传 ' + file.name + ' …';
    try {
      const result = await uploadImage(file, options);
      hidden.value = result.ref;
      hidden.dispatchEvent(new Event('input', { bubbles: true }));
      thumbs.replaceChildren(
        photoThumb(result, () => {
          hidden.value = '';
          thumbs.replaceChildren();
          dropTitle.textContent = '点击或拖拽上传' + label;
          status.textContent = '已移除，请重新上传。';
        }),
      );
      dropTitle.textContent = '点击或拖拽可替换' + label;
      status.textContent =
        '已上传：' +
        result.name +
        '（' +
        Math.max(1, Math.round(result.size / 1024)) +
        ' KB），引用随表单提交。';
      toast(label + '已上传');
    } catch (problem) {
      fail(problem.message);
    } finally {
      busy = false;
      drop.classList.remove('busy');
      picker.value = '';
    }
  }
  attachDropzone(drop, { onFiles: handle, input: picker });
  picker.addEventListener('change', () => handle([...picker.files]));
  return field;
}

// 凭证引用只读展示：/uploads/ 真实图片给缩略图链接，其余保持原文 code。
export function photoRefNode(ref) {
  if (!ref) return '—';
  if (/^\/uploads\/[A-Za-z0-9_-]+\.(?:jpg|jpeg|png|webp)$/.test(ref)) {
    const link = element('a', undefined, 'seller-photo-link');
    link.href = ref;
    link.target = '_blank';
    link.rel = 'noopener';
    const img = element('img');
    img.src = ref;
    img.alt = '凭证照片';
    link.append(img, element('code', ref));
    return link;
  }
  return element('code', ref);
}
