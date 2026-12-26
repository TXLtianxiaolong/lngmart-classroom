import { icon } from '../icons.js';
import { button, element } from '../ui.js';
import { api, dateTime, tons, yuan } from './client.js';
import { renderDetail } from './order-details.js';
import {
  activeAdjustment,
  amountLabel,
  closed,
  note,
  payable,
  stateBadge,
  statuses,
} from './order-ui.js';

function orderLink(id) {
  const url = new URL(location.href);
  if (id) url.searchParams.set('order', id);
  else url.searchParams.delete('order');
  return url.pathname + url.search;
}

function pair(primary, secondary, className) {
  const block = element('span', undefined, className);
  block.append(element('strong', primary), element('small', secondary));
  return block;
}

function orderRow(order, mine) {
  const link = element('a', undefined, 'order-row');
  link.href = orderLink(order.id);
  const route = element('span', undefined, 'order-row-route');
  route.append(
    element('strong', order.station.name),
    element('small', order.sourceSiteName + ' 发货'),
  );
  route.prepend(icon('pin', 18));
  const label = activeAdjustment(order) ? '调整处理中' : mine ? '待我处理' : '查看详情';
  const action = element('span', label, 'order-row-action');
  action.append(icon('chevron', 16));
  const time = pair(order.id, '要求到站 ' + dateTime(order.arrivalDueAt), 'order-row-id');
  const price = payable(order);
  const amount = pair(
    price == null ? '未扣款' : yuan(price),
    amountLabel(order),
    'order-row-amount',
  );
  const weight = pair(
    tons(order.orderedKg),
    yuan(order.priceFenPerTon) + '/吨',
    'order-row-weight',
  );
  link.append(time, route, weight, amount, stateBadge(order), action);
  return link;
}

function emptyState(buyer, filter) {
  const block = element('div', undefined, 'order-empty');
  block.append(icon('order', 38), element('h2', filter ? '没有符合条件的订单' : '暂无订单'));
  if (filter) {
    const reset = button('清除筛选');
    reset.addEventListener('click', filter);
    block.append(element('p', '可以试试其他关键词或订单状态。'), reset);
  } else {
    const link = element('a', buyer ? '查看报价' : '管理报价', 'button primary');
    link.href = buyer ? '/buyer/?page=quotes' : '/?page=seller-quotes';
    block.append(
      element(
        'p',
        buyer
          ? '选择收货地和到站价，提交后即可跟踪配送。'
          : '买家提交订单后，你可以在这里接单并跟进配送。',
      ),
      link,
    );
  }
  return block;
}

function orderList(orders, role) {
  const panel = element('section', undefined, 'panel order-list');
  panel.setAttribute('aria-label', '订单列表');
  const toolbar = element('div', undefined, 'order-toolbar');
  const groups = element('div', undefined, 'order-groups');
  const controls = element('div', undefined, 'order-tools');
  const search = element('label', undefined, 'search-field');
  const input = element('input');
  input.type = 'search';
  input.maxLength = 100;
  input.placeholder = '订单号、货源地或收货地';
  search.append(icon('search', 17), element('span', '搜索订单', 'sr-only'), input);
  const select = element('select');
  select.setAttribute('aria-label', '订单状态');
  select.add(new Option('全部状态', ''));
  for (const [key, value] of Object.entries(statuses)) select.add(new Option(value, key));
  const reset = button('重置', 'button', 'order-reset');
  controls.append(search, select, reset);
  toolbar.append(groups, controls);

  const head = element('div', undefined, 'order-row order-columns');
  head.setAttribute('aria-hidden', 'true');
  for (const label of [
    '订单号 / 要求到站',
    '收货地 / 货源地',
    '采购量 / 到站价',
    '金额',
    '订单状态',
    '操作',
  ]) {
    head.append(element('span', label));
  }

  const list = element('div');
  const count = element('p', undefined, 'list-count');
  count.setAttribute('role', 'status');
  panel.append(toolbar, head, list, count);
  const params = new URL(location.href).searchParams;
  const mine = (o) => [role, 'both'].includes(o.nextRole);
  const open = (o) => !closed(o) || Boolean(activeAdjustment(o));
  const options = [
    ['all', '全部', () => true],
    ['todo', '待我处理', mine],
    ['open', '进行中', open],
    ['closed', '已结束', (o) => !open(o)],
  ];
  let group = options.find(([key]) => key === params.get('group')) ?? options[0];
  input.value = (params.get('q') ?? '').slice(0, 100);
  const state = params.get('state');
  if (Object.hasOwn(statuses, state)) select.value = state;
  function clearFilters() {
    input.value = '';
    select.value = '';
    group = options[0];
    filter();
    input.focus();
  }
  function filter() {
    const q = input.value.trim().toLocaleLowerCase('zh-CN');
    const url = new URL(location.href);
    for (const [key, value] of [
      ['q', input.value.trim()],
      ['group', group === options[0] ? '' : group[0]],
      ['state', select.value],
    ]) {
      if (value) url.searchParams.set(key, value);
      else url.searchParams.delete(key);
    }
    history.replaceState(history.state, '', url);
    for (const tab of groups.children)
      tab.setAttribute('aria-pressed', String(tab.dataset.key === group[0]));
    reset.hidden = !q && !select.value && group === options[0];
    const shown = orders.filter(
      (o) =>
        group[2](o) &&
        (!select.value || o.status === select.value) &&
        [o.id, o.sourceSiteName, o.station.name].some((v) =>
          v.toLocaleLowerCase('zh-CN').includes(q),
        ),
    );
    head.hidden = !shown.length;
    count.textContent = '共 ' + shown.length + ' 笔订单';
    if (shown.length) list.replaceChildren(...shown.map((o) => orderRow(o, mine(o))));
    else
      list.replaceChildren(
        emptyState(role === 'buyer', orders.length || !reset.hidden ? clearFilters : null),
      );
  }
  for (const option of options) {
    const [key, label, matches] = option;
    const tab = button(label, 'button', 'order-group');
    tab.append(element('span', String(orders.filter(matches).length)));
    tab.dataset.key = key;
    tab.addEventListener('click', () => {
      group = option;
      filter();
    });
    groups.append(tab);
  }
  reset.addEventListener('click', clearFilters);
  input.addEventListener('input', filter);
  select.addEventListener('change', filter);
  filter();
  return panel;
}

async function orderDetail(id, role, options) {
  const root = element('section', undefined, 'order-detail');
  const bar = element('div', undefined, 'order-topline');
  const back = element('a', '返回订单列表', 'text-link order-back');
  back.prepend(icon('chevron', 17));
  back.href = orderLink();
  bar.append(back);
  const view = element('div', undefined, 'order-view');
  root.append(bar, view);
  const path = '/orders/' + encodeURIComponent(id);
  let active;

  async function read(message) {
    active?.abort();
    active = new AbortController();
    const signal = AbortSignal.any([active.signal, options.signal]);
    const request = { ...options, signal };
    view.setAttribute('aria-busy', 'true');
    const status = element('div', '正在核对订单…', 'status-panel');
    status.dataset.kind = 'loading';
    status.setAttribute('role', 'status');
    view.replaceChildren(status);
    try {
      const order = await api(request, path);
      if (signal.aborted) return;
      bar.replaceChildren(
        back,
        element('code', order.id),
        element('span', '下单于 ' + dateTime(order.createdAt)),
      );
      const detail = renderDetail({ order, role, options: request, path, read });
      view.replaceChildren(...detail);
      if (message) {
        const feedback = note(message, 'success');
        feedback.setAttribute('role', 'status');
        feedback.tabIndex = -1;
        view.prepend(feedback);
        feedback.focus({ preventScroll: true });
        feedback.scrollIntoView({ block: 'nearest' });
      }
    } catch (error) {
      if (signal.aborted) return;
      status.dataset.kind = 'error';
      const retry = button('重新读取订单');
      retry.addEventListener('click', () => read(message));
      status.replaceChildren(element('p', (message ? message + ' ' : '') + error.message), retry);
    } finally {
      if (!signal.aborted) view.setAttribute('aria-busy', 'false');
    }
  }
  await read();
  return root;
}

export async function renderOrders(data, options) {
  const id = new URLSearchParams(location.search).get('order');
  const role = data.identity.role;
  if (id) return [await orderDetail(id, role, options)];
  const { orders } = await api(options, '/orders');
  if (options.signal.aborted) return [];
  return [orderList(orders, role)];
}
