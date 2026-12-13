import { searchableList, stateBadge } from '../ui.js';

export function showSources({ sourceSites }) {
  return searchableList({
    label: '货源地列表',
    columns: [
      { key: 'name', label: '货源地名称' },
      { key: 'address', label: '地址' },
      { key: 'state', label: '状态' },
    ],
    rows: sourceSites.map((site) => ({
      ...site,
      state: stateBadge(site.status, 'ENABLED', '已启用'),
    })),
    placeholder: '搜索货源地或地址',
    searchValue: ({ name, address }) => name + ' ' + address,
    emptyMessage: '当前卖家暂无可用货源地。',
  });
}
