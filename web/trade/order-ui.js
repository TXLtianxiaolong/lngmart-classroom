import { icon } from '../icons.js';
import { element, button } from '../ui.js';
import { tons, yuan } from './client.js';

export const roles = { buyer: '买家', seller: '卖家', ops: '运营', system: '系统' };
export const statuses = {
  PENDING: '待接单',
  ACCEPTED: '已接单',
  CANCELLING: '协商取消',
  FULFILLING: '履约中',
  CORRECTING: '待卖家更正',
  BUYER_CONFIRM: '待买家确认',
  SELLER_CONFIRM: '待卖家确认',
  ISSUE: '履约异常',
  TERMINATION_CONFIRM: '待卖家确认异常结算',
  CANCELLED: '已取消',
  REJECTED: '已拒单',
  EXPIRED: '已超时关闭',
  COMPLETED: '已完成',
  TERMINATED: '已异常终止',
};
const phases = {
  LOADING: '装货中',
  EXTRA: '待买家确认多装',
  READY: '待发车',
  DISPATCHED: '已发车',
};

export function closed(order) {
  return ['COMPLETED', 'TERMINATED', 'CANCELLED', 'REJECTED', 'EXPIRED'].includes(order.status);
}

export function activeAdjustment(order) {
  return order.adjustments?.find((entry) => entry.status !== 'DONE');
}

export function stateLabel(order) {
  if (order.status === 'CANCELLING') {
    return order.cancellation?.role === 'seller' ? '待买家确认取消' : '待卖家确认取消';
  }
  if (order.status === 'FULFILLING') return '履约中 · ' + phases[order.progress];
  return statuses[order.status] ?? '待核实';
}

export function stateBadge(order) {
  const style = {
    ISSUE: 'warning',
    CORRECTING: 'warning',
    CANCELLING: 'warning',
    COMPLETED: 'success',
    TERMINATED: 'muted',
    CANCELLED: 'muted',
    REJECTED: 'muted',
    EXPIRED: 'muted',
  }[order.status];
  return element('span', stateLabel(order), 'order-badge ' + (style || 'active'));
}

export function massDifference(order) {
  const weight = order.load?.loadedKg;
  if (!Number.isSafeInteger(weight)) return '';
  const difference = weight - order.orderedKg;
  if (!difference) return '与采购量一致';
  return (difference > 0 ? '多装 ' : '少装 ') + tons(Math.abs(difference));
}

function adjustedFen(order) {
  return (order.adjustments || []).reduce(
    (total, item) => (item.status === 'DONE' ? total + item.deltaFen : total),
    0,
  );
}

export function paidFen(order) {
  if (!order.settlement) return null;
  if (Number.isSafeInteger(order.paidFen)) return order.paidFen;
  return order.settlement.amountFen + adjustedFen(order);
}

// 将已生效的调整与初次扣款分开，即使退补后账款相符，原始偏差仍能查到。
export function originalDebitFen(order) {
  return paidFen(order) - adjustedFen(order);
}

export function differenceText(fen) {
  if (!Number.isSafeInteger(fen)) return '—';
  if (!fen) return '无需退补';
  return (fen > 0 ? '补扣 ' : '退回 ') + yuan(Math.abs(fen));
}

export function payable(order) {
  const plan = order.termination;
  if (order.settlement) return paidFen(order);
  if (closed(order)) return null;
  if (plan && !plan.returnedAt && ['ISSUE', 'TERMINATION_CONFIRM'].includes(order.status))
    return plan.payableFen;
  return order.load?.payableFen ?? order.estimatedFen;
}

export function amountLabel(order) {
  if (order.settlement) return order.adjustments?.length ? '累计实付' : '实扣金额';
  if (closed(order)) return '未扣款';
  if (
    order.termination &&
    !order.termination.returnedAt &&
    ['ISSUE', 'TERMINATION_CONFIRM'].includes(order.status)
  )
    return '方案应付';
  return order.load ? '按装应付' : '预计货款';
}

export function card(title, symbol) {
  const panel = element('section', undefined, 'panel order-card');
  const heading = element('h2', title);
  heading.prepend(icon(symbol, 18));
  panel.append(heading);
  return panel;
}

export function facts(entries) {
  const list = element('dl', undefined, 'order-facts');
  for (const [label, value] of entries) {
    if (value == null || value === '') continue;
    const row = element('div');
    const dd = element('dd');
    dd.append(value);
    row.append(element('dt', label), dd);
    list.append(row);
  }
  return list;
}

export function note(message, kind = '') {
  const item = element('p', message, ('order-note ' + kind).trim());
  item.prepend(icon(kind === 'success' ? 'check' : 'info', 16));
  return item;
}

export function disclosure(title, ...children) {
  const section = element('details', undefined, 'order-disclosure');
  const summary = element('summary', title);
  summary.append(icon('chevron', 16));
  section.append(summary, ...children);
  return section;
}

// 原生 dialog 负责键盘焦点与 Esc，页面切换时清除所有与旧身份有关的材料。
export function dialogShell(title, signal) {
  const dialog = element('dialog', undefined, 'catalog-dialog order-dialog');
  const header = element('header');
  const close = button('', 'button', 'catalog-close');
  close.setAttribute('aria-label', '关闭');
  close.append(icon('close'));
  header.append(element('h2', title), close);
  dialog.setAttribute('aria-label', title);
  dialog.append(header);
  const dismiss = () => dialog.close();
  close.addEventListener('click', dismiss);
  signal.addEventListener('abort', dismiss, { once: true });
  dialog.addEventListener(
    'close',
    () => {
      signal.removeEventListener('abort', dismiss);
      dialog.remove();
    },
    { once: true },
  );
  document.body.append(dialog);
  return { dialog, close };
}
