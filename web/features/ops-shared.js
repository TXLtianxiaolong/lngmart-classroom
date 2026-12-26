// 运营交易页共享组件（add-ops-console-trading）：
// 五类型流水徽标、流水表格、账户三值、理由弹窗、可取消确认弹窗、
// 双方证据并列、停滞时长展示与 CSV 同源导出。
// 金额元展示/整数分传输；对账差额、停滞时长、裁决默认量一律服务端派生只读。
import { button, dataTable, element, formField } from '../ui.js';
import { icon } from '../icons.js';
import { dateLabel } from './location-display.js';
import {
  formResult,
  ledgerTypeLabels,
  requestJson,
  roleLabels,
  runAction,
  sellerStyles,
  tonsLabel,
  yuanLabel,
} from './seller-shared.js';

// 运营页补充样式：复用 tokens.css 变量与卖家页已注入的徽标/提示条/弹窗样式，
// 经静态白名单放行的 JS 注入，不改动共享 CSS 文件。
const opsStyleText = `
.ops-stack { display: grid; gap: var(--space-4); min-width: 0; }
.ops-subheading { font-size: 15px; margin: var(--space-3) 0 6px; }
.badge.reversal { color: #6d28d9; }
.badge.reversal::before { background: #6d28d9; }
.ops-filter-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: var(--space-3); align-items: end; }
.ops-filter-actions { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; margin-top: var(--space-3); }
.ops-diff-bad { color: var(--color-danger); font-weight: 650; background: var(--color-danger-surface); padding: 2px 6px; border-radius: 6px; }
.ops-check-table tr.ops-check-fail td { border-top-color: #f0c4c8; }
.ops-check-table td.ops-pass { color: var(--color-success); }
.ops-replay-summary { display: flex; flex-wrap: wrap; gap: 10px 18px; align-items: center; margin: var(--space-3) 0; }
.ops-replay-summary strong { font-variant-numeric: tabular-nums; }
.ops-details { border: 1px solid var(--color-border); border-radius: var(--radius-control); padding: 10px 14px; background: var(--color-canvas); }
.ops-details > summary { cursor: pointer; font-weight: 600; }
.ops-details[open] > summary { margin-bottom: var(--space-3); }
.ops-dialog-body { display: grid; gap: 12px; }
.ops-cap-option { display: flex; gap: 8px; align-items: flex-start; font-size: 14px; }
.ops-cap-option input { margin-top: 3px; }
.ops-range-hint { color: var(--color-muted); font-size: 12px; }
.ops-radio-line { display: flex; flex-wrap: wrap; gap: 8px 16px; align-items: center; }
@media (max-width: 700px) {
  .ops-filter-grid { grid-template-columns: minmax(0, 1fr); }
}
`;

export function opsStyles() {
  sellerStyles();
  if (document.getElementById('ops-trading-styles')) return;
  const style = element('style');
  style.id = 'ops-trading-styles';
  style.textContent = opsStyleText;
  document.head.append(style);
}

// ---------- 五类型流水徽标与表格 ----------

const ledgerBadgeKinds = {
  DEPOSIT: 'positive',
  FREEZE: 'info',
  DEDUCT: 'danger',
  RELEASE: 'warning',
  REVERSAL: 'reversal',
};

// 徽标同时提供中文与英文类型文字，颜色仅辅助识别（开发标准「文字与颜色」）。
export function ledgerBadge(type) {
  const label = ledgerTypeLabels[type] ?? type;
  return element('span', label + ' ' + type, 'badge ' + (ledgerBadgeKinds[type] ?? 'muted'));
}

function shortId(id) {
  return id ? '…' + id.slice(-8) : '—';
}

function ledgerRefCell(entry) {
  const wrap = element('span', undefined, 'seller-flags');
  if (entry.paymentRef) wrap.append(element('code', entry.paymentRef));
  if (entry.orderNo) wrap.append(element('code', entry.orderNo));
  return wrap.childNodes.length ? wrap : '—';
}

function ledgerReversalCell(entry) {
  if (entry.type === 'REVERSAL' && entry.reversalOfId) {
    const link = element('code', '原到账 ' + shortId(entry.reversalOfId));
    link.title = '原到账记录 ' + entry.reversalOfId;
    return link;
  }
  if (entry.type === 'DEPOSIT' && entry.reversedByLedgerId) {
    const link = element('code', '已冲正 ' + shortId(entry.reversedByLedgerId));
    link.title = '冲正流水 ' + entry.reversedByLedgerId;
    return link;
  }
  return '—';
}

export function ledgerTable(entries, { title = '资金流水', emptyMessage = '暂无流水记录。' } = {}) {
  const { panel, update } = dataTable({
    label: title,
    className: 'related-table ops-ledger-table',
    columns: [
      { key: 'type', label: '类型' },
      { key: 'amount', label: '金额（元）', amount: true },
      { key: 'released', label: '释放（元）', amount: true },
      { key: 'balance', label: '交易后总余额（元）', amount: true },
      { key: 'ref', label: '付款单号 / 订单号' },
      { key: 'reversal', label: '冲正关联' },
      { key: 'settlement', label: '结算量（吨）', amount: true },
      { key: 'operator', label: '操作者' },
      { key: 'note', label: '备注' },
      { key: 'created', label: '时间' },
    ],
    rows: [],
    emptyMessage,
  });
  panel.prepend(element('h3', title, 'ops-subheading'));
  update(
    entries.map((entry) => ({
      type: ledgerBadge(entry.type),
      amount: yuanLabel(entry.amountFen),
      released: entry.releasedFen != null ? yuanLabel(entry.releasedFen) : '—',
      balance: yuanLabel(entry.balanceAfterFen),
      ref: ledgerRefCell(entry),
      reversal: ledgerReversalCell(entry),
      settlement: entry.settlementKg != null ? tonsLabel(entry.settlementKg) : '—',
      operator: entry.operatorName ?? '—',
      note: entry.note ?? '—',
      created: dateLabel(entry.createdAt),
    })),
  );
  return panel;
}

// ---------- 账户三值只读展示 ----------

export function accountTrio(account) {
  const fields = element('dl', undefined, 'detail-fields');
  for (const [label, value] of [
    ['总余额（元）', yuanLabel(account?.totalFen)],
    ['冻结金额（元）', yuanLabel(account?.reservedFen)],
    ['可用余额（元）', yuanLabel(account?.availableFen)],
  ]) {
    const row = element('div', undefined, 'detail-field');
    row.append(element('dt', label), element('dd', value));
    fields.append(row);
  }
  return fields;
}

// ---------- 弹窗 ----------

// 可取消确认弹窗：确认动作成功后 resolve(true)，取消/关闭 resolve(false)。
// 动作失败留在弹窗内提示（runAction），与卖家页 confirmAction 同一套样式。
export function confirmAsync({
  title,
  message,
  confirmLabel,
  busyLabel = '提交中…',
  danger = false,
  action,
}) {
  return new Promise((resolve) => {
    let done = false;
    const modal = element('dialog', undefined, 'catalog-dialog seller-confirm');
    const heading = element('h2', title);
    heading.id = 'ops-confirm-title';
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
          done = true;
          modal.close();
        },
        error,
      );
    });
    for (const control of [cancel, close]) control.addEventListener('click', () => modal.close());
    modal.addEventListener('cancel', (event) => {
      if (submit.disabled) event.preventDefault();
    });
    modal.addEventListener('close', () => {
      modal.remove();
      resolve(done);
    });
    modal.append(header, form);
    document.body.append(modal);
    modal.showModal();
    cancel.focus();
  });
}

// 理由必填弹窗：理由留痕可审计；空理由本地拦截，服务端错误留在弹窗内。
export function reasonDialog({ title, message, confirmLabel, danger = false, submit }) {
  const textarea = element('textarea');
  Object.assign(textarea, {
    name: 'reason',
    rows: 3,
    maxLength: 200,
    placeholder: '请填写理由（必填，写入审计留痕）',
  });
  const body = element('div', undefined, 'ops-dialog-body');
  body.append(
    typeof message === 'string' ? element('p', message) : message,
    formField('理由（必填）', textarea),
  );
  return confirmAsync({
    title,
    message: body,
    confirmLabel,
    danger,
    action: async () => {
      const reason = textarea.value.trim();
      if (!reason) throw new Error('请填写理由后再提交。');
      await submit(reason);
    },
  });
}

// ---------- 双方证据并列（裁决工作台） ----------

function evidenceColumn(title, items) {
  const column = element('div', undefined, 'evidence-column');
  column.append(element('h3', title));
  if (!items.length) column.append(element('p', '暂无证据。', 'evidence-empty'));
  for (const item of items) {
    const entry = element('div', undefined, 'evidence-item');
    entry.append(element('strong', item.kind));
    if (item.ref) entry.append(element('code', item.ref));
    if (item.note) entry.append(element('p', item.note));
    entry.append(
      element(
        'span',
        (roleLabels[item.partyRole] ?? item.partyRole) + ' · ' + dateLabel(item.createdAt),
        'meta',
      ),
    );
    column.append(entry);
  }
  return column;
}

export function evidencePair(evidence) {
  const wrap = element('div', undefined, 'seller-evidence');
  wrap.append(
    evidenceColumn(
      '买家证据',
      evidence.filter((item) => item.partyRole === 'buyer'),
    ),
    evidenceColumn(
      '卖家证据',
      evidence.filter((item) => item.partyRole === 'seller'),
    ),
  );
  return wrap;
}

// ---------- 停滞时长（服务端派生 stalledMs 只读格式化） ----------

export function stalledLabel(stalledMs) {
  if (!Number.isFinite(stalledMs) || stalledMs < 0) return '—';
  const minutes = Math.floor(stalledMs / 60000);
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor(minutes / 60) % 24;
  const parts = [];
  if (days) parts.push(days + ' 天');
  if (hours) parts.push(hours + ' 小时');
  parts.push((minutes % 60) + ' 分');
  return '已停滞 ' + parts.join(' ');
}

// ---------- CSV 同源导出（带角色请求头，内容与页面查询同一数据源） ----------

export async function downloadLedgerCsv(buyerId, options) {
  const response = await fetch('/api/ledger/export?buyerId=' + encodeURIComponent(buyerId), {
    headers: options.headers,
    signal: options.signal,
  });
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    throw new Error(data?.error?.message || '导出失败，请稍后重试。');
  }
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = element('a');
  link.href = url;
  link.download = 'ledger-' + buyerId + '.csv';
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

// 查询请求封装：沿用同源角色请求头（与 requestJson 相同口径）。
export { requestJson };
