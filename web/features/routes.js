import { formatYuan, searchableList } from '../ui.js';

export function showRoutes({ routes }) {
  return searchableList({
    label: '配送线路列表',
    columns: [
      { key: 'sourceSiteName', label: '货源地' },
      { key: 'deliveryAddressName', label: '收货地' },
      { key: 'freight', label: '运费（元/吨）', amount: true },
    ],
    rows: routes.map((route) => ({
      ...route,
      freight: formatYuan(route.freightFenPerTon),
    })),
    placeholder: '搜索货源地或收货地',
    searchValue: ({ sourceSiteName, deliveryAddressName }) =>
      sourceSiteName + ' ' + deliveryAddressName,
    emptyMessage: '当前卖家暂无可用配送线路。',
  });
}
