import { element } from '../ui.js';
import { LEDGER_TYPE_META, formatDateTime, formatYuan, tradeApi } from '../trading-common.js';
import {
  actionButton,
  card,
  depositBadge,
  emptyBlock,
  errorBlock,
  field,
  input,
  loadingBlock,
  notice,
  select,
  withBusy,
} from './trading-ui.js';
import {
  accountSummaryNode,
  fetchOpsOrderDetail,
  ledgerEntriesNode,
  opsOrderUrl,
  reconciliationSummaryNodes,
} from './ops-orders.js';

function cell(label, value) {
  const node = element('div');
  node.append(element('span', label), element('b', value ?? '—'));
  return node;
}

function sortDeposits(deposits) {
  return [...deposits].sort((a, b) => {
    const ta = Date.parse(a?.registeredAt ?? '') || 0;
    const tb = Date.parse(b?.registeredAt ?? '') || 0;
    if (ta !== tb) return tb - ta;
    return String(b?.id ?? '').localeCompare(String(a?.id ?? ''), undefined, { numeric: true });
  });
}

// Client-side guard that mirrors the server-side ledger filters.
function entryMatches(entry, f) {
  if (!entry) return false;
  if (f.type && entry.type !== f.type) return false;
  if (f.buyerId && entry.buyerId !== f.buyerId) return false;
  const reference = String(entry.reference ?? '');
  const orderRef = String(
    entry.orderNo ?? (['FREEZE', 'CHARGE', 'UNFREEZE'].includes(entry.type) ? reference : ''),
  );
  if (f.paymentNo && !reference.toUpperCase().includes(f.paymentNo.toUpperCase())) return false;
  if (
    f.orderNo &&
    !orderRef.toUpperCase().includes(f.orderNo.toUpperCase()) &&
    !reference.toUpperCase().includes(f.orderNo.toUpperCase())
  ) {
    return false;
  }
  return true;
}

function depositMatches(deposit, f) {
  if (!deposit) return false;
  if (f.buyerId && deposit.buyerId !== f.buyerId) return false;
  if (
    f.paymentNo &&
    !String(deposit.paymentNo ?? '')
      .toUpperCase()
      .includes(f.paymentNo.toUpperCase())
  ) {
    return false;
  }
  if (f.orderNo) return false;
  if (f.type === 'DEPOSIT') return deposit.status === 'VALID';
  if (f.type === 'REVERSAL') return deposit.status === 'REVERSED';
  if (f.type && f.type !== 'DEPOSIT' && f.type !== 'REVERSAL') return false;
  return true;
}

function depositHistoryCard(deposit) {
  const node = element('article', undefined, 'trade-row-card');
  const head = element('header', undefined, 'trade-row-head');
  const title = element('div', undefined, 'trade-row-title');
  title.append(
    element('code', deposit.paymentNo ?? '—', 'trade-code'),
    depositBadge(deposit.status),
    element('strong', formatYuan(deposit.amountFen) + ' 元'),
  );
  head.append(title);
  node.append(head);
  const grid = element('div', undefined, 'trade-row-grid');
  grid.append(
    cell('买家企业', deposit.buyerName || deposit.buyerId || '—'),
    cell('到账金额（元）', formatYuan(deposit.amountFen)),
    cell('登记时间', formatDateTime(deposit.registeredAt)),
    cell('登记运营', deposit.registeredByName || deposit.registeredBy || '—'),
  );
  if (deposit.status === 'REVERSED' || deposit.reversedAt) {
    grid.append(
      cell('冲正时间', formatDateTime(deposit.reversedAt)),
      cell('冲正运营', deposit.reversedByName || deposit.reversedBy || '—'),
    );
  }
  node.append(grid);
  if (deposit.reverseReason) {
    node.append(element('p', '冲正原因：' + deposit.reverseReason, 'trade-note'));
  }
  return node;
}

export function showOpsLedger(data, options) {
  const signal = options?.signal;
  const root = element('div', undefined, 'trade-stack');

  const filters = { type: '', paymentNo: '', orderNo: '', buyerId: '' };
  const buyers = new Map();
  if (Array.isArray(data?.buyers)) {
    for (const buyer of data.buyers) {
      if (buyer?.id) buyers.set(buyer.id, buyer.name || String(buyer.id));
    }
  }

  // ----- Filter card -----
  const filterCard = card({
    title: '流水查询',
    subtitle:
      '按流水类型、付款单号、订单号或买家查询资金流水（不筛选时读取全部）。付款单号可核对到账/冲正历史与当前有效到账金额；输入订单号或点击流水关联订单号可查看对账摘要并复算结算金额。',
    icon: 'search',
  });
  const filterForm = element('form', undefined, 'trade-filters');
  filterForm.setAttribute('role', 'search');
  const typeSelect = select({
    name: 'type',
    options: [
      { label: '全部类型', value: '' },
      ...Object.entries(LEDGER_TYPE_META).map(([value, meta]) => ({ value, label: meta.label })),
    ],
    value: '',
  });
  const paymentInput = input({
    name: 'paymentNo',
    type: 'search',
    placeholder: '付款单号，如 PAY-001',
    maxlength: 64,
  });
  const orderInput = input({
    name: 'orderNo',
    type: 'search',
    placeholder: '订单号（精确查看对账摘要）',
    maxlength: 64,
  });
  const buyerSelect = select({ name: 'buyerId', options: [], value: '' });
  function buyerOptions() {
    return [
      { label: '全部买家', value: '' },
      ...[...buyers.entries()].map(([value, label]) => ({ value, label })),
    ];
  }
  function syncBuyerOptions(entries, deposits) {
    let changed = false;
    for (const entry of entries) {
      const id = entry?.buyerId;
      if (id && !buyers.has(id)) {
        buyers.set(id, entry.buyerName || String(id));
        changed = true;
      }
    }
    for (const deposit of deposits) {
      const id = deposit?.buyerId;
      if (id && !buyers.has(id)) {
        buyers.set(id, deposit.buyerName || String(id));
        changed = true;
      }
    }
    if (!changed) return;
    const current = buyerSelect.value;
    buyerSelect.replaceChildren();
    for (const option of buyerOptions()) buyerSelect.add(new Option(option.label, option.value));
    buyerSelect.value = current;
    if (buyerSelect.selectedIndex < 0) buyerSelect.value = '';
  }
  for (const option of buyerOptions()) buyerSelect.add(new Option(option.label, option.value));
  const queryButton = actionButton('查询', { kind: 'primary', type: 'submit' });
  const resetButton = actionButton('重置');
  filterForm.append(
    field('流水类型', typeSelect),
    field('付款单号', paymentInput),
    field('订单号', orderInput),
    field('买家企业', buyerSelect),
    queryButton,
    resetButton,
  );
  filterCard.body.append(filterForm);
  root.append(filterCard.node);

  // ----- Order reconciliation panel (shown after querying/clicking an order number) -----
  const orderPanel = element('div', undefined, 'trade-stack');
  orderPanel.hidden = true;
  orderPanel.dataset.orderNo = '';
  root.append(orderPanel);

  // ----- Query results -----
  const results = element('div', undefined, 'trade-stack');
  root.append(results);

  let querySeq = 0;
  let orderDetailSeq = 0;

  function clearOrderPanel() {
    orderDetailSeq += 1;
    orderPanel.hidden = true;
    orderPanel.dataset.orderNo = '';
    orderPanel.replaceChildren();
  }

  async function openOrderSummary(orderNo, { scroll = true } = {}) {
    const target = String(orderNo ?? '').trim();
    if (!target) {
      clearOrderPanel();
      return;
    }
    const current = ++orderDetailSeq;
    orderPanel.hidden = false;
    orderPanel.dataset.orderNo = target;
    const closeButton = element('button', '收起', 'trade-link-button');
    closeButton.type = 'button';
    closeButton.addEventListener('click', clearOrderPanel);
    const link = element('a', '在订单兜底页查看 →', 'text-link');
    link.href = opsOrderUrl(target);
    const panel = card({
      title: '订单对账摘要',
      subtitle: `订单 ${target} · 含结算复算、买家账户余额与该订单流水；不含收货地址、人车信息、照片与逐条凭证。`,
      icon: 'order',
      actions: [closeButton, link],
    });
    panel.body.append(loadingBlock('正在读取订单对账摘要…'));
    orderPanel.replaceChildren(panel.node);
    if (scroll) orderPanel.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    try {
      const detail = await fetchOpsOrderDetail(target, { signal });
      if (signal?.aborted || current !== orderDetailSeq) return;
      const nodes = [...reconciliationSummaryNodes(detail.order)];
      nodes.push(element('hr', undefined, 'trade-divider'));
      nodes.push(element('p', '买家账户余额', 'trade-subheading'));
      nodes.push(accountSummaryNode(detail.account));
      nodes.push(element('p', '该订单资金流水', 'trade-subheading'));
      nodes.push(
        ledgerEntriesNode(detail.entries, {
          emptyTitle: '该订单暂无资金流水',
          emptyDescription: '未查询到与该订单关联的冻结、扣款或解冻流水。',
        }),
      );
      panel.body.replaceChildren(...nodes);
    } catch (error) {
      if (error?.name === 'AbortError' || signal?.aborted || current !== orderDetailSeq) return;
      if (error?.status === 404) {
        const empty = emptyBlock(
          '未找到该订单',
          `未查询到订单 ${target} 的对账摘要，请核对订单号后重试。`,
        );
        empty.append(
          actionButton('重试', { onClick: () => openOrderSummary(target, { scroll: false }) }),
        );
        panel.body.replaceChildren(empty);
      } else {
        panel.body.replaceChildren(
          errorBlock(error, () => openOrderSummary(target, { scroll: false })),
        );
      }
    }
  }

  function depositsSection(f, deposits) {
    const hasPaymentFilter = Boolean(f.paymentNo);
    if (!hasPaymentFilter && !deposits.length) return null;
    const title = hasPaymentFilter ? `付款单号对账：${f.paymentNo}` : '到账与冲正记录';
    const c = card({
      title,
      subtitle:
        '到账记录按登记时间倒序；已冲正记录保留历史、不占有效名额，同一付款单号可重新登记，当前有效到账至多 1 条。',
      icon: 'deposit',
    });
    if (!deposits.length) {
      c.body.append(
        emptyBlock(
          `未查找到付款单号「${f.paymentNo}」的到账记录`,
          '请核对付款单号是否正确；下方资金流水可能仍有其他匹配记录。',
        ),
      );
      return c.node;
    }
    const validOnes = deposits.filter((deposit) => deposit?.status === 'VALID');
    const validTotal = validOnes.reduce(
      (sum, deposit) => sum + (Number.isSafeInteger(deposit.amountFen) ? deposit.amountFen : 0),
      0,
    );
    const reversedCount = deposits.filter((deposit) => deposit?.status === 'REVERSED').length;
    let summaryText;
    if (hasPaymentFilter) {
      summaryText = validOnes.length
        ? `当前有效到账金额：${formatYuan(validTotal)} 元（有效到账记录 ${validOnes.length} 条${reversedCount ? `，另有已冲正记录 ${reversedCount} 条` : ''}）。`
        : '该付款单号当前无有效到账记录（已冲正且尚未重新登记），当前有效到账金额为 0.00 元；历史到账与冲正流水保留。';
    } else {
      summaryText = `匹配到 ${deposits.length} 条到账记录：有效 ${validOnes.length} 条，有效到账金额合计 ${formatYuan(validTotal)} 元，已冲正 ${reversedCount} 条。`;
    }
    c.body.append(notice(validOnes.length ? 'info' : 'warn', summaryText));
    const list = element('div', undefined, 'trade-list');
    for (const deposit of sortDeposits(deposits)) list.append(depositHistoryCard(deposit));
    c.body.append(list);
    return c.node;
  }

  function entriesSection(entries, f) {
    const filtered = Boolean(f.type || f.paymentNo || f.orderNo || f.buyerId);
    const c = card({
      title: '资金流水',
      subtitle: `按条件查询到 ${entries.length} 条流水；流水只追加，不可修改或删除。到账/冲正关联付款单号，冻结/扣款/解冻关联订单号。`,
      icon: 'receipt',
    });
    if (!entries.length) {
      const empty = emptyBlock(
        filtered ? '没有匹配的资金流水' : '暂无资金流水',
        filtered
          ? '请调整流水类型、付款单号、订单号或买家筛选条件后重试，或重置查看全部流水。'
          : '登记到账或买家下单后会在这里生成流水记录。',
      );
      if (filtered) empty.append(actionButton('重置筛选', { onClick: resetAll }));
      c.body.append(empty);
    } else {
      c.body.append(
        ledgerEntriesNode(entries, {
          onOpenOrder: (orderNo) => openOrderSummary(orderNo, { scroll: true }),
        }),
      );
    }
    return c.node;
  }

  function readFilters() {
    filters.type = typeSelect.value;
    filters.paymentNo = paymentInput.value.trim();
    filters.orderNo = orderInput.value.trim();
    filters.buyerId = buyerSelect.value;
    return { ...filters };
  }

  async function runQuery(f) {
    const current = ++querySeq;
    results.replaceChildren(loadingBlock('正在查询资金流水…'));
    const query = new URLSearchParams();
    if (f.type) query.set('type', f.type);
    if (f.paymentNo) query.set('paymentNo', f.paymentNo);
    if (f.orderNo) query.set('orderNo', f.orderNo);
    if (f.buyerId) query.set('buyerId', f.buyerId);
    const qs = query.toString();
    try {
      const payload = await tradeApi('ops', '/api/ledger' + (qs ? '?' + qs : ''), { signal });
      if (signal?.aborted || current !== querySeq) return;
      const entries = Array.isArray(payload) ? payload : (payload?.entries ?? []);
      const deposits = Array.isArray(payload)
        ? []
        : (payload?.deposits ?? payload?.depositRecords ?? []);
      syncBuyerOptions(entries, deposits);
      const matchedEntries = entries.filter((entry) => entryMatches(entry, f));
      const matchedDeposits = deposits.filter((deposit) => depositMatches(deposit, f));
      const nodes = [];
      const depositSection = depositsSection(f, matchedDeposits);
      if (depositSection) nodes.push(depositSection);
      nodes.push(entriesSection(matchedEntries, f));
      results.replaceChildren(...nodes);
      if (f.orderNo) openOrderSummary(f.orderNo, { scroll: false });
      else clearOrderPanel();
    } catch (error) {
      if (error?.name === 'AbortError' || signal?.aborted || current !== querySeq) return;
      clearOrderPanel();
      results.replaceChildren(errorBlock(error, () => runQuery(f)));
    }
  }

  function resetAll() {
    typeSelect.value = '';
    paymentInput.value = '';
    orderInput.value = '';
    buyerSelect.value = '';
    const next = readFilters();
    clearOrderPanel();
    withBusy(resetButton, () => runQuery(next), '正在查询…');
  }

  filterForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const next = readFilters();
    withBusy(queryButton, () => runQuery(next), '正在查询…');
  });
  resetButton.addEventListener('click', (event) => {
    event.preventDefault();
    resetAll();
  });

  runQuery(readFilters());
  return [root];
}
