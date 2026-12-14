import { showSourceDetail, showSources } from './features/sources.js';
import { showRouteDetail, showRoutes } from './features/routes.js';
import { showSellerQuotes } from './features/seller-quotes.js';
import { showSellerOrders } from './features/seller-orders.js';
import { showOpsDeposits } from './features/ops-deposits.js';
import { showOpsAccounts } from './features/ops-accounts.js';
import { showOpsLedger } from './features/ops-ledger.js';
import { directoryLink, locationBadge } from './features/location-display.js';
import { element } from './ui.js';

const workspaces = {
  seller: {
    title: '卖家后台',
    label: '卖家工作台',
    token: 'classroom-seller',
    entry: 'sources',
    sections: [
      { title: '交易管理', pages: ['seller-quotes', 'seller-orders'] },
      { title: '基础资料', pages: ['sources', 'routes'] },
    ],
  },
  ops: {
    title: '运营后台',
    label: '运营工作台',
    token: 'classroom-ops',
    entry: 'ops-accounts',
    sections: [{ title: '财务管理', pages: ['ops-deposits', 'ops-accounts', 'ops-ledger'] }],
  },
};

const pages = {
  sources: {
    role: 'seller',
    title: '货源地',
    summary: '查看当前卖家的货源地档案、所属区域和启用状态。',
    render: showSources,
  },
  routes: {
    role: 'seller',
    title: '配送线路',
    summary: '查看配送两端、直线距离和每吨运费。',
    render: showRoutes,
  },
  'source-detail': {
    role: 'seller',
    parent: 'sources',
    directory: 'sourceDirectory',
    title: '货源地详情',
    recordTitle: (site) => site.name,
    render: (data, options, site) => showSourceDetail(site, data.routeDirectory, options.signal),
  },
  'route-detail': {
    role: 'seller',
    parent: 'routes',
    directory: 'routeDirectory',
    title: '配送线路详情',
    recordTitle: (route) => route.sourceSiteName + ' → ' + route.deliveryAddressName,
    render: (_data, options, route) => showRouteDetail(route, options.signal),
  },
  'seller-quotes': {
    role: 'seller',
    title: '发布报价',
    summary: '选择货源地，填写出厂价和报价有效时间。',
    render: showSellerQuotes,
  },
  'seller-orders': {
    role: 'seller',
    title: '订单履约',
    summary: '从订单列表处理接单、配送履约和最终确认。',
    render: showSellerOrders,
  },
  'ops-deposits': {
    role: 'ops',
    title: '到账登记',
    summary: '选择买家账户并核对实际收到的款项。',
    render: showOpsDeposits,
  },
  'ops-accounts': {
    role: 'ops',
    title: '企业账户',
    summary: '查询买家准入、购销合同和账户余额。',
    render: showOpsAccounts,
  },
  'ops-ledger': {
    role: 'ops',
    title: '资金流水',
    summary: '核对账户变动及对应订单或付款单号。',
    render: showOpsLedger,
  },
};

const params = new URLSearchParams(location.search);
const requestedPage = params.get('page');
const requestedId = params.get('id');
const pageKey = Object.hasOwn(pages, requestedPage) ? requestedPage : workspaces.ops.entry;
const page = pages[pageKey];
const workspace = workspaces[page.role];
const navigationPage = page.parent ?? pageKey;
const pageHeading = document.getElementById('page-title');
const pageMeta = document.getElementById('page-meta');
const breadcrumbTitle = element('strong', page.title);
const statusPanel = document.getElementById('status-panel');
const statusMessage = document.getElementById('status');
const retry = document.getElementById('retry');
const content = document.getElementById('page-content');
const identity = document.getElementById('current-identity');

let requestController;

function pageLink(key, label, active) {
  const link = element('a', label);
  const search = new URLSearchParams({ page: key });
  if (key === pageKey && page.parent && requestedId) search.set('id', requestedId);
  link.href = '/?' + search;
  if (active) link.setAttribute('aria-current', 'page');
  return link;
}

function showNavigation() {
  document.getElementById('workspace-label').textContent = workspace.label;
  const menu = document.getElementById('workspace-menu');
  const breadcrumbs = document.getElementById('breadcrumbs');
  for (const section of workspace.sections) {
    const group = element('div', undefined, 'menu-group');
    const title = element('p', section.title, 'menu-label');
    const list = element('ul');
    for (const key of section.pages) {
      const item = element('li');
      const link = pageLink(key, pages[key].title, key === navigationPage);
      link.prepend(element('span', undefined, 'menu-icon'));
      link.firstChild.setAttribute('aria-hidden', 'true');
      item.append(link);
      list.append(item);
    }
    group.append(title, list);
    menu.append(group);

    if (section.pages.includes(navigationPage)) {
      const separator = element('span', '/', 'breadcrumb-separator');
      separator.setAttribute('aria-hidden', 'true');
      breadcrumbs.append(element('span', section.title), separator);
      if (page.parent) {
        const parentLink = directoryLink(page.parent, null, pages[page.parent].title);
        parentLink.href = parentListUrl();
        breadcrumbs.append(parentLink, separator.cloneNode(true));
      }
      breadcrumbs.append(breadcrumbTitle);
    }
  }

  const roleSwitch = document.getElementById('role-switch');
  for (const [role, target] of Object.entries(workspaces)) {
    roleSwitch.append(
      pageLink(role === page.role ? pageKey : target.entry, target.title, role === page.role),
    );
  }
  const summary = document.getElementById('page-summary');
  if (page.summary) {
    summary.textContent = page.summary;
    summary.hidden = false;
  }
  if (page.parent) {
    const back = document.getElementById('page-back');
    back.href = parentListUrl();
    back.hidden = false;
  }
  setRecordHeading();
}

function parentListUrl() {
  if (document.referrer) {
    const previous = new URL(document.referrer);
    if (
      previous.origin === location.origin &&
      previous.pathname === '/' &&
      previous.searchParams.get('page') === page.parent
    ) {
      return previous.pathname + previous.search;
    }
  }
  return '/?page=' + page.parent;
}

function setRecordHeading(record) {
  const title = record ? page.recordTitle(record) : page.title;
  pageHeading.textContent = title;
  breadcrumbTitle.textContent = title;
  document.title = title + ' · ' + workspace.title + ' · LNGMart';
  pageMeta.hidden = !record;
  pageMeta.replaceChildren();
  if (record) {
    pageMeta.append(locationBadge(record.status));
    if (record.code) pageMeta.append(element('code', record.code));
  }
}

function showStatus(kind, message) {
  statusPanel.hidden = false;
  statusPanel.dataset.kind = kind;
  statusMessage.textContent = message;
  retry.hidden = kind !== 'error';
}

async function loadPage() {
  requestController?.abort();
  const request = new AbortController();
  requestController = request;
  identity.hidden = true;
  setRecordHeading();
  content.hidden = true;
  content.replaceChildren();
  content.setAttribute('aria-busy', 'true');
  showStatus('loading', '正在读取课堂资料…');

  try {
    const requestOptions = {
      headers: { Authorization: 'Bearer ' + workspace.token },
      signal: request.signal,
    };
    const response = await fetch('/api/bootstrap', requestOptions);
    const data = await response.json().catch(() => null);
    if (request.signal.aborted) return;
    if (!response.ok) throw new Error(data?.error?.message || '读取课堂资料失败，请重试。');
    if (data?.identity?.role !== page.role)
      throw new Error('课堂服务返回的身份与当前工作台不一致。');

    const record = page.directory
      ? data[page.directory].find(({ id }) => id === requestedId)
      : null;
    const blocks = await page.render(data, requestOptions, record);
    if (request.signal.aborted) return;
    setRecordHeading(record);
    identity.textContent = data.identity.displayName + ' · ' + data.identity.subjectName;
    identity.hidden = false;
    content.append(...blocks);
    content.hidden = false;
    statusPanel.hidden = true;
  } catch (error) {
    if (request.signal.aborted) return;
    const message =
      error instanceof TypeError
        ? '无法读取课堂资料。请确认课堂服务正在运行后重试。'
        : error.message;
    showStatus('error', message);
  } finally {
    if (requestController === request) content.setAttribute('aria-busy', 'false');
  }
}

retry.addEventListener('click', loadPage);
window.addEventListener('pageshow', (event) => {
  if (event.persisted) loadPage();
});
showNavigation();
loadPage();
