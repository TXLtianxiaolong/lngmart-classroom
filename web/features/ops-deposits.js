import { element } from '../ui.js';
import {
  errorMessage,
  formatDateTime,
  formatYuan,
  parseMoneyInput,
  tradeApi,
} from '../trading-common.js';
import {
  actionButton,
  badge,
  card,
  confirmAction,
  depositBadge,
  emptyBlock,
  errorBlock,
  field,
  input,
  loadingBlock,
  notice,
  select,
  setNotice,
  stat,
  withBusy,
} from './trading-ui.js';

// Shown once after a successful deposit action re-reads the page through loadPage().
let flash = null;

function cell(label, value) {
  const node = element('div');
  node.append(element('span', label), element('b', value ?? '—'));
  return node;
}

function validateReason(value, max, label = '原因') {
  const text = String(value ?? '').trim();
  if (text.length < 1) return `请填写${label}（1–${max} 字）。`;
  if (text.length > max) return `${label}不能超过 ${max} 字。`;
  return null;
}

function accountStatusBadge(status) {
  if (status === 'ACTIVE') return badge('账户正常', 'success');
  if (status === 'SUSPENDED') return badge('已暂停', 'danger');
  if (status === 'DISABLED') return badge('已停用', 'muted');
  return badge('账户状态待核对', 'muted');
}

function sortRecords(records) {
  return [...records].sort((a, b) => {
    const ta = Date.parse(a?.registeredAt ?? '') || 0;
    const tb = Date.parse(b?.registeredAt ?? '') || 0;
    if (ta !== tb) return tb - ta;
    return String(b?.id ?? '').localeCompare(String(a?.id ?? ''), undefined, { numeric: true });
  });
}

function registerCard(accounts, env) {
  const { signal, reload } = env;
  const eligible = accounts.filter((account) => account?.status === 'ACTIVE');
  const c = card({
    title: '到账登记',
    subtitle:
      '登记买家企业的线下实际到账：到账只增加账户总余额，不产生冻结、不自动下单、不扣款。同一付款单号同一时刻最多 1 条有效到账记录；相同内容重复提交不会重复入账。',
    icon: 'deposit',
  });
  if (!eligible.length) {
    c.body.append(
      notice(
        'warn',
        '暂无可登记到账的买家企业账户（需账户已开立且状态正常）。请先确认买家账户状态。',
      ),
    );
  }
  const form = element('form', undefined, 'trade-stack-sm');
  form.noValidate = true;
  const grid = element('div', undefined, 'trade-form-grid');
  const buyerSelect = select({
    name: 'buyerId',
    options: eligible.map((account) => ({
      label: `${account.buyerName || account.buyerId}（可用 ${formatYuan(account.availableFen)} 元）`,
      value: account.buyerId ?? account.id,
    })),
    placeholder: eligible.length ? '请选择买家企业' : '暂无可登记账户',
    disabled: !eligible.length,
  });
  const paymentInput = input({ name: 'paymentNo', placeholder: '如 PAY-001', maxlength: 64 });
  const amountInput = input({
    name: 'amountYuan',
    type: 'text',
    placeholder: '如 80000.00',
    maxlength: 16,
  });
  amountInput.inputMode = 'decimal';
  amountInput.autocomplete = 'off';
  grid.append(
    field('买家企业', buyerSelect, { hint: '仅展示已存在且状态正常的买家账户' }),
    field('付款单号', paymentInput, { hint: '去除首尾空格后 1–64 个字符，不含控制字符' }),
    field('到账金额（元）', amountInput, { hint: '大于 0，最多 2 位小数' }),
  );
  const feedback = notice('info', '');
  feedback.hidden = true;
  const submit = actionButton('登记到账', {
    kind: 'primary',
    type: 'submit',
    disabled: !eligible.length,
  });
  const actions = element('div', undefined, 'trade-actions');
  actions.append(submit);
  form.append(grid, actions, feedback);
  c.body.append(form);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    setNotice(feedback, 'info', '');
    let values;
    try {
      const buyerId = buyerSelect.value;
      if (!buyerId) throw new Error('请选择买家企业。');
      const paymentNo = paymentInput.value.trim();
      if (paymentNo.length < 1 || paymentNo.length > 64) {
        throw new Error('付款单号去除首尾空格后应为 1–64 个字符。');
      }
      // eslint-disable-next-line no-control-regex
      if (/[\u0000-\u001f\u007f]/.test(paymentNo)) throw new Error('付款单号不能包含控制字符。');
      const amountText = amountInput.value.trim();
      let amountFen;
      try {
        amountFen = parseMoneyInput(amountText, '到账金额');
      } catch (error) {
        throw new Error(error.message);
      }
      if (amountFen <= 0) throw new Error('到账金额应大于 0 元。');
      values = { buyerId, paymentNo, amountYuan: amountText, amountFen };
    } catch (error) {
      setNotice(feedback, 'error', error.message);
      return;
    }
    const buyer = eligible.find((account) => (account.buyerId ?? account.id) === values.buyerId);
    const buyerLabel = buyer?.buyerName || values.buyerId;
    await withBusy(
      submit,
      async () => {
        try {
          const result = await tradeApi('ops', '/api/deposits', {
            method: 'POST',
            body: {
              buyerId: values.buyerId,
              paymentNo: values.paymentNo,
              amountYuan: values.amountYuan,
            },
            signal,
          });
          const duplicate = result?.duplicate === true || result?.record?.duplicate === true;
          if (duplicate) {
            flash = {
              kind: 'warn',
              message: `付款单号 ${values.paymentNo} 已有相同内容（买家与金额一致）的有效到账记录，本次未重复入账，账户余额保持不变。`,
            };
          } else {
            flash = {
              kind: 'success',
              message: `到账已登记：付款单号 ${values.paymentNo}，${formatYuan(values.amountFen)} 元已计入 ${buyerLabel} 的账户总余额。`,
            };
          }
          reload();
        } catch (error) {
          if (error?.name === 'AbortError') return;
          setNotice(feedback, 'error', errorMessage(error));
        }
      },
      '正在登记…',
    );
  });
  return c.node;
}

function accountsCard(accounts) {
  const c = card({
    title: '买家账户余额',
    subtitle: '总余额、冻结金额与可用余额以服务端读回为准（可用余额 = 总余额 − 冻结金额）。',
    icon: 'wallet',
  });
  if (!accounts.length) {
    c.body.append(
      emptyBlock('暂无买家账户', '当前没有可展示的买家账户，请先确认课堂数据中的买家账户。'),
    );
    return c.node;
  }
  const list = element('div', undefined, 'trade-quote-list');
  for (const account of accounts) {
    const item = element('article', undefined, 'trade-quote-card');
    const head = element('div', undefined, 'trade-quote-head');
    const nameWrap = element('div');
    nameWrap.append(
      element('h3', account.buyerName || account.buyerId || '买家企业'),
      element('div', '账户编号 ' + (account.id ?? '—'), 'trade-small'),
    );
    head.append(nameWrap, accountStatusBadge(account.status));
    item.append(head);
    const grid = element('div', undefined, 'trade-row-grid');
    grid.append(
      cell('总余额（元）', formatYuan(account.totalFen)),
      cell('冻结金额（元）', formatYuan(account.reservedFen)),
      cell('可用余额（元）', formatYuan(account.availableFen)),
    );
    item.append(grid);
    list.append(item);
  }
  c.body.append(list);
  return c.node;
}

function depositRecordCard(record, env) {
  const { signal, reload } = env;
  const paymentNo = record.paymentNo ?? '—';
  const amountText = formatYuan(record.amountFen);
  const node = element('article', undefined, 'trade-row-card');
  const feedback = notice('info', '');
  feedback.hidden = true;

  const head = element('header', undefined, 'trade-row-head');
  const title = element('div', undefined, 'trade-row-title');
  title.append(
    element('code', paymentNo, 'trade-code'),
    depositBadge(record.status),
    element('strong', amountText + ' 元'),
  );
  head.append(title);
  const actions = element('div', undefined, 'trade-card-actions');
  if (record.status === 'VALID') {
    const reverseButton = actionButton('冲正', { kind: 'danger-button' });
    reverseButton.addEventListener('click', async () => {
      const buyerLabel = record.buyerName || record.buyerId || '买家企业';
      const values = await confirmAction({
        title: `冲正到账 ${paymentNo}`,
        description: `将对 ${buyerLabel} 的到账 ${amountText} 元进行全额冲正：原记录标记为「已冲正」且不可撤销，账户总余额减少 ${amountText} 元。如原登记有误，可在冲正后使用同一付款单号重新登记正确到账。`,
        confirmLabel: '确认全额冲正',
        fields: [
          {
            name: 'reason',
            type: 'textarea',
            label: '冲正原因（必填，1–200 字）',
            placeholder: '如：金额录入错误',
            rows: 3,
            maxlength: 200,
          },
        ],
        validate: (inputValues) => validateReason(inputValues.reason, 200, '冲正原因'),
      });
      if (!values) return;
      setNotice(feedback, 'info', '');
      await withBusy(
        reverseButton,
        async () => {
          try {
            await tradeApi('ops', `/api/deposits/${encodeURIComponent(record.id)}/reverse`, {
              method: 'POST',
              body: { reason: values.reason.trim() },
              signal,
            });
            flash = {
              kind: 'success',
              message: `付款单号 ${paymentNo} 的到账 ${amountText} 元已全额冲正；如需更正，可使用同一付款单号重新登记。`,
            };
            reload();
          } catch (error) {
            if (error?.name === 'AbortError') return;
            setNotice(feedback, 'error', errorMessage(error));
            feedback.scrollIntoView?.({ block: 'nearest' });
          }
        },
        '正在冲正…',
      );
    });
    actions.append(reverseButton);
  }
  if (actions.childNodes.length) head.append(actions);
  node.append(head);

  const grid = element('div', undefined, 'trade-row-grid');
  grid.append(
    cell('买家企业', record.buyerName || record.buyerId || '—'),
    cell('到账金额（元）', amountText),
    cell(
      '状态',
      record.status === 'VALID' ? '有效' : record.status === 'REVERSED' ? '已冲正' : '状态待核对',
    ),
    cell('登记时间', formatDateTime(record.registeredAt)),
    cell('登记运营', record.registeredByName || record.registeredBy || '—'),
  );
  if (record.status === 'REVERSED' || record.reversedAt) {
    grid.append(
      cell('冲正时间', formatDateTime(record.reversedAt)),
      cell('冲正运营', record.reversedByName || record.reversedBy || '—'),
    );
  }
  node.append(grid);
  if (record.reverseReason) {
    node.append(element('p', '冲正原因：' + record.reverseReason, 'trade-note'));
  }
  node.append(feedback);
  return node;
}

function recordsCard(records, accounts, env) {
  const sorted = sortRecords(records);
  const c = card({
    title: '到账记录',
    subtitle:
      '按登记时间倒序展示；已冲正记录保留历史，不占有效名额，可按付款单号搜索查看 到账 → 冲正 → 重新登记 的完整记录。',
    icon: 'receipt',
  });

  const buyerMap = new Map();
  for (const account of accounts) {
    const id = account?.buyerId ?? account?.id;
    if (id) buyerMap.set(id, account.buyerName || String(id));
  }
  for (const record of sorted) {
    if (record?.buyerId && !buyerMap.has(record.buyerId)) {
      buyerMap.set(record.buyerId, record.buyerName || String(record.buyerId));
    }
  }

  const paymentInput = input({
    name: 'paymentNo',
    type: 'search',
    placeholder: '按付款单号搜索，如 PAY-001',
    maxlength: 64,
  });
  const buyerSelect = select({
    name: 'buyerId',
    options: [
      { label: '全部买家', value: '' },
      ...[...buyerMap.entries()].map(([value, label]) => ({ value, label })),
    ],
    value: '',
  });
  const resetButton = actionButton('重置');
  const keywordField = field('付款单号', paymentInput);
  keywordField.style.flex = '2 1 220px';
  const filterBar = element('form', undefined, 'trade-filters');
  filterBar.setAttribute('role', 'search');
  filterBar.append(keywordField, field('买家企业', buyerSelect), resetButton);
  c.body.append(filterBar);

  const countLine = element('p', undefined, 'trade-small');
  const emptyHost = element('div');
  const listHost = element('div', undefined, 'trade-list');
  c.body.append(countLine, emptyHost, listHost);

  function resetAll() {
    paymentInput.value = '';
    buyerSelect.value = '';
    apply();
  }

  function apply() {
    const keyword = paymentInput.value.trim().toLowerCase();
    const buyerId = buyerSelect.value;
    const matches = sorted.filter((record) => {
      if (buyerId && record.buyerId !== buyerId) return false;
      if (
        keyword &&
        !String(record.paymentNo ?? '')
          .toLowerCase()
          .includes(keyword)
      )
        return false;
      return true;
    });
    const filtered = Boolean(keyword || buyerId);
    countLine.textContent = filtered
      ? `筛选结果 ${matches.length} 条（全部 ${sorted.length} 条）`
      : `共 ${sorted.length} 条`;
    if (!matches.length) {
      listHost.replaceChildren();
      if (!sorted.length) {
        emptyHost.replaceChildren(
          emptyBlock(
            '暂无到账记录',
            '请先在上方为买家企业登记第一笔到账；登记成功后会在这里显示有效到账记录。',
          ),
        );
      } else {
        const empty = emptyBlock('没有匹配的到账记录', '请调整付款单号或买家企业筛选条件后重试。');
        empty.append(actionButton('重置筛选', { onClick: resetAll }));
        emptyHost.replaceChildren(empty);
      }
      return;
    }
    emptyHost.replaceChildren();
    listHost.replaceChildren(...matches.map((record) => depositRecordCard(record, env)));
  }

  filterBar.addEventListener('submit', (event) => {
    event.preventDefault();
    apply();
  });
  paymentInput.addEventListener('input', apply);
  buyerSelect.addEventListener('change', apply);
  resetButton.addEventListener('click', resetAll);
  apply();
  return c.node;
}

function renderDepositsPage({ records, accounts, env }) {
  const validTotal = records
    .filter((record) => record?.status === 'VALID')
    .reduce(
      (sum, record) => sum + (Number.isSafeInteger(record.amountFen) ? record.amountFen : 0),
      0,
    );
  const reversedTotal = records
    .filter((record) => record?.status === 'REVERSED')
    .reduce(
      (sum, record) => sum + (Number.isSafeInteger(record.amountFen) ? record.amountFen : 0),
      0,
    );

  const stats = element('div', undefined, 'trade-stats');
  stats.append(
    stat({
      label: '有效到账合计（元）',
      value: formatYuan(validTotal),
      hint: `有效到账记录 ${records.filter((record) => record?.status === 'VALID').length} 条`,
      accent: validTotal > 0,
    }),
    stat({
      label: '已冲正合计（元）',
      value: formatYuan(reversedTotal),
      hint: `已冲正记录 ${records.filter((record) => record?.status === 'REVERSED').length} 条，历史保留`,
    }),
    stat({
      label: '买家账户数',
      value: String(accounts.length),
      hint: '正常账户可用于登记到账',
    }),
  );

  const grid = element('div', undefined, 'trade-grid even');
  grid.append(registerCard(accounts, env), accountsCard(accounts));

  return [stats, grid, recordsCard(records, accounts, env)];
}

export function showOpsDeposits(_data, options, _record, context = {}) {
  const reload = context?.reload ?? (() => location.reload());
  const signal = options?.signal;
  const flashMessage = flash;
  flash = null;
  const root = element('div', undefined, 'trade-stack');
  if (flashMessage) root.prepend(notice(flashMessage.kind, flashMessage.message));
  const body = element('div', undefined, 'trade-stack');
  root.append(body);
  let seq = 0;

  async function load() {
    const current = ++seq;
    body.replaceChildren(loadingBlock('正在读取到账记录与账户余额…'));
    try {
      const payload = await tradeApi('ops', '/api/deposits', { signal });
      if (signal?.aborted || current !== seq) return;
      const records = Array.isArray(payload)
        ? payload
        : (payload?.records ?? payload?.deposits ?? []);
      const accounts = Array.isArray(payload?.accounts) ? payload.accounts : [];
      body.replaceChildren(...renderDepositsPage({ records, accounts, env: { signal, reload } }));
    } catch (error) {
      if (error?.name === 'AbortError' || signal?.aborted || current !== seq) return;
      body.replaceChildren(errorBlock(error, load));
    }
  }

  load();
  return [root];
}
