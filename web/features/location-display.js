import { icon } from '../icons.js';
import { locationMap } from '../location-map.js';
import { element, formatYuan, stateBadge } from '../ui.js';

export const locationKinds = {
  RECEIVING_TERMINAL: 'LNG 接收站',
  LIQUEFACTION_PLANT: 'LNG 液化厂',
  DISTRIBUTION_DEPOT: '储配站',
};

export const directoryStatuses = { ENABLED: '已启用', DISABLED: '已停用' };
export const routeStatuses = { ...directoryStatuses, SOURCE_DISABLED: '货源地已停用' };

const dateTime = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  month: '2-digit',
  day: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

const distanceFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });

export function dateLabel(value) {
  const time = Date.parse(value);
  return Number.isFinite(time) ? dateTime.format(time) : '—';
}

export function kindLabel(kind) {
  return locationKinds[kind] ?? '未分类';
}

export function regionLabel(place) {
  return (
    [...new Set([place?.province, place?.city, place?.district].filter(Boolean))].join(' ') || '—'
  );
}

export function locationBadge(status) {
  return stateBadge(status, 'ENABLED', '已启用');
}

// Only derive availability for display and filtering. The editor keeps the route's own switch.
export function routeStatus(route) {
  if (route.status !== 'ENABLED') return route.status;
  return route.sourceSite.status === 'ENABLED' ? 'ENABLED' : 'SOURCE_DISABLED';
}

export function routeBadge(route) {
  const status = routeStatus(route);
  if (status === 'SOURCE_DISABLED') return element('span', routeStatuses[status], 'badge');
  return locationBadge(status);
}

export function distanceLabel(kilometers) {
  return Number.isFinite(kilometers) ? distanceFormat.format(kilometers) + ' km' : '—';
}

export function moneyLabel(fen) {
  return Number.isSafeInteger(fen) ? formatYuan(fen) : '—';
}

export function directoryLink(page, id, label, ariaLabel) {
  const params = new URLSearchParams({ page });
  if (id) params.set('id', id);
  const link = element('a', label, 'text-link');
  link.href = '/?' + params;
  if (id) {
    link.classList.add('directory-link');
    link.append(icon('arrow', 15));
  }
  if (ariaLabel) link.setAttribute('aria-label', ariaLabel);
  return link;
}

export function routeDetailLink(route) {
  return directoryLink(
    'route-detail',
    route.id,
    '查看详情',
    '查看线路' + (route.code || route.sourceSiteName + ' · ' + regionLabel(route.region)),
  );
}

export function namedRecord(name, code, symbol = 'building') {
  const wrapper = element('span', undefined, 'named-record');
  const glyph = element('span', undefined, 'record-icon');
  glyph.append(icon(symbol, 18));
  const identity = element('span', undefined, 'record-identity');
  identity.append(element('strong', name));
  if (code) identity.append(element('code', code));
  wrapper.append(glyph, identity);
  return wrapper;
}

export function mapPoint(place, fallbackName) {
  const { latitude, longitude } = place?.location ?? {};
  if (
    !Number.isFinite(latitude) ||
    Math.abs(latitude) > 90 ||
    !Number.isFinite(longitude) ||
    Math.abs(longitude) > 180
  )
    return null;
  return { name: place.name ?? fallbackName, latitude, longitude };
}

function cardHeading(title, symbol) {
  const heading = element('h2', title, 'detail-title');
  heading.prepend(icon(symbol, 20));
  return heading;
}

export function infoCard(title, fields, symbol = 'building', summary) {
  const card = element('section', undefined, 'panel detail-card');
  const terms = element('dl', undefined, 'detail-fields');
  for (const [label, value] of fields) {
    const row = element('div', undefined, 'detail-field');
    const content = element('dd');
    if (value instanceof Node) content.append(value);
    else content.textContent = value ?? '—';
    row.append(element('dt', label), content);
    terms.append(row);
  }
  card.append(cardHeading(title, symbol));
  if (summary) card.append(summary);
  card.append(terms);
  return card;
}

export function coordinateFields(point) {
  return [
    ['纬度（WGS84）', point ? point.latitude.toFixed(6) : '未录入'],
    ['经度（WGS84）', point ? point.longitude.toFixed(6) : '未录入'],
  ];
}

export function copyCoordinates(card, point) {
  if (!point) return;
  const footer = element('div', undefined, 'coordinate-actions');
  const copy = element('button', '复制坐标', 'button compact');
  copy.type = 'button';
  const status = element('span', undefined, 'coordinate-feedback');
  status.setAttribute('role', 'status');
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(point.latitude + ', ' + point.longitude);
      status.textContent = '已复制纬度、经度。';
    } catch {
      status.textContent = '无法访问剪贴板，可选中文字复制。';
    }
  });
  footer.append(copy, status);
  card.append(footer);
}

export function mapCard({ title, points, connect = false, note, signal }) {
  const card = element('section', undefined, 'panel detail-card map-card');
  card.setAttribute('aria-label', title);
  card.append(cardHeading(title, 'pin'));
  if (note) card.append(element('p', note, 'map-description'));
  card.append(locationMap({ points: points.filter(Boolean), connect, signal }));
  return card;
}

export function detailLayout(...cards) {
  const layout = element('div', undefined, 'detail-layout');
  layout.append(...cards);
  return [layout];
}

export function detailUnavailable(entity) {
  const panel = element('section', undefined, 'panel unavailable-panel');
  panel.append(
    element('h2', '无法查看' + entity),
    element('p', '该记录不存在，或当前卖家无权查看。请返回列表选择可访问的记录。'),
  );
  return [panel];
}
