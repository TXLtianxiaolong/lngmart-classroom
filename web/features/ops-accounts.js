// 任务 06 运营企业账户页（add-ops-console-trading 2.1–2.2，获批 A 版 UX 重做）：
// 顶部安心条（✓ 账实相符人话标题 + 小字上下文，公式术语下沉明细表）+
// 「需要关注」异常卡（停滞/争议/差额，点击直达处置）+ 重新对账（withLoading）+
// 账户三值表格 + 停用/恢复（理由弹窗、审计留痕）+ 对账明细表
// （I1/I2/I3 期望/实际/差额，不一致标红；流水重放核验；CSV 同源导出）。
// 停用口径：禁新单/新到账，存量订单可完结；冲正不受停用限制（服务端守卫执行）。
import {
  button,
  choice,
  dataTable,
  element,
  formField,
  formatYuan,
  searchableList,
  settlementBasisLabel,
  showBalance,
  stateBadge,
} from '../ui.js';
import { dateLabel } from './location-display.js';
import {
  bindAction,
  fieldPairs,
  formResult,
  notice,
  requestJson,
  sectionCard,
  yuanLabel,
} from './seller-shared.js';
import { ambient, entrance, toast, withLoading } from './living.js';
import {
  accountTrio,
  assuranceBar,
  attentionPanel,
  downloadLedgerCsv,
  ledgerBadge,
  opsStyles,
  reasonDialog,
} from './ops-shared.js';

function renderBalance(summary, rows) {
  summary.replaceChildren();
  const customer = rows.length === 1 ? rows[0] : null;
  summary.hidden = !customer?.account;
  if (summary.hidden) return;
  showBalance(
    summary,
    customer.name,
    stateBadge(customer.account.status, 'ACTIVE', '正常'),
    customer,
  );
}

function contractBadge(status) {
  if (!status) return '未签订';
  if (status === 'EXPIRED') return element('span', '已过期', 'badge');
  return stateBadge(status, 'ACTIVE', '生效中');
}

function passBadge(pass) {
  return pass
    ? element('span', '通过', 'badge positive')
    : element('span', '不一致', 'badge danger');
}

// 差额单元格：非 0 标红（服务端派生 differenceFen 只读展示）。
function diffCell(fen) {
  if (fen == null) return '—';
  const text = yuanLabel(fen);
  return fen === 0 ? text : element('span', text, 'ops-diff-bad');
}

function checkRow(label, expected, actual, difference, pass) {
  return {
    item: label,
    expected,
    actual,
    difference: diffCell(difference),
    result: passBadge(pass),
  };
}

function reconciliationPanel(reply, buyerName) {
  const { account, sums, checks, replay } = reply;
  const wrap = element('div', undefined, 'ops-stack');
  const heading = element('div', undefined, 'seller-detail-meta');
  heading.append(
    element('strong', buyerName),
    reply.pass
      ? element('span', '对账通过', 'badge positive')
      : element('span', '账实不一致', 'badge danger'),
  );
  wrap.append(heading, accountTrio(account));

  const checksTable = dataTable({
    label: '对账恒等式校验',
    className: 'related-table ops-check-table',
    columns: [
      { key: 'item', label: '校验项' },
      { key: 'expected', label: '期望值（元）', amount: true },
      { key: 'actual', label: '实际值（元）', amount: true },
      { key: 'difference', label: '差额（元）', amount: true },
      { key: 'result', label: '结果' },
    ],
    rows: [
      checkRow(
        'I1 总余额 = ΣDEPOSIT − ΣDEDUCT − ΣREVERSAL',
        yuanLabel(checks.I1.expectedFen),
        yuanLabel(checks.I1.actualFen),
        checks.I1.differenceFen,
        checks.I1.pass,
      ),
      checkRow(
        'I2 冻结 = ΣFREEZE − Σ释放（流水口径）',
        yuanLabel(checks.I2.expectedFen),
        yuanLabel(checks.I2.actualFen),
        checks.I2.differenceFen,
        checks.I2.pass,
      ),
      checkRow(
        'I2 冻结 = Σ在途订单冻结（订单口径）',
        yuanLabel(checks.I2.expectedFen),
        yuanLabel(checks.I2.inFlightFrozenFen),
        checks.I2.inFlightDifferenceFen,
        checks.I2.pass,
      ),
      checkRow(
        'I3 0 ≤ 冻结 ≤ 总余额',
        '0 ≤ 冻结 ≤ 总',
        '冻结 ' + yuanLabel(checks.I3.reservedFen) + ' / 总 ' + yuanLabel(checks.I3.totalFen),
        null,
        checks.I3.pass,
      ),
    ],
    emptyMessage: '暂无校验结果。',
  });
  wrap.append(checksTable.panel);

  const replayLine = element('div', undefined, 'ops-replay-summary');
  replayLine.append(
    element('strong', '流水重放：'),
    element('span', '总余额 ' + yuanLabel(replay.totalFen) + ' 元'),
    element('span', '冻结 ' + yuanLabel(replay.reservedFen) + ' 元'),
    element('span', '可用 ' + yuanLabel(replay.availableFen) + ' 元'),
    passBadge(replay.pass),
  );
  wrap.append(replayLine);

  const replayDetails = element('details', undefined, 'ops-details');
  replayDetails.append(
    element('summary', '流水重放明细（' + replay.entries.length + ' 条，逐条比对余额快照）'),
  );
  const replayTable = dataTable({
    label: '流水重放明细',
    className: 'related-table ops-check-table',
    columns: [
      { key: 'index', label: '序' },
      { key: 'type', label: '类型' },
      { key: 'amount', label: '金额（元）', amount: true },
      { key: 'snapshot', label: '快照总余额（元）', amount: true },
      { key: 'replayed', label: '重放总余额（元）', amount: true },
      { key: 'reserved', label: '重放冻结（元）', amount: true },
      { key: 'match', label: '快照比对' },
    ],
    rows: replay.entries.map((entry, index) => ({
      index: String(index + 1),
      type: ledgerBadge(entry.type),
      amount: yuanLabel(entry.amountFen),
      snapshot: yuanLabel(entry.balanceAfterFen),
      replayed: yuanLabel(entry.replayedBalanceAfterFen),
      reserved: yuanLabel(entry.replayedReservedFen),
      match: entry.balanceMatch
        ? element('span', '一致', 'badge positive')
        : element('span', '不一致', 'badge danger'),
    })),
    emptyMessage: '暂无流水可重放。',
  });
  replayDetails.append(replayTable.panel);
  wrap.append(replayDetails);

  const sumsDetails = element('details', undefined, 'ops-details');
  sumsDetails.append(element('summary', '恒等式求和明细（服务端派生，只读）'));
  sumsDetails.append(
    fieldPairs([
      ['ΣDEPOSIT（元）', yuanLabel(sums.depositFen)],
      ['ΣDEDUCT（元）', yuanLabel(sums.deductFen)],
      ['ΣREVERSAL（元）', yuanLabel(sums.reversalFen)],
      ['ΣFREEZE（元）', yuanLabel(sums.freezeFen)],
      ['ΣDEDUCT 释放（元）', yuanLabel(sums.deductReleasedFen)],
      ['ΣRELEASE（元）', yuanLabel(sums.releaseFen)],
      ['Σ在途订单冻结（元）', yuanLabel(sums.inFlightFrozenFen)],
    ]),
  );
  wrap.append(sumsDetails);
  return wrap;
}

const eventLabels = { DISABLE: '停用', ENABLE: '恢复', REVERSAL: '冲正' };

function eventsPanel(buyerName, events, replayed) {
  const card = sectionCard('账户事件（审计留痕） · ' + buyerName, 'clock');
  if (replayed) card.append(notice('账户已处于目标状态：返回当前结果，未重复写审计事件。', 'info'));
  const { panel } = dataTable({
    label: '账户事件',
    className: 'related-table',
    columns: [
      { key: 'action', label: '动作' },
      { key: 'reason', label: '理由' },
      { key: 'operator', label: '操作者' },
      { key: 'created', label: '时间' },
    ],
    rows: events.map((event) => ({
      action: eventLabels[event.action] ?? event.action,
      reason: event.reason ?? '—',
      operator: event.operatorId,
      created: dateLabel(event.createdAt),
    })),
    emptyMessage: '暂无账户事件。',
  });
  card.append(panel);
  return card;
}

export async function showOpsAccounts(data, options) {
  opsStyles();
  ambient();
  const root = element('div', undefined, 'seller-stack ops-stack');
  const summary = element('section', undefined, 'balance-overview');
  summary.setAttribute('aria-label', '账户余额');
  const listHost = element('div');
  const eventsHost = element('div');
  const feedbackHost = element('div');
  let accounts = data.accounts;

  // ---------- 安心条 + 「需要关注」异常卡（重要信息置顶稳定，不滚走） ----------

  const assuranceHost = element('div');
  assuranceHost.append(notice('正在重算对账恒等式与流水重放…', 'info'));
  const attentionHost = element('div');
  let latestReply = null;
  let stalledCount = null;
  let stalledHint;
  let disputedCount = null;

  function diffAnomalies(reply) {
    if (!reply) return null;
    const { checks, replay } = reply;
    return [checks.I1.pass, checks.I2.pass, checks.I3.pass, replay.pass].filter((ok) => !ok).length;
  }

  function renderAttention() {
    attentionHost.replaceChildren(
      attentionPanel({
        stalled: stalledCount,
        stalledHint,
        disputed: disputedCount,
        diffs: diffAnomalies(latestReply),
      }),
    );
  }

  async function loadAttention() {
    try {
      const [stalledReply, ordersReply] = await Promise.all([
        requestJson('/api/stalled-orders', options),
        requestJson('/api/orders', options),
      ]);
      stalledCount = stalledReply.orders.length;
      const buyerWait = stalledReply.orders.filter(
        (order) => order.status === 'PENDING_BUYER_CONFIRM',
      ).length;
      const sellerWait = stalledReply.orders.filter(
        (order) => order.status === 'PENDING_SELLER_CONFIRM',
      ).length;
      stalledHint = stalledCount
        ? '待买家确认 ' + buyerWait + ' · 待卖家确认 ' + sellerWait
        : undefined;
      disputedCount = ordersReply.orders.filter((order) => order.status === 'DISPUTED').length;
    } catch {
      stalledCount = null;
      disputedCount = null;
    }
    renderAttention();
  }

  const attentionHead = element('div', undefined, 'ops-pagehead');
  const attentionTitle = element('div');
  attentionTitle.append(
    element('h2', '需要关注'),
    element('p', '异常与停滞第一时间可见，点击直达处置', 'ops-pagehead-sub'),
  );
  const recheckButton = button('↻ 重新对账', 'button', 'button');
  recheckButton.addEventListener('click', (event) => {
    withLoading(
      recheckButton,
      async () => {
        const buyerId = reconSelect.value || accountBuyers[0]?.id;
        if (!buyerId) throw new Error('暂无可对账的买家企业。');
        reconSelect.value = buyerId;
        await Promise.all([loadReconciliation(buyerId), loadAttention()]);
        toast('对账已刷新，账实结论见顶部安心条。');
      },
      { label: '对账中…', event },
    ).catch((problem) => {
      reconError.textContent = problem.message;
    });
  });
  attentionHead.append(attentionTitle, recheckButton);
  renderAttention();

  function accountRows() {
    const accountsByBuyer = new Map(accounts.map((account) => [account.buyerId, account]));
    return data.buyers.map((buyer) => {
      const account = accountsByBuyer.get(buyer.id);
      const actions = element('span', undefined, 'seller-actions');
      if (account) {
        const disable = account.status === 'ACTIVE';
        const toggle = button(
          disable ? '停用' : '恢复',
          'button',
          'button compact' + (disable ? ' danger' : ''),
        );
        toggle.setAttribute('aria-label', (disable ? '停用' : '恢复') + buyer.name + ' 账户');
        toggle.addEventListener('click', () => openStatusDialog(buyer, account));
        const recon = button('对账', 'button', 'button compact');
        recon.setAttribute('aria-label', '读取 ' + buyer.name + ' 对账校验');
        recon.addEventListener('click', () => {
          reconSelect.value = buyer.id;
          loadReconciliation(buyer.id);
          reconCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
        });
        actions.append(toggle, recon);
      }
      return {
        account,
        name: buyer.name,
        review: stateBadge(buyer.status, 'APPROVED', '已审核'),
        contract: contractBadge(buyer.contractStatus),
        settlementBasis: buyer.contractStatus ? settlementBasisLabel(buyer.settlementBasis) : null,
        status: account ? stateBadge(account.status, 'ACTIVE', '正常') : '未开立',
        total: account ? formatYuan(account.totalFen) : null,
        reserved: account ? formatYuan(account.reservedFen) : null,
        available: account ? formatYuan(account.availableFen) : null,
        action: account ? actions : '—',
      };
    });
  }

  function renderList() {
    const list = searchableList({
      label: '买家企业与账户',
      title: '账户明细（三值：总余额 / 冻结 / 可用）',
      onResults: (rows) => renderBalance(summary, rows),
      persistFilters: true,
      columns: [
        { key: 'name', label: '买家企业' },
        { key: 'review', label: '企业审核' },
        { key: 'contract', label: '购销合同' },
        { key: 'settlementBasis', label: '结算方式' },
        { key: 'status', label: '账户状态' },
        { key: 'total', label: '总余额（元）', amount: true },
        { key: 'reserved', label: '冻结金额（元）', amount: true },
        { key: 'available', label: '可用余额（元）', amount: true },
        { key: 'action', label: '操作', className: 'action-column' },
      ],
      rows: accountRows(),
      placeholder: '搜索买家企业',
      searchValue: ({ name }) => name,
      emptyMessage: '当前暂无买家企业。',
    });
    listHost.replaceChildren(...list);
  }

  async function reloadAccounts() {
    accounts = (await requestJson('/api/accounts', options)).accounts;
    renderList();
  }

  // ---------- 停用/恢复：理由弹窗 + 审计事件展示 ----------

  function openStatusDialog(buyer, account) {
    const disable = account.status === 'ACTIVE';
    const body = element('div', undefined, 'ops-dialog-body');
    body.append(
      notice(
        disable
          ? '停用后：新下单与新到账被拒（409 ACCOUNT_DISABLED）；存量订单仍可完结，冲正不受限。'
          : '恢复后账户回到「正常」，可新下单与登记到账。',
        disable ? 'warning' : 'info',
      ),
      accountTrio(account),
    );
    reasonDialog({
      title: (disable ? '停用' : '恢复') + '账户 · ' + buyer.name,
      message: body,
      confirmLabel: disable ? '确认停用' : '确认恢复',
      danger: disable,
      submit: async (reason) => {
        const result = await requestJson(
          '/api/accounts/' + encodeURIComponent(account.id) + '/status',
          options,
          { method: 'POST', body: { status: disable ? 'DISABLED' : 'ENABLED', reason } },
        );
        await reloadAccounts();
        eventsHost.replaceChildren(eventsPanel(buyer.name, result.events, result.event == null));
        feedbackHost.replaceChildren(
          notice(
            (disable ? '账户已停用' : '账户已恢复') + '：' + buyer.name + '，理由已留痕。',
            'success',
          ),
        );
      },
    });
  }

  // ---------- 对账面板 ----------

  const accountBuyers = data.buyers.filter((buyer) => buyer.accountId);
  const reconSelect = choice(
    accountBuyers.map((buyer) => ({ value: buyer.id, label: buyer.name })),
    '请选择买家企业',
    'reconBuyer',
  );
  const reconHost = element('div');
  const reconError = formResult();
  const reconCard = sectionCard('对账明细（I1 / I2 / I3 期望 / 实际 / 差额 + 流水重放）', 'check');
  reconCard.id = 'ops-recon-detail';
  reconCard.classList.add('lv-lift');
  const reconControls = element('div', undefined, 'ops-filter-grid');
  reconControls.append(formField('买家企业', reconSelect));
  const reconActions = element('div', undefined, 'ops-filter-actions');
  const loadButton = button('读取对账', 'button', 'button primary');
  const exportButton = button('导出流水 CSV（与页面同源）', 'button');
  reconActions.append(loadButton, exportButton);
  reconCard.append(
    notice('课堂基准全流程完成后：三值全 0、I1/I2/I3 全部通过、流水重放等于账户三值。', 'info'),
    reconControls,
    reconActions,
    reconError,
    reconHost,
  );
  reconHost.append(notice('选择企业后读取对账校验；差额非 0 的项将标红。', 'info'));

  async function loadReconciliation(buyerId) {
    reconError.textContent = '';
    reconHost.replaceChildren(notice('正在重算对账恒等式与流水重放…', 'info'));
    try {
      const reply = await requestJson(
        '/api/reconciliation?buyerId=' + encodeURIComponent(buyerId),
        options,
      );
      const buyerName = data.buyers.find((buyer) => buyer.id === buyerId)?.name ?? buyerId;
      latestReply = reply;
      assuranceHost.replaceChildren(assuranceBar(reply, buyerName));
      renderAttention();
      reconHost.replaceChildren(reconciliationPanel(reply, buyerName));
    } catch (problem) {
      assuranceHost.replaceChildren(notice('对账读取失败：' + problem.message, 'error'));
      const retry = button('重试', 'button');
      retry.addEventListener('click', () => loadReconciliation(buyerId));
      reconHost.replaceChildren(notice(problem.message, 'error'), retry);
    }
  }

  bindAction(
    loadButton,
    '读取中…',
    async () => {
      if (!reconSelect.value) throw new Error('请先选择买家企业。');
      await loadReconciliation(reconSelect.value);
    },
    reconError,
  );
  bindAction(
    exportButton,
    '导出中…',
    async () => {
      if (!reconSelect.value) throw new Error('请先选择买家企业再导出 CSV。');
      await downloadLedgerCsv(reconSelect.value, options);
      feedbackHost.replaceChildren(notice('CSV 已导出：与页面流水查询同一数据源。', 'success'));
    },
    reconError,
  );

  renderList();
  root.append(
    assuranceHost,
    attentionHead,
    attentionHost,
    feedbackHost,
    summary,
    listHost,
    reconCard,
    eventsHost,
  );
  // 进入页面即自动对账（默认第一家开户企业），安心条无需先点击才出现。
  if (accountBuyers.length) {
    reconSelect.value = accountBuyers[0].id;
    await Promise.all([loadReconciliation(accountBuyers[0].id), loadAttention()]);
  }
  entrance([assuranceHost, attentionHead, attentionHost, summary, listHost, reconCard], {
    stagger: 70,
    delay: 60,
  });
  return [root];
}
