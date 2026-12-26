import { showSourceDetail, showSources } from './features/sources.js';
import { showRouteDetail, showRoutes } from './features/routes.js';
import { showSellerQuotes } from './features/seller-quotes.js';
import { showSellerOrders } from './features/seller-orders.js';
import { showOpsAccounts } from './features/ops-accounts.js';
import { showOpsDeposits } from './features/ops-deposits.js';
import { showOpsLedger } from './features/ops-ledger.js';
import { mountAiDock } from './features/ai-dock.js';
import {
  directoryLink,
  locationBadge,
  regionLabel,
  routeBadge,
} from './features/location-display.js';
import { element } from './ui.js';
import { icon } from './icons.js';

const menuIcons = {
  'seller-quotes': 'edit',
  'seller-orders': 'truck',
  sources: 'pin',
  routes: 'route',
  'ops-deposits': 'deposit',
  'ops-accounts': 'building',
  'ops-ledger': 'receipt',
};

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
    summary: '查看货源地、配送区域和每吨运费。',
    render: showRoutes,
  },
  'source-detail': {
    role: 'seller',
    parent: 'sources',
    directory: 'sourceDirectory',
    title: '货源地详情',
    recordTitle: (site) => site.name,
    render: (data, options, site) =>
      showSourceDetail(site, data.routeDirectory, options.signal, data.catalogWritable),
  },
  'route-detail': {
    role: 'seller',
    parent: 'routes',
    directory: 'routeDirectory',
    title: '配送线路详情',
    recordTitle: (route) => route.sourceSiteName + ' → ' + regionLabel(route.region),
    render: (_data, options, route) => showRouteDetail(route, options.signal),
  },
  'seller-quotes': {
    role: 'seller',
    title: '发布报价',
    summary: '选择已启用货源地，发布出厂价与有效期，查看本方报价状态。',
    render: showSellerQuotes,
  },
  'seller-orders': {
    role: 'seller',
    title: '订单履约',
    summary: '查看买家提交的配送订单、锁价明细与要求到站时间。',
    render: showSellerOrders,
  },
  'ops-deposits': {
    role: 'ops',
    title: '到账登记',
    summary: '核对买家收款记录，按付款单号登记实际到账金额。',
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
    summary: '按付款单号或订单号核对每笔变动后的余额。当前余额请查看企业账户。',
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
const refresh = document.getElementById('refresh');

let requestController;
let aiDock;

function pageLink(key, label, active) {
  const link = element('a', label);
  const search = new URLSearchParams({ page: key });
  if (key === pageKey && page.parent && requestedId) search.set('id', requestedId);
  link.href = '/?' + search;
  if (active) link.setAttribute('aria-current', 'page');
  return link;
}

function showNavigation() {
  document.getElementById('environment').prepend(icon('book', 18));
  refresh.prepend(icon('refresh', 17));
  refresh.hidden = ![
    'ops-accounts',
    'ops-deposits',
    'ops-ledger',
    'sources',
    'routes',
    'seller-quotes',
    'seller-orders',
  ].includes(pageKey);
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
      link.prepend(icon(menuIcons[key]));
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
  const buyer = element('a', '买家端');
  buyer.href = '/buyer/';
  roleSwitch.append(buyer);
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
  const from = history.state?.from || document.referrer;
  if (from) {
    const previous = new URL(from, location.origin);
    if (
      previous.origin === location.origin &&
      ['/', '/index.html'].includes(previous.pathname) &&
      previous.searchParams.get('page') === page.parent
    ) {
      const list = previous.pathname + previous.search;
      history.replaceState({ ...history.state, from: list }, '');
      return list;
    }
  }
  return '/?page=' + page.parent;
}

function setRecordHeading(record) {
  const title = record ? page.recordTitle(record) : page.title;
  pageHeading.textContent = title;
  breadcrumbTitle.textContent = title;
  document.title = title + ' · ' + workspace.title + ' · LNGMart';
  pageMeta.hidden = !record && !page.pending;
  pageMeta.replaceChildren();
  if (page.pending) pageMeta.append(element('span', '待实现', 'badge'));
  if (record) {
    pageMeta.append(
      page.directory === 'routeDirectory' ? routeBadge(record) : locationBadge(record.status),
    );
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
  refresh.disabled = true;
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
    const blocks = page.pending ? [] : await page.render(data, requestOptions, record);
    if (request.signal.aborted) return;
    setRecordHeading(record);
    const avatar = element('span', page.role === 'seller' ? '销' : '运', 'avatar');
    avatar.setAttribute('aria-hidden', 'true');
    identity.replaceChildren(avatar, element('span', data.identity.subjectName, 'identity-name'));
    identity.title = data.identity.displayName + ' · ' + data.identity.subjectName;
    identity.append(element('span', data.identity.displayName, 'sr-only'));
    identity.hidden = false;
    content.append(...blocks);
    content.hidden = false;
    statusPanel.hidden = true;
    if (page.role === 'seller') {
      if (!aiDock) {
        aiDock = mountAiDock({
          role: 'seller',
          token: workspace.token,
          writable: data.catalogWritable === true,
          currentPage: pageKey,
          getContext: () => ({ currentPage: pageKey }),
          onQuotesPublished: () => {
            if (pageKey === 'seller-quotes') loadPage();
          },
          onOrdersChanged: () => {
            if (pageKey === 'seller-orders') loadPage();
          },
          onNavigate: (href) => {
            location.href = href;
          },
        });
      } else {
        aiDock.setContext({ writable: data.catalogWritable === true, currentPage: pageKey });
      }
    }
  } catch (error) {
    if (request.signal.aborted) return;
    const message =
      error instanceof TypeError
        ? '无法读取课堂资料。请确认课堂服务正在运行后重试。'
        : error.message;
    showStatus('error', message);
  } finally {
    if (requestController === request) {
      content.setAttribute('aria-busy', 'false');
      refresh.disabled = false;
    }
  }
}

retry.addEventListener('click', loadPage);
refresh.addEventListener('click', loadPage);
window.addEventListener('pageshow', (event) => {
  if (event.persisted) loadPage();
});
showNavigation();
loadPage();
