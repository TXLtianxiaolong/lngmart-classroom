// 运营交易页共享组件（add-ops-console-trading）：
// 五类型流水徽标、流水表格、账户三值、理由弹窗、可取消确认弹窗、
// 双方证据并列、停滞时长展示与 CSV 同源导出。
// UX 重做（获批 A 版）：安心条（账实相符人话标题）+「需要关注」异常卡 +
// 生命感层（entrance/toast/withLoading/pulseDot，仅 import living.js 不改它）。
// 金额元展示/整数分传输；对账差额、停滞时长、裁决默认量一律服务端派生只读。
import { button, dataTable, element, formField } from '../ui.js';
import { countUp, livingStyles, pulseDot, toast } from './living.js';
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
/* 安心条：绿色平静标题 + 一句人话 + 一行小字上下文；公式术语下沉明细表。 */
.ops-assure { border: 1px solid var(--color-border); border-radius: var(--radius-card); padding: 20px 24px; background: linear-gradient(135deg, var(--color-success-surface), var(--color-surface) 72%); box-shadow: 0 1px 2px rgba(16,33,58,.04), 0 8px 24px rgba(16,33,58,.06); }
.ops-assure.bad { background: linear-gradient(135deg, var(--color-danger-surface), var(--color-surface) 72%); border-color: #f0c4c8; }
.ops-assure-head { display: flex; align-items: center; gap: 9px; font-size: 17px; font-weight: 800; color: var(--color-success); }
.ops-assure.bad .ops-assure-head { color: var(--color-danger); }
.ops-assure-msg { font-size: 14px; margin-top: 8px; }
.ops-assure-sub { font-size: 12px; color: var(--color-muted); margin-top: 6px; font-variant-numeric: tabular-nums; }
.ops-pagehead { display: flex; align-items: flex-end; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.ops-pagehead h2 { font-size: 19px; margin: 0; }
.ops-pagehead .ops-pagehead-sub { font-size: 13px; color: var(--color-muted); margin-top: 3px; }
/* 「需要关注」异常卡：异常立刻可见，点击直达处置。 */
.ops-attention { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--space-3); }
.ops-att { text-align: left; font: inherit; color: inherit; background: var(--color-surface); border: 1px solid var(--color-border); border-radius: var(--radius-card); padding: 16px 18px; cursor: pointer; }
.ops-att.warn { border-color: #f2ddb5; background: linear-gradient(135deg, var(--color-warning-surface), var(--color-surface) 78%); }
.ops-att.bad { border-color: #f0c4c8; background: linear-gradient(135deg, var(--color-danger-surface), var(--color-surface) 78%); }
.ops-att .ak { display: flex; align-items: center; gap: 7px; font-size: 12px; font-weight: 700; color: var(--color-muted); }
.ops-att .av { display: block; font-size: 30px; font-weight: 800; line-height: 1.15; margin-top: 4px; font-variant-numeric: tabular-nums; }
.ops-att.warn .av { color: var(--color-warning); }
.ops-att.bad .av { color: var(--color-danger); }
.ops-att.ok .av { color: var(--color-success); }
.ops-att .hint { display: block; font-size: 12px; color: var(--color-muted); margin-top: 2px; }
/* 裁决凭证真实上传（attachDropzone → /api/uploads → ref）。 */
.ops-upload { display: grid; gap: 8px; }
.ops-upload .lv-drop { padding: 14px; }
.ops-evidence-photo { display: block; max-width: 96px; max-height: 72px; border-radius: 8px; border: 1px solid var(--color-border); margin-top: 6px; object-fit: cover; }
@media (max-width: 700px) {
  .ops-filter-grid { grid-template-columns: minmax(0, 1fr); }
  .ops-attention { grid-template-columns: minmax(0, 1fr); }
}
`;

export function opsStyles() {
  sellerStyles();
  livingStyles();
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
    if (item.ref && /^\/uploads\/[A-Za-z0-9_-]+\.(jpg|jpeg|png|webp)$/.test(item.ref)) {
      const photo = element('img', undefined, 'ops-evidence-photo');
      photo.src = item.ref;
      photo.alt = item.kind + '（已上传图片）';
      photo.loading = 'lazy';
      entry.append(photo);
    }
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

// ---------- 安心条（获批修正：不放三个大号 0 元、不放公式术语、时间戳单独小字） ----------

function clockLabel(date) {
  return date.toLocaleTimeString('zh-CN', { hour12: false });
}

// 通过：绿色平静标题（脉搏对勾）+ 人话（笔数取流水重放 entries 数）+ 小字上下文。
// 不通过：标题转红「账实不符」+ 人话说明差额；公式与期望/实际/差额下沉明细表。
export function assuranceBar(reply, buyerName, checkedAt = new Date()) {
  const { account, checks, replay } = reply;
  const bar = element('section', undefined, 'ops-assure' + (reply.pass ? '' : ' bad'));
  bar.setAttribute('aria-label', '账实核对结论');
  bar.setAttribute('role', 'status');
  const head = element('div', undefined, 'ops-assure-head');
  head.append(
    pulseDot(reply.pass ? 'green' : ''),
    element('span', reply.pass ? '✓ 账实相符 · 对账通过' : '✗ 账实不符 · 需要处理'),
  );
  const msg = element('p', undefined, 'ops-assure-msg');
  if (reply.pass) {
    msg.append(
      document.createTextNode(buyerName + ' 的 '),
      element('b', replay.entries.length + ' 笔'),
      document.createTextNode('流水已逐笔重放，与账户三值完全一致，'),
      element('b', '无差额'),
      document.createTextNode('。'),
    );
  } else {
    const problems = [];
    if (!checks.I1.pass)
      problems.push('总余额与流水重算相差 ' + yuanLabel(Math.abs(checks.I1.differenceFen)) + ' 元');
    if (!checks.I2.pass)
      problems.push(
        '冻结金额与流水/在途订单口径相差 ' + yuanLabel(Math.abs(checks.I2.differenceFen)) + ' 元',
      );
    if (!checks.I3.pass) problems.push('冻结金额超出总余额或为负');
    if (!replay.pass) problems.push('流水逐笔重放与账户快照不一致');
    msg.append(
      element('b', buyerName),
      document.createTextNode(
        ' 的账实核对发现差额：' + problems.join('；') + '。请在下方对账明细定位并处理。',
      ),
    );
  }
  const zero = account.totalFen === 0 && account.reservedFen === 0 && account.availableFen === 0;
  const context = zero
    ? '课堂基准全流程已结清，总余额 / 冻结 / 可用 均归零'
    : '当前 总余额 ' +
      yuanLabel(account.totalFen) +
      ' 元 / 冻结 ' +
      yuanLabel(account.reservedFen) +
      ' 元 / 可用 ' +
      yuanLabel(account.availableFen) +
      ' 元';
  const sub = element('p', context + ' · 最后对账 ' + clockLabel(checkedAt), 'ops-assure-sub');
  bar.append(head, msg, sub);
  return bar;
}

// ---------- 「需要关注」异常卡（停滞 / 争议 / 差额，pulseDot，点击直达处置） ----------

export function gotoOpsPage(page) {
  const url = new URL(window.location.href);
  url.searchParams.set('page', page);
  window.location.assign(url);
}

function attentionCard({ key, label, count, hint, tone, onClick }) {
  const card = element('button', undefined, 'ops-att lv-lift ' + tone);
  card.type = 'button';
  card.dataset.attention = key;
  const head = element('span', undefined, 'ak');
  if (tone !== 'ok') head.append(pulseDot(tone === 'bad' ? '' : 'warn'));
  head.append(document.createTextNode(label));
  const value = element('span', undefined, 'av');
  const hintLine = element('span', undefined, 'hint');
  hintLine.textContent = hint;
  card.append(head, value, hintLine);
  if (count == null) value.textContent = '—';
  else countUp(value, count, { duration: 700 });
  card.addEventListener('click', onClick);
  return card;
}

// counts 传 null 表示该项暂未读取（显示 —）；差额卡点击滚动到对账明细。
export function attentionPanel({ stalled, stalledHint, disputed, disputeHint, diffs }) {
  const wrap = element('div', undefined, 'ops-attention');
  wrap.setAttribute('aria-label', '需要关注的异常');
  wrap.append(
    attentionCard({
      key: 'stalled',
      label: '停滞订单',
      count: stalled,
      hint: stalled ? (stalledHint ?? '点击直达停滞处置') : '无停滞，履约推进正常',
      tone: stalled ? 'warn' : 'ok',
      onClick: () => gotoOpsPage('ops-ledger'),
    }),
    attentionCard({
      key: 'disputed',
      label: '争议待裁决',
      count: disputed,
      hint: disputed ? (disputeHint ?? '点击进入裁决工作台') : '无争议，无需裁决',
      tone: disputed ? 'warn' : 'ok',
      onClick: () => gotoOpsPage('ops-ledger'),
    }),
    attentionCard({
      key: 'diffs',
      label: '差额异常',
      count: diffs,
      hint: diffs ? '账实不符，点击定位对账明细' : '账实一致，无需处理',
      tone: diffs ? 'bad' : 'ok',
      onClick: () => {
        const detail = document.getElementById('ops-recon-detail');
        if (detail) detail.scrollIntoView({ behavior: 'smooth', block: 'start' });
        else toast('对账明细尚未加载，请先读取对账。', 'err');
      },
    }),
  );
  return wrap;
}
