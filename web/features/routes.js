import { element, searchableList } from '../ui.js';
import {
  dateLabel,
  detailLayout,
  detailUnavailable,
  directoryLink,
  infoCard,
  moneyLabel,
  namedRecord,
  regionLabel,
  routeBadge,
  routeDetailLink,
  routeStatus,
  routeStatuses,
} from './location-display.js';

export function showRoutes({ routeDirectory }) {
  return searchableList({
    label: '配送线路列表',
    className: 'directory-panel route-directory',
    persistFilters: true,
    columns: [
      { key: 'code', label: '线路编码', className: 'code-column' },
      { key: 'site', label: '货源地 / 编码', className: 'site-column' },
      { key: 'region', label: '配送区域' },
      { key: 'freight', label: '运费（元/吨）', amount: true, className: 'freight-column' },
      { key: 'state', label: '状态' },
      { key: 'updated', label: '最近更新', className: 'date-column' },
      { key: 'action', label: '操作', className: 'action-column' },
    ],
    rows: routeDirectory.map((route) => ({
      code: route.code,
      sourceSiteName: route.sourceSiteName,
      sourceCode: route.sourceSite?.code,
      site: namedRecord(route.sourceSiteName, route.sourceSite?.code),
      region: regionLabel(route.region),
      freight: moneyLabel(route.freightFenPerTon),
      status: routeStatus(route),
      state: routeBadge(route),
      updated: dateLabel(route.updatedAt),
      action: routeDetailLink(route),
    })),
    placeholder: '搜索线路编码、货源地或配送区域…',
    searchValue: ({ code, sourceSiteName, sourceCode, region }) =>
      [code, sourceSiteName, sourceCode, region].join(' '),
    filters: [{ key: 'status', label: '线路状态', options: routeStatuses, all: '全部状态' }],
    emptyMessage: '当前卖家暂无配送线路。',
  });
}

export function showRouteDetail(route) {
  if (!route) return detailUnavailable('配送线路');
  const summary = element('dl', undefined, 'route-overview');
  const freight = element('div');
  freight.append(element('dt', '运费（元/吨）'), element('dd', moneyLabel(route.freightFenPerTon)));
  summary.append(freight);
  const info = infoCard(
    '线路资料',
    [
      ['线路编码', route.code],
      ['货源地', route.sourceSiteName],
      ['货源地编码', route.sourceSite?.code],
      ['最近更新', dateLabel(route.updatedAt)],
    ],
    'route',
  );
  info.append(directoryLink('source-detail', route.sourceSiteId, '查看货源地详情'));
  const region = infoCard(
    '配送区域与运费',
    [
      ['省份', route.region?.province],
      ['城市', route.region?.city],
      ['区县', route.region?.district],
    ],
    'pin',
    summary,
  );
  return detailLayout(info, region);
}
