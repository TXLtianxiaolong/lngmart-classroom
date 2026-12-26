import { button, dataTable, element, formatYuan } from '../ui.js';
import { tradeRequest } from './trade-client.js';
import { decimalUnits, timeFromBeijing } from './trade-values.js';
import {
  field,
  facts,
  message,
  quoteRows,
  resultLine,
  runAction,
  section,
  selectField,
} from './trade-ui.js';

export async function showSellerQuotes(data, options) {
  const { quotes } = await tradeRequest('/api/quotes', options);
  const panel = section(
    '发布本站出厂价',
    '选择本方启用货源地。买家按收货站线路查看含运费的到站价。',
  );
  const form = element('form', undefined, 'trade-form');
  const source = selectField(
    'sourceSiteId',
    '货源地',
    data.sourceSites.map((row) => [row.id, row.name]),
  );
  const price = field('factoryPriceYuanPerTon', '出厂价（元/吨）', {
    inputMode: 'decimal',
    placeholder: '最多两位小数',
  });
  const expiry = field('validUntil', '报价有效截止时间（北京时间）', { type: 'datetime-local' });
  const grid = element('div', undefined, 'form-grid');
  grid.append(source.node, price.node, expiry.node);
  const result = resultLine();
  const submit = button('发布报价', 'submit', 'button primary');
  submit.disabled = !data.sourceSites.length;
  const actions = element('div', undefined, 'form-actions');
  actions.append(submit);
  form.append(grid, actions, result);
  panel.append(form);
  const table = dataTable({
    label: '本方报价',
    columns: [
      { key: 'source', label: '货源地' },
      { key: 'factory', label: '出厂价', amount: true },
      { key: 'until', label: '有效截止时间' },
      { key: 'status', label: '状态' },
    ],
    rows: quoteRows(quotes),
    emptyMessage: '暂无报价。选择货源地并发布第一条出厂价。',
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    runAction(submit, result, async () => {
      decimalUnits(price.input.value, 2);
      await tradeRequest('/api/quotes', options, {
        method: 'POST',
        body: {
          sourceSiteId: source.input.value,
          factoryPriceYuanPerTon: price.input.value,
          validUntil: timeFromBeijing(expiry.input.value),
        },
      });
      const current = await tradeRequest('/api/quotes', options);
      table.update(quoteRows(current.quotes));
      message(result, '报价已发布，列表已读取最新结果。');
    });
  });
  return [panel, table.panel];
}

export async function showDeposits(data, options) {
  const panel = section(
    '登记实际到账',
    '买家线下打款后，运营先核对收款记录，再按付款单号登记。相同付款单只入账一次。',
  );
  const form = element('form', undefined, 'trade-form');
  const buyer = selectField(
    'buyerId',
    '买家企业',
    data.buyers.map((row) => [row.id, row.name]),
  );
  const reference = field('paymentReference', '付款单号', { maxLength: 100, autoComplete: 'off' });
  const amount = field('amountYuan', '实际到账金额（元）', {
    inputMode: 'decimal',
    placeholder: '最多两位小数',
  });
  const grid = element('div', undefined, 'form-grid');
  grid.append(buyer.node, reference.node, amount.node);
  const result = resultLine();
  const receipt = element('div', undefined, 'trade-receipt');
  const submit = button('确认已核实并登记', 'submit', 'button primary');
  const actions = element('div', undefined, 'form-actions');
  actions.append(submit);
  form.append(grid, actions, result, receipt);
  panel.append(form);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    runAction(submit, result, async () => {
      receipt.replaceChildren();
      decimalUnits(amount.input.value, 2, { positive: true });
      const payload = await tradeRequest('/api/deposits', options, {
        method: 'POST',
        body: {
          buyerId: buyer.input.value,
          paymentReference: reference.input.value.trim(),
          amountYuan: amount.input.value,
        },
      });
      const account = payload.account;
      receipt.replaceChildren(
        facts([
          ['付款单号', payload.deposit.paymentReference],
          ['总余额（元）', formatYuan(account.totalFen)],
          ['冻结金额（元）', formatYuan(account.reservedFen)],
          ['可用余额（元）', formatYuan(account.availableFen)],
        ]),
      );
      message(
        result,
        payload.repeated
          ? '登记结果已读取。该付款单已登记，未重复入账。'
          : '登记结果已读取。首次登记成功，可前往资金流水核对。到账不会自动结算订单。',
      );
    });
  });
  return [panel];
}

export async function showLedger(data, options) {
  const panel = section(
    '按业务单据核对资金',
    '到账、冻结和扣款金额均为元。可用余额等于总余额减冻结金额，查询不会改变资金。',
  );
  const form = element('form', undefined, 'trade-form');
  const params = new URLSearchParams(location.search);
  const reference = field('paymentReference', '付款单号', {
    value: params.get('paymentReference') ?? '',
    required: false,
  });
  const number = field('orderNumber', '订单号', {
    value: params.get('orderNumber') ?? '',
    required: false,
  });
  const buyer = selectField(
    'buyerId',
    '买家企业',
    data.buyers.map((row) => [row.id, row.name]),
    { value: params.get('buyerId') ?? '', prompt: '全部企业', required: false },
  );
  const grid = element('div', undefined, 'form-grid');
  grid.append(reference.node, number.node, buyer.node);
  const submit = button('查询资金流水', 'submit', 'button primary');
  const reset = button('清除条件');
  const actions = element('div', undefined, 'form-actions');
  actions.append(submit, reset);
  const result = resultLine();
  form.append(grid, actions, result);
  panel.append(form);
  const table = dataTable({
    label: '资金流水',
    columns: [
      { key: 'kind', label: '类型' },
      { key: 'reference', label: '业务单号' },
      { key: 'amount', label: '金额（元）', amount: true },
      { key: 'total', label: '操作后总余额（元）', amount: true },
      { key: 'reserved', label: '操作后冻结（元）', amount: true },
    ],
    rows: [],
    emptyMessage: '没有符合条件的资金流水。请核对付款单号、订单号或清除条件。',
  });
  const accountPanel = element('div', undefined, 'trade-account-list');
  panel.append(accountPanel);
  async function query() {
    const search = new URLSearchParams();
    for (const input of [reference.input, number.input, buyer.input])
      if (input.value.trim()) search.set(input.name, input.value.trim());
    table.update([], '正在读取资金流水…');
    accountPanel.replaceChildren();
    const { entries, accounts } = await tradeRequest('/api/ledger?' + search, options);
    table.update(
      entries.map((entry) => ({
        kind: { DEPOSIT: '到账', RESERVE: '冻结', DEBIT: '扣款' }[entry.type] ?? entry.type,
        reference: entry.paymentReference || entry.orderNumber,
        amount: formatYuan(entry.amountFen),
        total: formatYuan(entry.totalFen),
        reserved: formatYuan(entry.reservedFen),
      })),
    );
    accountPanel.replaceChildren(
      ...accounts.map((account) =>
        facts([
          ['买家企业', account.buyerName ?? account.buyerId],
          ['总余额（元）', formatYuan(account.totalFen)],
          ['冻结金额（元）', formatYuan(account.reservedFen)],
          ['可用余额（元）', formatYuan(account.availableFen)],
        ]),
      ),
    );
    const url = new URL(location.href);
    for (const name of ['paymentReference', 'orderNumber', 'buyerId'])
      url.searchParams.delete(name);
    for (const [name, value] of search) url.searchParams.set(name, value);
    history.replaceState(history.state, '', url);
    message(result, `已读取 ${entries.length} 条流水。`);
  }
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    runAction(submit, result, query);
  });
  reset.addEventListener('click', () => {
    reference.input.value = '';
    number.input.value = '';
    buyer.input.value = '';
    runAction(submit, result, query);
  });
  await query();
  return [panel, table.panel];
}
