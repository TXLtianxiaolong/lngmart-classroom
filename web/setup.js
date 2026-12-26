import { button, choice, element, formField, searchableList } from './ui.js';
import { icon } from './icons.js';
import { editorButton } from './features/catalog-editor.js';
import {
  coordinateFields,
  dateLabel,
  detailLayout,
  distanceLabel,
  infoCard,
  locationBadge,
  mapCard,
  mapPoint,
  moneyLabel,
  namedRecord,
  regionLabel,
  routeBadge,
  routeStatus,
  routeStatuses,
} from './features/location-display.js';

const heading = document.getElementById('heading');
const actions = document.getElementById('actions');
const metadata = document.getElementById('metadata');
const back = document.getElementById('back');
const content = document.getElementById('page-content');
const storageKey = 'classroom.setup';
const accessHelp = '请使用本次启动终端中「线路与运费配置」的完整链接。';
let request;

// Strip the private fragment before generating links or requesting data.
function takeKey() {
  const token = location.hash.slice(1);
  if (token && token !== 'main-content') {
    history.replaceState(null, '', location.pathname + location.search);
    sessionStorage.setItem(storageKey, token);
  }
  return sessionStorage.getItem(storageKey);
}

function listUrl() {
  const params = new URLSearchParams(location.search);
  params.delete('id');
  return '/setup/' + (params.size ? '?' + params : '');
}

function detailUrl(id) {
  const params = new URLSearchParams(location.search);
  params.set('id', id);
  return '/setup/?' + params;
}

function detailLink(route) {
  const action = element('a', '查看详情', 'text-link directory-link');
  action.href = detailUrl(route.id);
  action.setAttribute(
    'aria-label',
    '查看线路' + (route.code || route.sourceSiteName + '至' + route.deliveryAddressName),
  );
  action.append(icon('arrow', 15));
  return action;
}

function metering(contract, setupKey, signal) {
  const form = element('form', undefined, 'panel trade-panel');
  const select = choice(
    [
      { value: 'LOADED_WEIGHT', label: '按装结算' },
      { value: 'UNLOADED_WEIGHT', label: '按卸结算' },
    ],
    '请选择计量约定',
    'settlementBasis',
  );
  select.value = contract.settlementBasis ?? '';
  const save = button('保存计量约定', 'submit', 'button primary');
  const result = element('p', '仅影响课堂买家 A 的新订单。已成交订单沿用原约定。', 'trade-note');
  result.setAttribute('role', 'status');
  form.append(formField('预置合同 · 计量方式', select), save, result);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    save.disabled = select.disabled = true;
    try {
      const response = await fetch('/api/setup/metering', {
        method: 'PUT',
        mode: 'same-origin',
        redirect: 'error',
        headers: { Authorization: 'Bearer ' + setupKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ settlementBasis: select.value }),
        signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
      });
      result.textContent = response.ok
        ? '已保存。买家刷新报价后按新约定下单。'
        : (await response.json()).error.message;
    } catch {
      result.textContent = '结果未知，请刷新核对。';
    } finally {
      save.disabled = select.disabled = false;
    }
  });
  return form;
}

function directory(routes) {
  const [panel] = searchableList({
    label: '配送线路列表',
    className: 'directory-panel setup-list',
    persistFilters: true,
    columns: [
      { key: 'code', label: '线路编码', className: 'code-column' },
      { key: 'origin', label: '货源地' },
      { key: 'destination', label: '收货地' },
      { key: 'area', label: '收货区域' },
      { key: 'freight', label: '运费（元/吨）', amount: true, className: 'freight-column' },
      { key: 'state', label: '状态' },
      { key: 'action', label: '操作' },
    ],
    rows: routes.map((route) => ({
      ...route,
      origin: namedRecord(route.sourceSiteName, route.sourceSite.code),
      destination: namedRecord(route.deliveryAddressName, route.deliveryAddress.code, 'pin'),
      area: regionLabel(route.deliveryAddress),
      freight: moneyLabel(route.freightFenPerTon),
      status: routeStatus(route),
      state: routeBadge(route),
      action: detailLink(route),
    })),
    placeholder: '搜索线路、货源地或收货地',
    searchValue: (row) =>
      [
        row.code,
        row.sourceSiteName,
        row.sourceSite.code,
        row.deliveryAddressName,
        row.deliveryAddress.code,
        row.area,
      ].join(' '),
    filters: [{ key: 'status', label: '线路状态', all: '全部状态', options: routeStatuses }],
    emptyMessage: '暂无配送线路，请先添加可用的货源地和收货地。',
  });
  // The filter writes the current selection to the URL after it renders the rows.
  const syncLinks = () =>
    panel.querySelectorAll('.directory-link').forEach((link) => {
      link.href = detailUrl(new URL(link.href).searchParams.get('id'));
    });
  panel.addEventListener('submit', syncLinks);
  panel.addEventListener('reset', syncLinks);
  return panel;
}

function endpoint(title, place, point, symbol) {
  return infoCard(
    title + ' · ' + place.name,
    [
      ['站点编码', place.code],
      ['所在区域', regionLabel(place)],
      ['详细地址', place.address],
      ...coordinateFields(point),
    ],
    symbol,
  );
}

function details(route, signal) {
  const origin = mapPoint(route.sourceSite);
  const destination = mapPoint(route.deliveryAddress);
  const connect = Boolean(origin && destination);
  const summary = element('dl', undefined, 'route-overview');
  for (const [label, value] of [
    ['运费（元/吨）', moneyLabel(route.freightFenPerTon)],
    ['直线距离', distanceLabel(route.straightDistanceKm)],
  ]) {
    const item = element('div');
    item.append(element('dt', label), element('dd', value));
    summary.append(item);
  }
  return detailLayout(
    infoCard(
      '线路资料',
      [
        ['线路编码', route.code],
        ['货源地状态', locationBadge(route.sourceSite.status)],
        ['最近更新', dateLabel(route.updatedAt)],
      ],
      'route',
      summary,
    ),
    mapCard({
      title: '配送线路地图',
      points: [origin, destination],
      connect,
      signal,
      note: connect ? '虚线连接装卸两端，距离按直线计算。' : '部分站点未定位，暂不能显示完整连线。',
    }),
    endpoint('起点', route.sourceSite, origin, 'building'),
    endpoint('终点', route.deliveryAddress, destination, 'pin'),
  );
}

async function load() {
  request?.abort();
  const controller = new AbortController();
  request = controller;
  const params = new URLSearchParams(location.search);
  const id = params.get('id');
  back.href = listUrl();
  back.hidden = !id;
  metadata.hidden = true;
  metadata.replaceChildren();
  actions.replaceChildren();
  heading.textContent = id ? '配送线路详情' : '线路与运费';
  document.title = heading.textContent + ' · 课堂配置 · LNGMart';
  const status = element('section', '正在读取课堂配置…', 'status-panel');
  status.dataset.kind = 'loading';
  status.setAttribute('role', 'status');
  content.setAttribute('aria-busy', 'true');
  content.replaceChildren(status);
  try {
    const setupKey = takeKey();
    if (!setupKey) throw new Error(accessHelp);
    const response = await fetch('/api/setup', {
      headers: { Authorization: 'Bearer ' + setupKey },
      cache: 'no-store',
      mode: 'same-origin',
      redirect: 'error',
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
    });
    if (controller.signal.aborted) return;
    if (response.status === 403) {
      sessionStorage.removeItem(storageKey);
      throw new Error(accessHelp);
    }
    if (!response.ok) throw new Error('暂时无法读取课堂配置，请重试。');
    const data = await response.json();
    if (controller.signal.aborted) return;
    const route = data.routeDirectory.find((item) => item.id === id);
    if (id && !route) throw new Error('该线路不存在或已不可用，请返回列表。');
    const refresh = button('刷新');
    refresh.prepend(icon('refresh', 16));
    refresh.addEventListener('click', load);
    actions.append(
      refresh,
      editorButton('routes', route ?? {}, {
        ...data,
        setupKey,
        onSaved(savedId) {
          if (id !== savedId) history.pushState(null, '', detailUrl(savedId));
          window.scrollTo(0, 0);
          return load();
        },
      }),
    );
    if (route) {
      heading.textContent = route.sourceSiteName + ' → ' + route.deliveryAddressName;
      metadata.append(routeBadge(route));
      if (route.code) metadata.append(element('code', route.code));
      metadata.hidden = false;
      content.replaceChildren(...details(route, controller.signal));
    } else {
      content.replaceChildren(directory(data.routeDirectory));
      if (data.demoContract)
        content.append(metering(data.demoContract, setupKey, controller.signal));
    }
  } catch (error) {
    if (controller.signal.aborted) return;
    actions.replaceChildren();
    const retry = button('重新加载', 'button', 'button primary');
    retry.addEventListener('click', load);
    status.dataset.kind = 'error';
    const message =
      error instanceof TypeError || error.name === 'TimeoutError'
        ? '无法连接课堂服务，请确认服务已启动后重试。'
        : error.message;
    status.replaceChildren(element('p', message), retry);
    content.replaceChildren(status);
  } finally {
    if (request === controller) content.setAttribute('aria-busy', 'false');
  }
}
window.addEventListener('popstate', load);
window.addEventListener('pageshow', (event) => {
  if (event.persisted) load();
});
load();
