import { element, searchableList } from '../ui.js';
import {
  coordinateFields,
  dateLabel,
  detailLayout,
  detailUnavailable,
  directoryLink,
  directoryStatuses,
  distanceLabel,
  infoCard,
  locationBadge,
  mapCard,
  mapPoint,
  moneyLabel,
  regionLabel,
  routeDetailLink,
} from './location-display.js';

function routeEndpoints(route) {
  const endpoints = element('span', undefined, 'route-endpoints');
  for (const [label, name] of [
    ['起点', route.sourceSiteName],
    ['终点', route.deliveryAddressName],
  ]) {
    const row = element('span', undefined, 'route-endpoint');
    row.append(element('small', label), element('strong', name));
    endpoints.append(row);
  }
  return endpoints;
}

export function showRoutes({ routeDirectory }) {
  return searchableList({
    label: '配送线路列表',
    className: 'directory-panel route-directory',
    persistFilters: true,
    columns: [
      { key: 'code', label: '线路编码', className: 'code-column' },
      { key: 'endpoints', label: '货源地 / 收货地', className: 'endpoints-column' },
      { key: 'region', label: '收货区域' },
      { key: 'distance', label: '直线距离', amount: true },
      { key: 'freight', label: '运费（元/吨）', amount: true, className: 'freight-column' },
      { key: 'state', label: '状态' },
      { key: 'updated', label: '最近更新', className: 'date-column' },
      { key: 'action', label: '操作', className: 'action-column' },
    ],
    rows: routeDirectory.map((route) => ({
      ...route,
      endpoints: routeEndpoints(route),
      region: regionLabel(route.deliveryAddress),
      distance: distanceLabel(route.straightDistanceKm),
      freight: moneyLabel(route.freightFenPerTon),
      state: locationBadge(route.status),
      updated: dateLabel(route.updatedAt),
      action: routeDetailLink(route),
    })),
    placeholder: '搜索线路编码、货源地或收货地',
    searchValue: ({ code, sourceSiteName, deliveryAddressName, region }) =>
      [code, sourceSiteName, deliveryAddressName, region].join(' '),
    filters: [{ key: 'status', label: '启用状态', options: directoryStatuses, all: '全部状态' }],
    emptyMessage: '当前卖家暂无配送线路。',
  });
}

function routeOverview(route) {
  const summary = element('dl', undefined, 'route-overview');
  for (const [label, value] of [
    ['运费（元/吨）', moneyLabel(route.freightFenPerTon)],
    ['直线距离', distanceLabel(route.straightDistanceKm)],
  ]) {
    const item = element('div');
    item.append(element('dt', label), element('dd', value));
    summary.append(item);
  }
  return infoCard(
    '线路资料',
    [
      ['线路编码', route.code],
      ['货源地编码', route.sourceSite?.code],
      ['收货地编码', route.deliveryAddress?.code],
      ['最近更新', dateLabel(route.updatedAt)],
    ],
    'route',
    summary,
  );
}

function endpointCard(label, place, name, point, linkId) {
  const title = label + ' · ' + (name ?? '未记录');
  const card = infoCard(
    title,
    [['所在区域', regionLabel(place)], ['详细地址', place?.address], ...coordinateFields(point)],
    linkId ? 'building' : 'pin',
  );
  if (linkId) card.append(directoryLink('source-detail', linkId, '查看货源地详情'));
  return card;
}

export function showRouteDetail(route, signal) {
  if (!route) return detailUnavailable('配送线路');
  const source = mapPoint(route.sourceSite, route.sourceSiteName);
  const destination = mapPoint(route.deliveryAddress, route.deliveryAddressName);
  const connect = Boolean(source && destination);

  return detailLayout(
    routeOverview(route),
    mapCard({
      title: '配送线路地图',
      points: [source, destination],
      connect,
      signal,
      note: connect ? '虚线连接装卸两端，距离按直线计算。' : '有端点缺少坐标，暂不可显示完整连线。',
    }),
    endpointCard('起点', route.sourceSite, route.sourceSiteName, source, route.sourceSiteId),
    endpointCard('终点', route.deliveryAddress, route.deliveryAddressName, destination),
  );
}
