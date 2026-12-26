// 任务 02 运营到账登记页（add-ops-console-trading 1.1–1.2）：
// 登记表单（金额元→整数分）+ 疑似重复警示确认流 + 冲正弹窗（理由必填、
// 展示原单金额与可用余额、不足错误文案）+ 按付款单号查回 + 最近登记列表（含冲正关联）。
// 最近登记从各企业流水（DEPOSIT/REVERSAL）同源读回，刷新后仍以 SQLite 为准。
// UX 重做（获批 A 版）：ambient 淡背景 + entrance 级联 + 卡片悬浮 + 成功 toast。
import { button, choice, dataTable, element, formField } from '../ui.js';
import { dateLabel } from './location-display.js';
import {
  bindAction,
  fenFromYuan,
  fieldPairs,
  formResult,
  notice,
  requestJson,
  sectionCard,
  sellerForm,
  showFormError,
  yuanLabel,
} from './seller-shared.js';
import { ambient, entrance, toast } from './living.js';
import { accountTrio, confirmAsync, ledgerTable, opsStyles, reasonDialog } from './ops-shared.js';

function textField(name, label, placeholder, options = {}) {
  const control = element('input');
  return formField(label, control, {
    name,
    required: true,
    placeholder,
    maxLength: 60,
    ...options,
  });
}

function depositPairs(deposit, buyerName) {
  return fieldPairs([
    ['付款单号', deposit.paymentRef],
    ['买家企业', buyerName ?? deposit.buyerId],
    ['到账金额（元）', yuanLabel(deposit.amountFen)],
    ['回单引用', deposit.receiptRef ?? '—'],
    ['备注', deposit.note ?? '—'],
    ['登记时间', dateLabel(deposit.createdAt)],
    ['冲正状态', deposit.reversedById ? '已冲正（原记录保留）' : '已入账'],
  ]);
}

function reversalPairs(reversal) {
  return fieldPairs([
    ['冲正金额（元）', yuanLabel(reversal.amountFen)],
    ['冲正理由', reversal.reason ?? '—'],
    ['冲正后总余额（元）', yuanLabel(reversal.balanceAfterFen)],
    ['冲正时间', dateLabel(reversal.createdAt)],
  ]);
}

export async function showOpsDeposits(data, options) {
  opsStyles();
  ambient();
  const root = element('div', undefined, 'seller-stack ops-stack');
  const buyersById = new Map(data.buyers.map((buyer) => [buyer.id, buyer]));
  const accountBuyers = data.buyers.filter((buyer) => buyer.accountId);

  const feedbackHost = element('div');
  const resultHost = element('div');
  const ledgerHost = element('div');

  function feedback(message, kind = 'success') {
    feedbackHost.replaceChildren(notice(message, kind));
  }

  // ---------- 最近登记列表（DEPOSIT 流水 + 冲正关联，同源读回） ----------

  const recent = dataTable({
    label: '最近到账登记',
    className: 'directory-panel ops-deposit-table',
    columns: [
      { key: 'paymentRef', label: '付款单号' },
      { key: 'buyer', label: '买家企业' },
      { key: 'amount', label: '到账金额（元）', amount: true },
      { key: 'note', label: '备注' },
      { key: 'created', label: '登记时间' },
      { key: 'state', label: '冲正状态' },
      { key: 'action', label: '操作', className: 'action-column' },
    ],
    rows: [],
    emptyMessage: '暂无到账登记。核对收款回单后在上方登记第一笔。',
  });

  async function reloadRecent() {
    const entries = [];
    for (const buyer of accountBuyers) {
      const reply = await requestJson(
        '/api/ledger?buyerId=' + encodeURIComponent(buyer.id),
        options,
      );
      entries.push(...reply.entries);
    }
    const reversals = new Map(
      entries.filter((entry) => entry.type === 'REVERSAL').map((entry) => [entry.id, entry]),
    );
    const deposits = entries
      .filter((entry) => entry.type === 'DEPOSIT')
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    recent.update(
      deposits.map((entry) => {
        const reversal = entry.reversedByLedgerId ? reversals.get(entry.reversedByLedgerId) : null;
        const state = element('span', undefined, 'seller-flags');
        state.append(
          reversal
            ? element('span', '已冲正', 'badge reversal')
            : element('span', '已入账', 'badge positive'),
        );
        if (reversal) state.append(element('span', dateLabel(reversal.createdAt), 'stall-label'));
        const actions = element('span', undefined, 'seller-actions');
        const detail = button('查回', 'button', 'button compact');
        detail.setAttribute('aria-label', '按单号查回 ' + entry.paymentRef);
        detail.addEventListener('click', () => lookupDeposit(entry.paymentRef));
        actions.append(detail);
        if (!reversal) {
          const reverse = button('冲正', 'button', 'button compact danger');
          reverse.setAttribute('aria-label', '冲正到账 ' + entry.paymentRef);
          bindAction(reverse, '读取中…', () => openReverse(entry.paymentRef), recentError);
          actions.append(reverse);
        }
        return {
          paymentRef: element('code', entry.paymentRef),
          buyer: buyersById.get(entry.buyerId)?.name ?? entry.buyerId,
          amount: yuanLabel(entry.amountFen),
          note: entry.note ?? '—',
          created: dateLabel(entry.createdAt),
          state,
          action: actions,
        };
      }),
    );
  }

  const recentCard = element('section', undefined, 'ops-stack');
  const recentError = formResult();
  recentCard.append(recent.panel, recentError);

  // ---------- 按付款单号查回 + 冲正入口 ----------

  const lookupInput = element('input');
  Object.assign(lookupInput, {
    name: 'lookupPaymentRef',
    required: true,
    placeholder: '如 PAY-20261226-001',
    maxLength: 60,
  });
  const lookupForm = element('form', undefined, 'ops-stack');
  lookupForm.noValidate = true;
  const lookupRow = element('div', undefined, 'ops-filter-grid');
  lookupRow.append(formField('付款单号', lookupInput));
  const lookupSubmit = button('按单号查回', 'submit', 'button primary');
  const lookupActions = element('div', undefined, 'ops-filter-actions');
  lookupActions.append(lookupSubmit);
  const lookupError = formResult();
  lookupForm.append(lookupRow, lookupActions, lookupError);
  lookupForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const value = lookupInput.value.trim();
    if (!value) {
      showFormError(lookupError, { message: '请填写付款单号后再查询。' });
      lookupInput.focus();
      return;
    }
    lookupError.textContent = '';
    runLookup(value);
  });

  async function runLookup(paymentRef) {
    resultHost.replaceChildren(notice('正在按单号查回到账记录…', 'info'));
    try {
      const reply = await requestJson(
        '/api/deposits?paymentRef=' + encodeURIComponent(paymentRef),
        options,
      );
      renderDepositResult(reply);
    } catch (problem) {
      const retry = button('重试', 'button');
      retry.addEventListener('click', () => runLookup(paymentRef));
      resultHost.replaceChildren(notice(problem.message, 'error'), retry);
    }
  }

  function lookupDeposit(paymentRef) {
    lookupInput.value = paymentRef;
    runLookup(paymentRef);
  }

  function renderDepositResult(reply, message) {
    const { deposit, reversal, account } = reply;
    const card = sectionCard('到账记录 · ' + deposit.paymentRef, 'deposit');
    if (message) card.append(notice(message, 'success'));
    card.append(
      depositPairs(deposit, buyersById.get(deposit.buyerId)?.name),
      element('h3', '登记后账户三值（元）', 'ops-subheading'),
      accountTrio(account),
    );
    if (reversal) {
      card.append(
        element('h3', '冲正记录（原流水保留可查）', 'ops-subheading'),
        reversalPairs(reversal),
      );
    }
    const actions = element('div', undefined, 'ops-filter-actions');
    const error = formResult();
    if (!deposit.reversedById) {
      const reverse = button('冲正该笔到账', 'button', 'button danger');
      bindAction(reverse, '读取中…', () => openReverse(deposit.paymentRef), error);
      actions.append(reverse);
    }
    const ledgerButton = button('查看该单流水（DEPOSIT/REVERSAL）', 'button');
    bindAction(
      ledgerButton,
      '读取中…',
      async () => {
        const replyLedger = await requestJson(
          '/api/ledger?paymentRef=' + encodeURIComponent(deposit.paymentRef),
          options,
        );
        ledgerHost.replaceChildren(
          ledgerTable(replyLedger.entries, {
            title: '付款单号 ' + deposit.paymentRef + ' 的流水',
            emptyMessage: '该单号暂无流水。',
          }),
        );
      },
      error,
    );
    actions.append(ledgerButton);
    card.append(actions, error);
    resultHost.replaceChildren(card);
  }

  // ---------- 冲正弹窗：理由必填 + 原单金额与可用余额 + 服务端错误文案 ----------

  async function openReverse(paymentRef) {
    const reply = await requestJson(
      '/api/deposits?paymentRef=' + encodeURIComponent(paymentRef),
      options,
    );
    const { deposit, account } = reply;
    if (deposit.reversedById) {
      feedback('该笔到账已冲正，不能重复冲正。', 'warning');
      return;
    }
    const body = element('div', undefined, 'ops-dialog-body');
    body.append(
      notice('冲正为等额反向：原到账与 DEPOSIT 流水保留，追加 REVERSAL 流水并复原余额。', 'info'),
      fieldPairs([
        ['付款单号', deposit.paymentRef],
        ['原单金额（元）', yuanLabel(deposit.amountFen)],
        ['当前可用余额（元）', yuanLabel(account.availableFen)],
      ]),
    );
    if (account.availableFen < deposit.amountFen)
      body.append(
        notice(
          '当前可用余额小于原单金额，冲正将被拒绝（已冻结或已扣款的资金不可冲正）。',
          'warning',
        ),
      );
    const ok = await reasonDialog({
      title: '冲正到账 · ' + deposit.paymentRef,
      message: body,
      confirmLabel: '确认冲正',
      danger: true,
      submit: async (reason) => {
        const result = await requestJson(
          '/api/deposits/' + encodeURIComponent(deposit.id) + '/reverse',
          options,
          { method: 'POST', body: { reason } },
        );
        renderDepositResult(result, '冲正完成：余额已复原，原流水与冲正流水均可查。');
        toast('冲正完成，余额已复原。');
        await reloadRecent();
      },
    });
    if (!ok) feedback('已取消冲正，未写入任何数据。', 'info');
  }

  // ---------- 登记表单（金额元→分；疑似重复警示确认流） ----------

  const registerCard = sectionCard('登记到账', 'deposit');
  registerCard.append(
    notice('核对收款回单后登记：总余额与可用余额同增，并写入 DEPOSIT 流水（含余额快照）。', 'info'),
  );
  const { form, grid } = sellerForm({
    submitLabel: '登记到账',
    busyLabel: '登记中…',
    onSubmit: async (values) => {
      const amountFen = fenFromYuan(values.amountYuan, 'amountYuan', '到账金额');
      const body = {
        buyerId: values.buyerId,
        paymentRef: values.paymentRef,
        amountFen,
        receiptRef: values.receiptRef || null,
        note: values.note || null,
      };
      const startedAt = new Date().toISOString();
      let result = await requestJson('/api/deposits', options, { method: 'POST', body });
      if (result.requiresConfirmation) {
        let confirmed = null;
        const suspected = result.suspectedDuplicate;
        const warnBody = element('div', undefined, 'ops-dialog-body');
        warnBody.append(
          notice(result.message, 'warning'),
          fieldPairs([
            ['本次付款单号', body.paymentRef],
            ['本次金额（元）', yuanLabel(amountFen)],
            ['疑似原单号', suspected?.paymentRef ?? '—'],
            ['原单登记时间', suspected ? dateLabel(suspected.createdAt) : '—'],
          ]),
          element('p', '确认是不同笔则继续入账；取消则不写入任何数据。'),
        );
        const ok = await confirmAsync({
          title: '疑似重复到账警示',
          message: warnBody,
          confirmLabel: '确认是不同笔，继续入账',
          action: async () => {
            confirmed = await requestJson('/api/deposits', options, {
              method: 'POST',
              body: { ...body, confirmDuplicate: true },
            });
          },
        });
        if (!ok) {
          feedback('已取消登记：疑似重复未确认，未写入任何数据。', 'info');
          return;
        }
        result = confirmed;
      }
      const replay = result.deposit.createdAt < startedAt;
      renderDepositResult(
        result,
        replay
          ? '该单号已登记（幂等重放）：返回原结果，未重复入账。'
          : '登记成功：总余额与可用余额同增，DEPOSIT 流水已写入。',
      );
      toast(replay ? '该单号已登记，返回原结果（幂等）。' : '登记成功，余额已同步。');
      lookupInput.value = result.deposit.paymentRef;
      form.reset();
      await reloadRecent();
    },
  });
  const buyerSelect = choice(
    accountBuyers.map((buyer) => ({ value: buyer.id, label: buyer.name })),
    '请选择买家企业',
    'buyerId',
  );
  const noteInput = element('textarea');
  grid.append(
    formField('买家企业', buyerSelect),
    textField('paymentRef', '付款单号', '如 PAY-20261226-001'),
    textField('amountYuan', '到账金额（元）', '如 80000', { inputMode: 'decimal', maxLength: 16 }),
    textField('receiptRef', '回单引用（选填）', '如 receipt-001', {
      required: false,
      maxLength: 120,
    }),
    formField('备注（选填）', noteInput, {
      name: 'note',
      rows: 2,
      maxLength: 200,
      placeholder: '核对说明等',
    }),
  );
  grid.lastChild.classList.add('full-field');
  registerCard.append(form);

  const lookupCard = sectionCard('按付款单号查回', 'search');
  lookupCard.append(lookupForm, resultHost, ledgerHost);

  for (const card of [registerCard, lookupCard, recentCard]) card.classList.add('lv-lift');
  root.append(feedbackHost, registerCard, lookupCard, recentCard);
  entrance([registerCard, lookupCard, recentCard], { stagger: 80, delay: 60 });
  try {
    await reloadRecent();
  } catch (problem) {
    const retry = button('重试读取最近登记', 'button');
    retry.addEventListener('click', () => {
      recentError.textContent = '';
      reloadRecent().catch((again) => showFormError(recentError, again));
    });
    recentCard.append(notice(problem.message, 'error'), retry);
  }
  return [root];
}
