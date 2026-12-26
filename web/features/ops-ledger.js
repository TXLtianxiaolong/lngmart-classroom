import { dataTable, element, formatYuan, listToolbar, searchControls } from '../ui.js';
import { dateLabel } from './location-display.js';

const entryTypes = {
  DEPOSIT: '到账',
  FREEZE: '冻结',
  UNFREEZE: '解冻',
  DEDUCT: '扣款',
};

function ledgerFilter(buyers, params) {
  const { filter, input } = searchControls('输入完整付款单号或订单号');
  filter.classList.add('directory-filters');
  filter.action = '/';
  const page = element('input');
  page.type = 'hidden';
  page.name = 'page';
  page.value = 'ops-ledger';
  filter.prepend(page);
  input.name = 'referenceNo';
  input.value = params.get(input.name) ?? '';

  const submit = filter.querySelector('button');
  for (const [name, label, options] of [
    ['buyerId', '买家企业', buyers.map((buyer) => [buyer.id, buyer.name])],
    ['entryType', '流水类型', Object.entries(entryTypes)],
  ]) {
    const field = element('label', undefined, 'directory-select');
    const select = element('select');
    select.name = name;
    select.add(new Option('全部' + label, ''));
    for (const [value, text] of options) select.add(new Option(text, value));
    select.value = params.get(name) ?? '';
    field.append(element('span', label, 'sr-only'), select);
    filter.insertBefore(field, submit);
  }
  filter.addEventListener('reset', () => location.assign('/?page=ops-ledger'));
  return filter;
}

function stackedValue(value, detail) {
  const stack = element('div', undefined, 'ledger-value');
  stack.append(element('span', value), element('small', detail, 'cell-stack-detail'));
  return stack;
}

function orderSummary(entry) {
  if (entry.referenceType !== 'ORDER') return null;
  return stackedValue(
    entry.orderSettledFen === null ? '待结算' : '结算金额 ' + formatYuan(entry.orderSettledFen),
    '本单当前冻结 ' + formatYuan(entry.orderFrozenFen),
  );
}

function ledgerRow(entry) {
  return {
    reference: stackedValue(entry.referenceNo, entry.buyerName),
    type: element('span', entryTypes[entry.entryType], 'badge ledger-' + entry.entryType),
    amount: formatYuan(entry.amountFen),
    total: formatYuan(entry.balanceTotalFen),
    reserved: formatYuan(entry.balanceReservedFen),
    available: formatYuan(entry.balanceAvailableFen),
    order: orderSummary(entry),
    recorded: stackedValue(dateLabel(entry.createdAt), entry.createdByName),
  };
}

export async function showOpsLedger({ buyers }, requestOptions) {
  const query = new URLSearchParams(location.search);
  const params = new URLSearchParams();
  for (const key of ['referenceNo', 'buyerId', 'entryType']) {
    const value = query.get(key)?.trim();
    if (value) params.set(key, value);
  }
  const response = await fetch('/api/ledger' + (params.size ? '?' + params : ''), requestOptions);
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error.message);

  const { panel } = dataTable({
    label: '资金流水明细',
    className: 'directory-panel ledger-panel',
    columns: [
      { key: 'reference', label: '业务单号 / 企业' },
      { key: 'type', label: '类型' },
      { key: 'amount', label: '发生额（元）', amount: true },
      { key: 'total', label: '变动后总余额（元）', amount: true },
      { key: 'reserved', label: '变动后冻结（元）', amount: true },
      { key: 'available', label: '变动后可用（元）', amount: true },
      { key: 'order', label: '订单核对（元）', amount: true },
      { key: 'recorded', label: '记账时间 / 操作人', className: 'date-column' },
    ],
    rows: payload.entries.map(ledgerRow),
    emptyMessage: params.size
      ? '未找到匹配流水，请核对完整单号或重置筛选条件。'
      : '暂无资金流水。登记到账后可在此核对入账金额。',
  });
  panel.prepend(listToolbar('流水明细', ledgerFilter(buyers, params)));
  return [panel];
}
