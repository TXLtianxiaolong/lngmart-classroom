import { dataTable, element, searchableList } from '../ui.js';
import {
  coordinateFields,
  copyCoordinates,
  dateLabel,
  detailLayout,
  detailUnavailable,
  directoryLink,
  directoryStatuses,
  distanceLabel,
  infoCard,
  kindLabel,
  locationBadge,
  locationKinds,
  mapCard,
  mapPoint,
  moneyLabel,
  namedRecord,
  regionLabel,
} from './location-display.js';

export function showSources({ sourceDirectory }) {
  return searchableList({
    label: '货源地列表',
    className: 'directory-panel source-directory',
    persistFilters: true,
    columns: [
      { key: 'site', label: '货源地 / 编码' },
      { key: 'kindText', label: '类型' },
      { key: 'region', label: '所属区域' },
      { key: 'address', label: '详细地址' },
      { key: 'state', label: '状态' },
      { key: 'updated', label: '最近更新', className: 'date-column' },
      { key: 'action', label: '操作', className: 'action-column' },
    ],
    rows: sourceDirectory.map((site) => ({
      ...site,
      site: namedRecord(site.name, site.code),
      kindText: kindLabel(site.kind),
      region: regionLabel(site),
      state: locationBadge(site.status),
      updated: dateLabel(site.updatedAt),
      action: directoryLink('source-detail', site.id, '查看详情', '查看' + site.name + '详情'),
    })),
    placeholder: '搜索名称、编码、区域或地址',
    searchValue: ({ name, code, region, address, kindText }) =>
      [name, code, region, address, kindText].join(' '),
    filters: [
      { key: 'kind', label: '货源地类型', options: locationKinds, all: '全部类型' },
      { key: 'status', label: '启用状态', options: directoryStatuses, all: '全部状态' },
    ],
    emptyMessage: '当前卖家暂无货源地。',
  });
}

function relatedRoutes(site, routeDirectory) {
  const card = element('section', undefined, 'panel detail-card related-routes');
  card.append(element('h2', '关联配送线路'));
  const { panel } = dataTable({
    label: '关联配送线路',
    className: 'related-table',
    columns: [
      { key: 'code', label: '线路编码' },
      { key: 'destination', label: '收货地' },
      { key: 'freight', label: '运费（元/吨）', amount: true },
      { key: 'state', label: '状态' },
      { key: 'action', label: '操作' },
    ],
    rows: routeDirectory
      .filter((route) => route.sourceSiteId === site.id)
      .map((route) => ({
        code: route.code,
        destination: namedRecord(
          route.deliveryAddressName,
          distanceLabel(route.straightDistanceKm),
        ),
        freight: moneyLabel(route.freightFenPerTon),
        state: locationBadge(route.status),
        action: directoryLink('route-detail', route.id, '查看详情', '查看线路' + route.code),
      })),
    emptyMessage: '暂无关联配送线路。',
  });
  card.append(panel);
  return card;
}

export function showSourceDetail(site, routeDirectory, signal) {
  if (!site) return detailUnavailable('货源地');
  const point = mapPoint(site, site.name);
  const info = infoCard('站点资料', [
    ['货源地编码', site.code],
    ['站点类型', kindLabel(site.kind)],
    ['所在区域', regionLabel(site)],
    ['详细地址', site.address],
    ...coordinateFields(point),
    ['最近更新', dateLabel(site.updatedAt)],
  ]);
  copyCoordinates(info, point);
  return detailLayout(
    mapCard({ title: '站点地图', points: [point], signal }),
    info,
    relatedRoutes(site, routeDirectory),
  );
}
