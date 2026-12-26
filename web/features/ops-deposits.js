import {
  button,
  choice,
  dataTable,
  element,
  formField,
  formatYuan,
  searchControls,
  setFieldError,
  showBalance,
  stateBadge,
} from '../ui.js';
import { icon } from '../icons.js';
import { dateLabel, directoryLink, moneyLabel } from './location-display.js';

const MAX_DEPOSIT_FEN = 100_000_000_000;
const EMPTY_DEPOSITS_MESSAGE = '暂未登记到账记录。点击「+ 登记到账」核对买家打款并入账。';

function parseDepositYuanToFen(raw) {
  const text = String(raw ?? '').trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(text)) return null;
  const [yuanPart, fenPart = ''] = text.split('.');
  const fen = BigInt(yuanPart) * 100n + BigInt(fenPart.padEnd(2, '0'));
  if (fen <= 0n || fen > BigInt(MAX_DEPOSIT_FEN)) return null;
  return Number(fen);
}

function normalizePaymentNo(raw) {
  const text = String(raw ?? '').trim();
  if (!/^\S{1,64}$/.test(text)) return null;
  for (const ch of text) {
    const code = ch.codePointAt(0);
    if (code < 0x20 || code === 0x7f) return null;
  }
  return text;
}

function depositRows(deposits) {
  return deposits.map((deposit) => ({
    paymentNo: deposit.paymentNo,
    buyerName: deposit.buyerName,
    amount: moneyLabel(deposit.amountFen),
    recordedByName: deposit.recordedByName || deposit.recordedBy,
    createdAt: dateLabel(deposit.createdAt),
  }));
}

async function fetchDeposits(requestOptions) {
  const response = await fetch('/api/deposits', requestOptions);
  const payload = await response.json().catch(() => null);
  if (requestOptions?.signal?.aborted) return null;
  if (!response.ok) {
    throw new Error(payload?.error?.message || '读取到账记录失败，请重试。');
  }
  return {
    deposits: Array.isArray(payload?.deposits) ? payload.deposits : [],
    writable: payload?.writable === true,
  };
}

async function fetchBootstrap(requestOptions) {
  const response = await fetch('/api/bootstrap', requestOptions);
  const payload = await response.json().catch(() => null);
  if (requestOptions?.signal?.aborted || !response.ok || !payload) return null;
  return {
    buyers: Array.isArray(payload.buyers) ? payload.buyers : [],
    accounts: Array.isArray(payload.accounts) ? payload.accounts : [],
  };
}

function mergeAccountSnapshot(accounts, updatedAccount) {
  if (!updatedAccount) return accounts;
  let replaced = false;
  const next = accounts.map((account) => {
    if (account.buyerId === updatedAccount.buyerId || account.id === updatedAccount.id) {
      replaced = true;
      return { ...account, ...updatedAccount };
    }
    return account;
  });
  return replaced ? next : [...next, updatedAccount];
}

function openDepositModal(buyers, accounts, requestOptions, { onRecorded } = {}) {
  const accountsByBuyer = new Map(accounts.map((account) => [account.buyerId, account]));
  const eligibleBuyers = buyers.filter(
    (buyer) => buyer.status === 'APPROVED' && accountsByBuyer.get(buyer.id)?.status === 'ACTIVE',
  );

  const modal = element('dialog', undefined, 'catalog-dialog deposit-dialog');
  modal.setAttribute('aria-labelledby', 'deposit-dialog-title');

  const header = element('header');
  const title = element('h2', '登记到账');
  title.id = 'deposit-dialog-title';
  title.prepend(icon('deposit', 21));
  const close = button('', 'button', 'catalog-close');
  close.setAttribute('aria-label', '关闭');
  close.append(icon('close'));
  header.append(title, close);

  modal.addEventListener('close', () => modal.remove(), { once: true });

  if (!eligibleBuyers.length) {
    const body = element('div', undefined, 'form-grid');
    body.append(
      element(
        'p',
        '当前没有已审核通过且资金账户正常的买家企业，请先前往「企业账户」核对企业准入与账户状态。',
        'catalog-notice full-field',
      ),
    );
    const footer = element('footer');
    const done = button('关闭');
    footer.append(done);
    for (const control of [close, done]) control.addEventListener('click', () => modal.close());
    modal.addEventListener('click', (event) => {
      if (event.target === modal) modal.close();
    });
    modal.append(header, body, footer);
    document.body.append(modal);
    modal.showModal();
    done.focus();
    return;
  }

  const form = element('form');
  form.noValidate = true;

  const buyerSelect = choice(
    eligibleBuyers.map((buyer) => {
      const account = accountsByBuyer.get(buyer.id);
      return {
        value: buyer.id,
        label: buyer.name + '（当前可用 ' + formatYuan(account.availableFen) + ' 元）',
      };
    }),
    '请选择买家企业',
    'buyerId',
  );
  buyerSelect.value = eligibleBuyers[0].id;

  const paymentNoInput = element('input');
  paymentNoInput.type = 'text';
  paymentNoInput.name = 'paymentNo';
  paymentNoInput.placeholder = '例如 PAY-20261226-001';
  paymentNoInput.maxLength = 64;
  paymentNoInput.autocomplete = 'off';
  paymentNoInput.required = true;

  const amountInput = element('input');
  amountInput.type = 'text';
  amountInput.inputMode = 'decimal';
  amountInput.name = 'amountYuan';
  amountInput.placeholder = '例如 100000 或 100000.50';
  amountInput.autocomplete = 'off';
  amountInput.required = true;

  const buyerField = formField('买家企业', buyerSelect);
  buyerField.classList.add('full-field');

  const panel = element('div', undefined, 'form-grid');
  panel.append(
    buyerField,
    formField('付款单号', paymentNoInput),
    formField('实际到账金额（元）', amountInput),
    element(
      'p',
      '同一付款单号仅入账一次；请核对买家打款回单中的付款单号与实际到账金额后再提交。',
      'form-hint full-field',
    ),
  );

  const result = element('p', undefined, 'form-result');
  result.setAttribute('role', 'status');

  const actions = element('footer');
  const cancelButton = button('取消');
  const submitButton = button('确认登记', 'submit', 'button primary');
  actions.append(cancelButton, submitButton);

  form.append(panel, result, actions);
  modal.append(header, form);

  let submitting = false;

  for (const control of [cancelButton, close]) {
    control.addEventListener('click', () => {
      if (!submitting) modal.close();
    });
  }
  modal.addEventListener('click', (event) => {
    if (event.target === modal && !submitting) modal.close();
  });
  modal.addEventListener('cancel', (event) => {
    if (submitting) event.preventDefault();
  });

  for (const field of [buyerSelect, paymentNoInput, amountInput]) {
    field.addEventListener('input', () => setFieldError(field));
    field.addEventListener('change', () => setFieldError(field));
  }

  function setResult(kind, message) {
    result.dataset.kind = kind;
    result.textContent = message;
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submitting) return;

    for (const field of [buyerSelect, paymentNoInput, amountInput]) {
      setFieldError(field);
    }

    const errors = [];
    const buyerId = buyerSelect.value.trim();
    if (!buyerId || !eligibleBuyers.some((buyer) => buyer.id === buyerId)) {
      errors.push({ field: buyerSelect, message: '请选择已审核通过且账户正常的买家企业。' });
    }

    const paymentNo = normalizePaymentNo(paymentNoInput.value);
    if (!paymentNo) {
      errors.push({
        field: paymentNoInput,
        message: '付款单号应为 1 至 64 位且不含空白字符（例如 PAY-20261226-001）。',
      });
    }

    const amountFen = parseDepositYuanToFen(amountInput.value);
    if (amountFen === null) {
      errors.push({
        field: amountInput,
        message: '实际到账金额请填写大于 0 且最多两位小数的金额（元，单笔不超过 10 亿元）。',
      });
    }

    if (errors.length) {
      for (const item of errors) setFieldError(item.field, item.message);
      setResult('error', errors[0].message);
      errors[0].field.focus();
      return;
    }

    submitting = true;
    submitButton.disabled = true;
    cancelButton.disabled = true;
    close.disabled = true;
    submitButton.textContent = '正在登记…';
    delete result.dataset.kind;
    result.textContent = '';

    try {
      const response = await fetch('/api/deposits', {
        method: 'POST',
        headers: {
          ...requestOptions?.headers,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          buyerId,
          paymentNo,
          amountFen,
        }),
        signal: requestOptions?.signal,
      });
      const payload = await response.json().catch(() => null);
      if (requestOptions?.signal?.aborted) return;
      if (!response.ok) {
        throw new Error(payload?.error?.message || '登记到账失败，请核对输入后重试。');
      }

      modal.close();
      await onRecorded?.(payload);
    } catch (error) {
      if (requestOptions?.signal?.aborted) return;
      const message =
        error instanceof TypeError ? '无法连接课堂服务，请确认服务正在运行后重试。' : error.message;
      setResult('error', message);
    } finally {
      submitting = false;
      submitButton.disabled = false;
      cancelButton.disabled = false;
      close.disabled = false;
      submitButton.textContent = '确认登记';
    }
  });

  document.body.append(modal);
  modal.showModal();
  paymentNoInput.focus();
}

export async function showOpsDeposits(data, requestOptions) {
  const initial = await fetchDeposits(requestOptions);
  if (!initial) return [];

  let currentDeposits = initial.deposits;
  let currentBuyers = Array.isArray(data.buyers) ? data.buyers : [];
  let currentAccounts = Array.isArray(data.accounts) ? data.accounts : [];
  let activeBuyerId = null;
  const writable = initial.writable;

  const summary = element('section', undefined, 'balance-overview');
  summary.setAttribute('aria-label', '买家账户余额');

  function refreshBalance(accounts = currentAccounts, preferredBuyerId = activeBuyerId) {
    currentAccounts = Array.isArray(accounts) ? accounts : [];
    const accountsByBuyer = new Map(currentAccounts.map((account) => [account.buyerId, account]));
    const buyersById = new Map(currentBuyers.map((buyer) => [buyer.id, buyer]));

    let targetBuyerId = null;
    if (preferredBuyerId && accountsByBuyer.has(preferredBuyerId)) {
      targetBuyerId = preferredBuyerId;
    } else {
      const primaryBuyer =
        currentBuyers.find(
          (buyer) =>
            buyer.status === 'APPROVED' && accountsByBuyer.get(buyer.id)?.status === 'ACTIVE',
        ) ?? currentBuyers.find((buyer) => accountsByBuyer.has(buyer.id));
      targetBuyerId = primaryBuyer?.id ?? currentAccounts[0]?.buyerId ?? null;
    }

    const account = targetBuyerId ? accountsByBuyer.get(targetBuyerId) : null;
    if (!account) {
      summary.replaceChildren();
      summary.hidden = true;
      return;
    }

    activeBuyerId = account.buyerId;
    summary.hidden = false;
    const buyerName = buyersById.get(account.buyerId)?.name || account.buyerName || '买家企业';
    showBalance(summary, buyerName, stateBadge(account.status, 'ACTIVE', '正常'), {
      total: formatYuan(account.totalFen),
      reserved: formatYuan(account.reservedFen),
      available: formatYuan(account.availableFen),
    });
    summary
      .querySelector('.balance-heading')
      ?.append(directoryLink('ops-accounts', null, '查看企业账户明细'));
  }

  refreshBalance(currentAccounts);

  const { filter, input } = searchControls('搜索付款单号或买家企业');
  const { panel: listPanel, update } = dataTable({
    label: '已登记到账列表',
    className: 'deposit-list-panel',
    columns: [
      { key: 'paymentNo', label: '付款单号', className: 'code-column' },
      { key: 'buyerName', label: '买家企业' },
      { key: 'amount', label: '实际到账金额（元）', amount: true },
      { key: 'recordedByName', label: '经办人' },
      { key: 'createdAt', label: '登记时间', className: 'date-column' },
    ],
    rows: depositRows(currentDeposits),
    emptyMessage: EMPTY_DEPOSITS_MESSAGE,
  });

  function applySearch() {
    const query = input.value.trim().toLocaleLowerCase('zh-CN');
    const matches = currentDeposits.filter((item) =>
      [item.paymentNo, item.buyerName]
        .filter(Boolean)
        .join(' ')
        .toLocaleLowerCase('zh-CN')
        .includes(query),
    );
    update(
      depositRows(matches),
      query ? '未找到匹配的到账记录，请调整搜索条件。' : EMPTY_DEPOSITS_MESSAGE,
    );
  }

  filter.addEventListener('submit', (event) => {
    event.preventDefault();
    applySearch();
  });
  filter.addEventListener('reset', (event) => {
    event.preventDefault();
    input.value = '';
    applySearch();
  });

  const statusBanner = element('p', undefined, 'form-result');
  statusBanner.setAttribute('role', 'status');
  statusBanner.style.margin = '0 0 14px';

  async function onRecorded(result) {
    const buyersById = new Map(currentBuyers.map((buyer) => [buyer.id, buyer]));
    const deposit = result?.deposit;
    const account = result?.account;
    const buyerName =
      account?.buyerName || deposit?.buyerName || buyersById.get(deposit?.buyerId)?.name || '买家';

    if (result?.duplicate === true) {
      statusBanner.dataset.kind = 'info';
      statusBanner.textContent =
        '付款单 ' +
        deposit.paymentNo +
        ' 已登记过（' +
        formatYuan(deposit.amountFen) +
        ' 元），账户余额未重复增加。';
    } else if (deposit && account) {
      statusBanner.dataset.kind = 'success';
      statusBanner.textContent =
        '已登记到账 ' +
        deposit.paymentNo +
        '（' +
        formatYuan(deposit.amountFen) +
        ' 元），' +
        buyerName +
        ' 可用余额已更新为 ' +
        formatYuan(account.availableFen) +
        ' 元。';
    }

    if (account) {
      refreshBalance(mergeAccountSnapshot(currentAccounts, account), account.buyerId);
    }

    const [depositsRefresh, bootstrapRefresh] = await Promise.allSettled([
      fetchDeposits(requestOptions),
      fetchBootstrap(requestOptions),
    ]);
    if (requestOptions?.signal?.aborted) return;

    if (depositsRefresh.status === 'fulfilled' && depositsRefresh.value) {
      currentDeposits = depositsRefresh.value.deposits;
      applySearch();
    } else if (deposit && !result?.duplicate) {
      if (!currentDeposits.some((item) => item.id === deposit.id)) {
        currentDeposits = [deposit, ...currentDeposits];
      }
      applySearch();
    }

    if (bootstrapRefresh.status === 'fulfilled' && bootstrapRefresh.value) {
      currentBuyers = bootstrapRefresh.value.buyers;
      refreshBalance(bootstrapRefresh.value.accounts, account?.buyerId ?? activeBuyerId);
    }
  }

  const toolbar = element('div', undefined, 'list-toolbar');
  const toolbarMain = element('div', undefined, 'page-heading-main');
  toolbarMain.append(element('h2', '到账记录'));
  if (!writable) {
    toolbarMain.append(element('span', '当前实例为只读模式，仅供查看', 'list-hint'));
  }
  const toolbarActions = element('div', undefined, 'page-heading-main');
  toolbarActions.append(filter);
  if (writable) {
    const createButton = button('登记到账', 'button', 'button primary compact catalog-action');
    createButton.prepend(icon('plus', 17));
    createButton.addEventListener('click', () =>
      openDepositModal(currentBuyers, currentAccounts, requestOptions, { onRecorded }),
    );
    toolbarActions.append(createButton);
  }
  toolbar.append(toolbarMain, toolbarActions);

  listPanel.prepend(toolbar, statusBanner);
  return [summary, listPanel];
}
