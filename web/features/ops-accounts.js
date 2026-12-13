import { searchableList, formatYuan, stateBadge } from '../ui.js';

export function showOpsAccounts({ buyers, accounts }) {
  const accountsByBuyer = new Map(accounts.map((account) => [account.buyerId, account]));
  return searchableList({
    label: '买家企业与账户',
    columns: [
      { key: 'name', label: '买家企业' },
      { key: 'review', label: '企业审核' },
      { key: 'contract', label: '购销合同' },
      { key: 'status', label: '账户状态' },
      { key: 'total', label: '总余额（元）', amount: true },
      { key: 'reserved', label: '冻结金额（元）', amount: true },
      { key: 'available', label: '可用余额（元）', amount: true },
    ],
    rows: buyers.map((buyer) => {
      const account = accountsByBuyer.get(buyer.id);
      return {
        name: buyer.name,
        review: stateBadge(buyer.status, 'APPROVED', '已审核'),
        contract: buyer.contractStatus
          ? stateBadge(buyer.contractStatus, 'ACTIVE', '生效中')
          : '未签订',
        status: account ? stateBadge(account.status, 'ACTIVE', '正常') : '未开立',
        total: account ? formatYuan(account.totalFen) : null,
        reserved: account ? formatYuan(account.reservedFen) : null,
        available: account ? formatYuan(account.availableFen) : null,
      };
    }),
    placeholder: '搜索买家企业',
    searchValue: ({ name }) => name,
    emptyMessage: '当前暂无买家企业。',
  });
}
