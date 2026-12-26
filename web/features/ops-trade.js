import { element, button, formField, dataTable, settlementBasisLabel } from '../ui.js';
import { api, money, tons, statusTag, evidencePanel } from '../trade.js';

const types = {
  DEPOSIT: '到账',
  RESERVE: '订单冻结',
  SUPPLEMENT: '补款锁定',
  RELEASE: '释放冻结',
  DEBIT: '结算扣款',
};

function row(...children) {
  const box = element('div', undefined, 'tr-row');
  box.append(...children);
  return box;
}

function notice() {
  const text = element('p', undefined, 'tr-feedback');
  text.setAttribute('role', 'status');
  text.setAttribute('aria-live', 'polite');
  text.dataset.kind = 'info';
  return text;
}

function accountCard(accounts, buyerId) {
  const card = element('section', undefined, 'tr-card');
  const account = accounts.find((item) => item.buyerId === buyerId);
  if (!account) {
    card.append(element('p', '暂未查询到该企业的账户。'));
    return card;
  }
  const grid = element('div', undefined, 'tr-grid');
  for (const [label, value] of [
    ['可用余额', account.availableFen],
    ['总余额', account.totalFen],
    ['冻结金额', account.reservedFen],
  ]) {
    const item = element('div');
    item.append(
      element('p', label + '（元）', 'tr-muted'),
      element('strong', value == null ? '—' : money(value), 'tr-price'),
    );
    grid.append(item);
  }
  card.append(grid);
  return card;
}

function parseFen(value) {
  if (!/^\d{1,14}(\.\d{1,2})?$/.test(value)) return null;
  const [whole, cents = ''] = value.split('.');
  const fen = Number(whole + cents.padEnd(2, '0'));
  return Number.isSafeInteger(fen) && fen > 0 ? fen : null;
}

export async function showDeposits(root, data) {
  const form = element('form', undefined, 'tr-card tr-deposit-form');
  const buyer = element('select');
  const order = element('select');
  const payment = element('input');
  const amount = element('input');
  const submit = button('登记到账', 'submit', 'button primary');
  const reload = button('刷新账户与缺口');
  const message = notice();
  const hint = element('p', undefined, 'tr-muted');
  const balance = element('div');
  const grid = element('div', undefined, 'tr-grid');
  const normalTab = button('普通到账', 'button', 'tr-mode');
  const dedicatedTab = button('订单专用补款', 'button', 'tr-mode');
  const modeTabs = element('div', undefined, 'tr-mode-tabs');
  modeTabs.setAttribute('role', 'group');
  modeTabs.setAttribute('aria-label', '到账用途');
  normalTab.setAttribute('aria-pressed', 'true');
  dedicatedTab.setAttribute('aria-pressed', 'false');
  modeTabs.append(normalTab, dedicatedTab);
  for (const item of data.buyers) buyer.add(new Option(item.name, item.id));
  if (!buyer.options.length) {
    root.replaceChildren(element('p', '暂无买家企业，请先核对企业资料。', 'tr-card'));
    return;
  }
  const buyerField = formField('买家企业', buyer, { name: 'buyerId', required: true });
  const orderField = formField('待补款订单', order, { name: 'orderNo' });
  orderField.classList.add('tr-order-purpose');
  grid.append(
    buyerField,
    orderField,
    formField('付款单号', payment, {
      name: 'paymentNo',
      required: true,
      autocomplete: 'off',
      spellcheck: false,
      placeholder: '例如 P001…',
    }),
    formField('实际到账金额（元）', amount, {
      name: 'amount',
      inputMode: 'decimal',
      required: true,
      autocomplete: 'off',
      spellcheck: false,
      placeholder: '例如 80000.00…',
    }),
  );
  form.append(element('h2', '核对收款记录'), modeTabs, grid, hint, row(submit, reload), message);
  root.replaceChildren(form, balance);

  let orders = [];
  let mode =
    new URLSearchParams(location.search).get('purpose') === 'dedicated' ? 'dedicated' : 'normal';
  let loading = false;
  function syncPurpose() {
    const url = new URL(location.href);
    if (mode === 'dedicated') url.searchParams.set('purpose', 'dedicated');
    else url.searchParams.delete('purpose');
    history.replaceState(history.state, '', url);
  }
  function updateHint() {
    const dedicated = mode === 'dedicated';
    orderField.hidden = !dedicated;
    normalTab.classList.toggle('is-active', !dedicated);
    dedicatedTab.classList.toggle('is-active', dedicated);
    normalTab.setAttribute('aria-pressed', String(!dedicated));
    dedicatedTab.setAttribute('aria-pressed', String(dedicated));
    dedicatedTab.textContent =
      '订单专用补款' + (orders.length ? ' · ' + orders.length + ' 单待补' : '');
    const selected = dedicated ? orders.find((item) => item.orderNo === order.value) : null;
    if (!dedicated) {
      hint.textContent = '普通到账直接增加企业可用余额，不锁定到具体订单。';
      submit.textContent = '登记到账';
      submit.disabled = loading;
      return;
    }
    submit.textContent = '登记专用补款';
    submit.disabled = loading || !selected;
    hint.textContent = selected
      ? '本笔款项只锁定给订单 ' +
        selected.orderNo +
        '，最多可补 ' +
        money(selected.shortfallFen) +
        ' 元；到账后由卖家再次确认结算。'
      : orders.length
        ? '请选择要补款的订单，系统会显示该订单当前的剩余缺口。'
        : '当前企业没有待补款订单，可切换到“普通到账”登记收款。';
  }

  function busy(value) {
    loading = value;
    for (const control of form.elements) control.disabled = value;
  }

  async function refresh(initial = false) {
    busy(true);
    const previous = order.value;
    const buyerId = buyer.value;
    balance.replaceChildren();
    hint.textContent = '正在核对账户与订单…';
    try {
      const [snapshot, list] = await Promise.all([
        initial ? data : api('ops', '/bootstrap'),
        api('ops', '/orders?buyerId=' + encodeURIComponent(buyerId)),
      ]);
      orders = list.filter(
        (item) =>
          item.buyerId === buyerId && item.status === 'AWAITING_FUNDS' && item.shortfallFen > 0,
      );
      order.replaceChildren(new Option('请选择待补款订单', ''));
      for (const item of orders)
        order.add(
          new Option(
            '订单 ' + item.orderNo + ' · 缺 ' + money(item.shortfallFen) + ' 元',
            item.orderNo,
          ),
        );
      if (orders.some((item) => item.orderNo === previous)) order.value = previous;
      else if (previous) amount.value = '';
      balance.replaceChildren(accountCard(snapshot.accounts, buyerId));
      busy(false);
      updateHint();
    } catch (error) {
      message.dataset.kind = 'error';
      hint.textContent = '读取账户或订单失败，请刷新重试。' + error.message;
      busy(false);
      updateHint();
    }
  }

  function switchMode(next) {
    if (loading || mode === next) return;
    mode = next;
    syncPurpose();
    message.textContent = '';
    updateHint();
  }
  normalTab.onclick = () => switchMode('normal');
  dedicatedTab.onclick = () => switchMode('dedicated');
  buyer.onchange = () => {
    payment.value = amount.value = message.textContent = '';
    order.replaceChildren();
    refresh();
  };
  order.onchange = () => {
    message.textContent = '';
    updateHint();
  };
  const clearError = () => {
    if (message.dataset.kind !== 'error') return;
    message.dataset.kind = 'info';
    message.textContent = '';
  };
  payment.oninput = clearError;
  amount.oninput = clearError;
  reload.onclick = () => refresh();

  form.onsubmit = async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    const amountFen = parseFen(amount.value.trim());
    const paymentNo = payment.value.trim();
    if (!paymentNo || !amountFen) {
      message.dataset.kind = 'error';
      message.textContent = '请填写付款单号及大于零的金额，金额最多保留两位小数。';
      (!paymentNo ? payment : amount).focus();
      return;
    }
    const selected =
      mode === 'dedicated' ? orders.find((item) => item.orderNo === order.value) : null;
    if (mode === 'dedicated' && !selected) {
      message.dataset.kind = 'error';
      message.textContent = '请选择待补款订单；当前企业没有待补款订单时可切换为普通到账。';
      order.focus();
      return;
    }
    const body = { buyerId: buyer.value, paymentNo, amountFen };
    if (selected) body.orderNo = selected.orderNo;
    busy(true);
    message.dataset.kind = 'info';
    message.textContent = '正在登记到账…';
    try {
      const result = await api('ops', '/deposits', body);
      const balances =
        '总额 ' +
        money(result.totalFen) +
        ' 元，冻结 ' +
        money(result.reservedFen) +
        ' 元，可用 ' +
        money(result.availableFen) +
        ' 元';
      message.dataset.kind = 'success';
      message.textContent = result.duplicate
        ? paymentNo + ' 已登记，未重复入账。当前余额：' + balances + '。'
        : paymentNo +
          ' 到账登记成功，实收 ' +
          money(result.amountFen) +
          ' 元。登记后余额：' +
          balances +
          '。';
      payment.value = amount.value = '';
      await refresh();
    } catch (error) {
      message.dataset.kind = 'error';
      message.textContent = error.message + ' 请核对原付款单号和资金流水后重试。';
      busy(false);
      updateHint();
    }
  };
  await refresh(true);
}

function settlementCard(order, entries) {
  const card = element('section', undefined, 'tr-card tr-settlement');
  const confirmed = ['PENDING_SELLER', 'AWAITING_FUNDS', 'COMPLETED'].includes(order.status);
  const header = row(element('h2', '结算明细 · ' + order.orderNo), statusTag(order.status));
  if (order.revision)
    header.append(
      element(
        'span',
        (confirmed ? '买家已确认版本 ' : '提交版本 ') + order.revision,
        'tr-tag tr-tag--neutral',
      ),
    );
  const print = button('打印对账单');
  print.classList.add('tr-print');
  print.onclick = () => window.print();
  header.append(print);
  card.append(
    header,
    element('p', order.buyerName + ' · ' + order.sourceName + ' → ' + order.addressName),
  );
  if (order.reason) card.append(element('p', order.reason));
  const weights = [
    ['实装', order.loadedKg],
    ['实卸', order.unloadedKg],
    ['结算量', order.status === 'CORRECTION_REQUIRED' ? null : order.settlementKg],
  ];
  card.append(
    element(
      'p',
      [
        settlementBasisLabel(order.settlementBasis),
        ...weights.map(([label, kg]) => label + (kg == null ? ' —' : ' ' + tons(kg) + ' 吨')),
      ].join(' · '),
      'tr-muted',
    ),
  );
  const price = order.deliveredFenPerTon;
  if (order.status !== 'CORRECTION_REQUIRED' && order.settlementKg != null && price != null) {
    const calculated = Number((BigInt(order.settlementKg) * BigInt(price) + 500n) / 1000n);
    card.append(
      element(
        'p',
        '复算：' +
          tons(order.settlementKg) +
          ' 吨 × ' +
          money(price) +
          ' 元/吨 = ' +
          money(calculated) +
          ' 元',
        'tr-price',
      ),
    );
    if (order.settlementFen != null)
      card.append(element('p', '订单结算金额 ' + money(order.settlementFen) + ' 元', 'tr-muted'));
    const debits = entries.filter((entry) => entry.type === 'DEBIT');
    if (order.status === 'COMPLETED') {
      const match =
        debits.length === 1 &&
        debits[0].amountFen === calculated &&
        order.settlementFen === calculated &&
        order.loadedKg === order.settlementKg;
      card.append(
        element(
          'strong',
          match
            ? '复算结果与装货净重、订单金额及实际扣款一致'
            : '请复核装货净重、订单金额与扣款流水',
          'tr-recon ' + (match ? 'tr-recon--ok' : 'tr-recon--fail'),
        ),
      );
    }
  }
  if (order.reservedFen != null)
    card.append(element('p', '本单当前冻结 ' + money(order.reservedFen) + ' 元', 'tr-muted'));
  if (order.history?.length || order.evidence?.length) card.append(evidencePanel('ops', order));
  return card;
}

export async function showLedger(root, data) {
  const form = element('form', undefined, 'tr-card tr-query');
  const kind = element('select');
  kind.add(new Option('付款单号', 'paymentNo'));
  kind.add(new Option('订单号', 'orderNo'));
  const input = element('input');
  const initialParams = new URLSearchParams(location.search);
  if (['paymentNo', 'orderNo'].includes(initialParams.get('kind')))
    kind.value = initialParams.get('kind');
  input.value = initialParams.get('q')?.trim() || '';
  const search = button('查询', 'submit', 'button primary');
  const clear = button('全部流水');
  const message = notice();
  const result = element('div', undefined, 'trade tr-ledger-result');
  result.tabIndex = -1;
  form.append(
    row(
      formField('查询方式', kind),
      formField('单号', input, {
        type: 'search',
        name: 'documentNo',
        placeholder: '输入付款单号或订单号…',
        autocomplete: 'off',
        autocapitalize: 'characters',
        spellcheck: false,
      }),
      search,
      clear,
    ),
    message,
  );
  root.replaceChildren(form, result);

  function byOrder(orderNo) {
    const control = button(orderNo);
    control.onclick = async () => {
      kind.value = 'orderNo';
      input.value = orderNo;
      await query();
      if (result.childElementCount) result.focus();
      else search.focus();
    };
    return control;
  }

  async function query(initial = false) {
    const value = input.value.trim();
    const key = kind.value;
    const suffix = value ? '?' + key + '=' + encodeURIComponent(value) : '';
    const url = new URL(location.href);
    if (value) {
      url.searchParams.set('kind', key);
      url.searchParams.set('q', value);
    } else {
      url.searchParams.delete('kind');
      url.searchParams.delete('q');
    }
    history.replaceState(history.state, '', url);
    result.replaceChildren();
    message.dataset.kind = 'info';
    message.textContent = '正在查询资金流水…';
    for (const control of form.elements) control.disabled = true;
    try {
      const [entries, snapshot] = await Promise.all([
        api('ops', '/ledger' + suffix),
        initial ? data : api('ops', '/bootstrap'),
      ]);
      message.textContent = entries.length ? '' : '未查到流水，请检查单号或先登记到账。';
      if (!entries.length) return;
      const statement = element('div', undefined, 'tr-statement');
      if (value && key === 'orderNo') {
        const order = await api('ops', '/settlements/' + encodeURIComponent(value));
        statement.append(settlementCard(order, entries));
      }
      if (value) statement.append(accountCard(snapshot.accounts, entries[0].buyerId));
      const { panel } = dataTable({
        label: '资金流水',
        className: 'tr-ledger',
        columns: [
          { key: 'createdAt', label: '记账时间' },
          { key: 'buyerName', label: '买家企业' },
          { key: 'type', label: '资金变动' },
          { key: 'amount', label: '金额（元）', amount: true },
          { key: 'paymentNo', label: '付款单号' },
          { key: 'orderNo', label: '订单号' },
        ],
        rows: entries.map((entry) => ({
          ...entry,
          createdAt: new Date(entry.createdAt).toLocaleString('zh-CN', {
            hour12: false,
            timeZone: 'Asia/Shanghai',
          }),
          type: types[entry.type] ?? entry.type,
          amount: element('span', money(entry.amountFen), 'tr-amount tr-amount--' + entry.type),
          orderNo: entry.orderNo ? byOrder(entry.orderNo) : null,
        })),
      });
      statement.append(panel);
      result.append(statement);
    } catch (error) {
      message.dataset.kind = 'error';
      message.textContent = error.message + ' 请重新查询。';
    } finally {
      for (const control of form.elements) control.disabled = false;
    }
  }
  form.onsubmit = (event) => {
    event.preventDefault();
    if (!search.disabled) query();
  };
  clear.onclick = () => {
    input.value = '';
    kind.value = 'paymentNo';
    query();
  };
  await query(true);
}
