import { dataTable, exerciseHint, formatYuan, searchControls } from '../ui.js';

const emptyLedger = '暂无资金流水。接通到账登记后，可在此核对入账明细。';

function renderLedger(entries) {
  return dataTable({
    label: '资金流水',
    columns: [
      { key: 'recordedAt', label: '入账时间' },
      { key: 'buyerName', label: '买家企业' },
      { key: 'type', label: '流水类型' },
      { key: 'amount', label: '变动金额（元）', amount: true },
      { key: 'reference', label: '订单号 / 付款单号' },
    ],
    rows: entries,
    emptyMessage: emptyLedger,
  });
}

function handleLedgerSearch(event, entries, update) {
  event.preventDefault();
  const term = new FormData(event.currentTarget).get('keyword').trim().toLowerCase();
  // 课堂练习在这里接入按订单号或付款单号查询的接口。
  const matches = entries.filter((entry) => entry.reference.toLowerCase().includes(term));
  update(matches, term ? '未找到对应流水，请核对订单号或付款单号。' : emptyLedger);
}

export function showOpsLedger() {
  const entries = []; // 学员接入查询后，在此提供当前运营身份可见的流水。
  const rows = entries.map((entry) => ({ ...entry, amount: formatYuan(entry.amountFen) }));
  const { panel, update } = renderLedger(rows);
  const { filter } = searchControls('搜索订单号或付款单号');
  filter.addEventListener('submit', (event) => handleLedgerSearch(event, rows, update));
  filter.addEventListener('reset', () => update(rows));
  return [
    filter,
    panel,
    exerciseHint(
      '接入流水查询，核对到账、冻结、释放及扣款。',
      'web/features/ops-ledger.js',
      'showOpsLedger / handleLedgerSearch',
    ),
  ];
}
