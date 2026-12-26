// 买家交易页共用展示助手：单位换算（分→元、kg→吨）、状态与标记徽标、
// 时间线、提交防重复与二次确认弹窗。净重/比对/派生标记一律展示服务端结果。
import { element, button, formatYuan, settlementBasisLabel } from '../ui.js';
import { dateLabel } from '../features/location-display.js';

const tonsFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 3 });

export { dateLabel, settlementBasisLabel };

export function yuanLabel(fen) {
  return Number.isSafeInteger(fen) ? formatYuan(fen) + ' 元' : '—';
}

export function unitPriceLabel(fenPerTon) {
  return Number.isSafeInteger(fenPerTon) ? formatYuan(fenPerTon) + ' 元/吨' : '—';
}

export function tonsLabel(kg) {
  return Number.isSafeInteger(kg) ? tonsFormat.format(kg / 1000) + ' 吨' : '—';
}

export function bpLabel(bp) {
  return Number.isSafeInteger(bp) ? tonsFormat.format(bp / 100) + '%' : '—';
}

// U3 与后端同式：金额（分）= round(单价分/吨 × 数量 kg ÷ 1000)，整数运算。
// 仅用于提交前预览；提交后以服务端返回金额为准。
export function moneyFen(unitPriceFenPerTon, quantityKg) {
  const product = unitPriceFenPerTon * quantityKg;
  if (!Number.isSafeInteger(product)) throw new Error('金额超出安全整数范围。');
  const remainder = product % 1000;
  return (product - remainder) / 1000 + (remainder >= 500 ? 1 : 0);
}

// 吨输入（最多 3 位小数）→ 整数 kg；非法输入返回 null，不产生浮点误差。
export function kgFromTons(value) {
  const match = /^(\d{1,7})(?:\.(\d{1,3}))?$/.exec(String(value).trim());
  if (!match) return null;
  const kg = Number(match[1]) * 1000 + Number((match[2] ?? '').padEnd(3, '0'));
  return Number.isSafeInteger(kg) && kg > 0 ? kg : null;
}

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

export function orderStatusLabel(status) {
  return Object.hasOwn(orderStatusLabels, status) ? orderStatusLabels[status] : '状态待核对';
}

export function orderStatusBadge(status) {
  const kind =
    status === 'COMPLETED'
      ? ' positive'
      : status === 'DISPUTED'
        ? ' danger'
        : ['REJECTED', 'CANCELLED'].includes(status)
          ? ''
          : ' info';
  return element('span', orderStatusLabel(status), 'badge' + kind);
}

// 四类派生标记：文字 + 颜色齐备，取值全部来自服务端 flags。
export function flagBadges(flags) {
  const badges = [];
  if (flags?.over_tolerance) badges.push(element('span', '超差', 'badge danger'));
  if (flags?.seal_abnormal) badges.push(element('span', '封签异常', 'badge danger'));
  if (flags?.top_up_pending) badges.push(element('span', '待补款', 'badge warning'));
  if (flags?.arrival_overdue) badges.push(element('span', '到站超时', 'badge warning'));
  return badges;
}

export function pickupLabel(mode) {
  if (mode === 'DELIVERY') return '配送';
  if (mode === 'SELF_PICKUP') return '自提';
  return '待核对';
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
  UNLOAD: '卸货与验封登记',
  FULFILLMENT_SUBMIT: '卖家提交结算量',
  FULFILLMENT_RESUBMIT: '撤回重提',
  CONFIRM_RECEIPT: '买家确认收货',
  PROXY_CONFIRM: '运营代确认收货',
  DISPUTE: '买家发起异议',
  ADD_EVIDENCE: '补充证据',
  RESOLVE: '运营裁决',
  CONFIRM_SETTLEMENT: '卖家确认结算',
  FORCE_SETTLE: '运营强制结算',
};

export function noticePanel(text, kind = 'info') {
  const panel = element('p', text, 'trade-notice ' + kind);
  panel.setAttribute('role', kind === 'danger' ? 'alert' : 'status');
  return panel;
}

// 提交防重复：进行中禁用按钮并给出文字反馈，结束后恢复。
export async function guardedSubmit(control, busyLabel, action) {
  if (control.disabled) return undefined;
  const original = control.textContent;
  control.disabled = true;
  control.setAttribute('aria-busy', 'true');
  control.textContent = busyLabel;
  try {
    return await action();
  } finally {
    control.disabled = false;
    control.removeAttribute('aria-busy');
    control.textContent = original;
  }
}

// 二次确认弹窗（超差确认收货、撤单等），Esc/取消返回 false。
export function confirmDialog({ title, lines, confirmLabel = '确认', cancelLabel = '取消' }) {
  return new Promise((resolve) => {
    const dialog = element('dialog', undefined, 'buyer-dialog');
    dialog.setAttribute('aria-label', title);
    const body = element('div', undefined, 'dialog-body');
    for (const line of lines) body.append(line instanceof Node ? line : element('p', line));
    const actions = element('div', undefined, 'form-actions');
    const cancel = button(cancelLabel);
    const ok = button(confirmLabel, 'button', 'button primary');
    actions.append(cancel, ok);
    dialog.append(element('h2', title), body, actions);
    const finish = (result) => {
      dialog.close();
      dialog.remove();
      resolve(result);
    };
    cancel.addEventListener('click', () => finish(false));
    ok.addEventListener('click', () => finish(true));
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      finish(false);
    });
    document.body.append(dialog);
    dialog.showModal();
    cancel.focus();
  });
}

// ---------- 即时校验（与服务端同式，前端先提示，服务端 422 仍原样展示） ----------

// 车牌归一化后校验「省份简称 + 字母 + 5~6 位」，与 server/trading/fulfillment.js 同式。
export function plateError(value) {
  const core = String(value)
    .replace(/[\s·•.-]/g, '')
    .toUpperCase();
  return /^[京津沪渝冀豫云辽黑湘皖鲁新苏浙赣鄂桂甘晋蒙陕吉闽贵粤青藏川宁琼使领][A-HJ-NP-Z][A-HJ-NP-Z0-9]{4,5}[A-HJ-NP-Z0-9挂学警港澳]$/.test(
    core,
  )
    ? ''
    : '车牌号格式应为「省份简称 + 字母 + 5~6 位」，如 苏E12345。';
}

export function phoneError(value) {
  return /^1[3-9]\d{9}$/.test(String(value).replace(/\s/g, ''))
    ? ''
    : '手机号应为 11 位有效手机号，如 13812345678。';
}

// 输入即时反馈：非空时校验，错误红框 + 文字提示；返回 run() 供提交前复查。
export function instantFeedback(control, check) {
  const error = element('p', undefined, 'field-error');
  error.hidden = true;
  const host = control.closest('.form-field') ?? control.parentElement;
  host.append(error);
  // 错误提示挂在字段内会改变 label 可及名称；固定 aria-label 保持控件可稳定定位。
  const labelText = host.querySelector('.field-label')?.textContent;
  if (labelText) control.setAttribute('aria-label', labelText);
  const run = () => {
    const message = control.value.trim() === '' ? '' : check(control.value);
    control.classList.toggle('invalid', Boolean(message));
    error.hidden = !message;
    error.textContent = message;
    return !message;
  };
  control.addEventListener('input', run);
  control.addEventListener('blur', run);
  return run;
}
