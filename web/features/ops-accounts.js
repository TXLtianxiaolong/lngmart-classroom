import {
  showBalance,
  element,
  searchableList,
  formatYuan,
  settlementBasisLabel,
  stateBadge,
} from '../ui.js';

function renderBalance(summary, rows) {
  summary.replaceChildren();
  const customer = rows.length === 1 ? rows[0] : null;
  summary.hidden = !customer?.account;
  if (summary.hidden) return;
  showBalance(summary, customer.name, accountBadge(customer.account), customer);
}

function contractBadge(status) {
  if (!status) return '未签订';
  if (status === 'EXPIRED') return element('span', '已过期', 'badge');
  return stateBadge(status, 'ACTIVE', '生效中');
}

function accountBadge(account) {
  if (account.restricted) return element('span', '暂停新增占用', 'badge');
  return stateBadge(account.status, 'ACTIVE', '正常');
}

export function showOpsAccounts({ buyers, accounts, restrictedBuyerIds = [] }) {
  const restricted = new Set(restrictedBuyerIds);
  const accountsByBuyer = new Map(
    accounts.map((account) => [
      account.buyerId,
      { ...account, restricted: restricted.has(account.buyerId) },
    ]),
  );
  const summary = element('section', undefined, 'balance-overview');
  summary.setAttribute('aria-label', '账户余额');
  const list = searchableList({
    label: '买家企业与账户',
    title: '账户明细',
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
    ],
    rows: buyers.map((buyer) => {
      const account = accountsByBuyer.get(buyer.id);
      return {
        account,
        name: buyer.name,
        review: stateBadge(buyer.status, 'APPROVED', '已审核'),
        contract: contractBadge(buyer.contractStatus),
        settlementBasis: buyer.contractStatus ? settlementBasisLabel(buyer.settlementBasis) : null,
        status: account ? accountBadge(account) : '未开立',
        total: account ? formatYuan(account.totalFen) : null,
        reserved: account ? formatYuan(account.reservedFen) : null,
        available: account ? formatYuan(account.availableFen) : null,
      };
    }),
    placeholder: '搜索买家企业',
    searchValue: ({ name }) => name,
    emptyMessage: '当前暂无买家企业。',
  });
  return [summary, ...list];
}
