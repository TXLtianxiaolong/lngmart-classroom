import { element, button, showBalance } from '../ui.js';
import { icon } from '../icons.js';
import { editorButton } from '../features/catalog-editor.js';
import { mountAiDock } from '../features/ai-dock.js';
import {
  coordinateFields,
  copyCoordinates,
  infoCard,
  mapCard,
  mapPoint,
  regionLabel,
} from '../features/location-display.js';
import { findAddress, readBuyerProfile } from './profile.js';
import { renderBuyerOrders } from './orders.js';
import { renderBuyerQuotes } from './quotes.js';

const tabs = {
  quotes: { title: '采购报价', icon: 'tag' },
  orders: { title: '我的订单', icon: 'order' },
  profile: { title: '买家资料', icon: 'person' },
};
const params = new URLSearchParams(location.search);
const key = params.get('page');
const detail = key === 'address-detail';
const active = Object.hasOwn(tabs, key) ? key : 'profile';
const tab = tabs[active];
const content = document.getElementById('buyer-content');
const refresh = document.getElementById('refresh');
const title = document.getElementById('title');
const back = document.getElementById('back');

function badge(label, positive) {
  return element('span', label, positive ? 'badge positive' : 'badge');
}

function summary(view) {
  const section = element('section', undefined, 'balance-overview');
  section.setAttribute('aria-label', '账户余额');
  if (view.account) {
    showBalance(
      section,
      view.buyerName,
      badge(view.account.status, view.account.active),
      view.account,
    );
  } else {
    section.append(element('h2', view.buyerName), element('p', '暂无资金账户'));
  }
  return section;
}

function qualifications(view) {
  const contract = view.contract;
  const fields = [
    ['当前身份', view.displayName],
    ['企业审核', badge(view.buyerStatus, view.buyerApproved)],
    ['购销合同', contract ? badge(contract.status, contract.active) : '暂无合同'],
  ];
  if (contract) {
    fields.push(
      ['合同编号', contract.id],
      ['结算方式', contract.settlementBasis],
      ['到期日', contract.expiresOn],
    );
  }
  return infoCard('采购资质', fields, 'building');
}

function addresses({ deliveryAddresses: list, catalogWritable }) {
  const panel = element('section', undefined, 'panel addresses');
  const heading = element('h2', '收货地');
  heading.prepend(icon('pin'));
  heading.append(element('small', list.length + ' 处'));
  const toolbar = element('div', undefined, 'buyer-address-heading');
  toolbar.append(heading);
  if (catalogWritable) toolbar.append(editorButton('delivery-addresses'));
  panel.append(toolbar);
  if (!list.length) panel.append(element('p', '暂无可用收货地', 'address-empty'));
  for (const address of list) {
    const link = element('a', undefined, 'address-row');
    link.href = '/buyer/?' + new URLSearchParams({ page: 'address-detail', id: address.id });
    const name = element('strong', address.name);
    const body = element('div');
    body.append(name, element('span', address.address));
    link.append(body, badge(address.status, address.approved), icon('chevron', 18));
    panel.append(link);
  }
  return panel;
}

function renderProfile(view) {
  const panels = element('div', undefined, 'profile-sections');
  panels.append(qualifications(view), addresses(view));
  content.replaceChildren(summary(view), panels);
}

function renderAddress(view, signal) {
  const address = findAddress(view, params.get('id'));
  if (!address) {
    const panel = element('section', undefined, 'status-panel');
    const link = element('a', '返回资料', 'text-link');
    link.href = '/buyer/';
    panel.append(element('h2', '收货地不可查看'), link);
    content.replaceChildren(panel);
    return;
  }
  const point = mapPoint(address);
  const facts = infoCard(
    address.name,
    [
      ['收货地编码', address.code],
      ['收货地状态', badge(address.status, address.approved)],
      ['所在区域', regionLabel(address)],
      ['详细地址', address.address],
      ...coordinateFields(point),
    ],
    'pin',
  );
  if (view.catalogWritable) {
    const toolbar = element('div', undefined, 'buyer-address-heading');
    toolbar.append(facts.querySelector('h2'), editorButton('delivery-addresses', address));
    facts.prepend(toolbar);
  }
  copyCoordinates(facts, point);
  const panels = element('div', undefined, 'profile-sections');
  panels.append(facts, mapCard({ title: '收货地地图', points: [point], signal }));
  content.replaceChildren(panels);
}

let current;
let quotesController = null;
async function load() {
  current?.abort();
  quotesController = null;
  const request = new AbortController();
  current = request;
  refresh.disabled = true;
  const status = element('div', undefined, 'status-panel');
  status.setAttribute('role', 'status');
  status.dataset.kind = 'loading';
  status.textContent =
    active === 'orders'
      ? '正在读取我的订单…'
      : active === 'quotes'
        ? '正在读取采购报价…'
        : '正在读取买家资料…';
  content.replaceChildren(status);
  try {
    if (active === 'orders') {
      await renderBuyerOrders(content, { signal: request.signal });
    } else {
      const view = await readBuyerProfile({ signal: request.signal });
      if (request.signal.aborted) return;
      if (detail) renderAddress(view, request.signal);
      else if (active === 'quotes') {
        const currentParams = new URLSearchParams(location.search);
        quotesController = renderBuyerQuotes(content, view, {
          initialAddressId: currentParams.get('deliveryAddressId'),
          signal: request.signal,
        });
      } else renderProfile(view);
    }
  } catch (error) {
    if (request.signal.aborted) return;
    status.dataset.kind = 'error';
    const retry = button('重新加载', 'button', 'button primary');
    retry.addEventListener('click', load);
    status.replaceChildren(element('p', error.message), retry);
  } finally {
    if (current === request) refresh.disabled = false;
  }
}

title.textContent = detail ? '收货地详情' : tab.title;
document.title = title.textContent + ' · 买家端 · LNGMart';
for (const link of document.querySelectorAll('.buyer-tabs a')) {
  link.prepend(icon(tabs[link.dataset.key].icon, 22));
  if (link.dataset.key === active) link.setAttribute('aria-current', 'page');
}
if (detail) {
  back.append(icon('chevron'));
  back.hidden = false;
}
if (tab.pending) {
  title.after(element('span', '待实现', 'badge'));
} else {
  refresh.prepend(icon('refresh', 16));
  refresh.hidden = false;
  refresh.addEventListener('click', load);
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) load();
  });
  load();
}

mountAiDock({
  role: 'buyer',
  token: 'classroom-buyer',
  writable: false,
  currentPage: detail ? 'address-detail' : active,
  getContext: () => ({
    currentPage: detail ? 'address-detail' : active,
    deliveryAddressId:
      quotesController?.getSelectedAddressId() ||
      new URLSearchParams(location.search).get('deliveryAddressId') ||
      '',
  }),
  onSelectStation: (deliveryAddressId) => {
    if (active === 'quotes' && quotesController?.selectStation(deliveryAddressId)) {
      const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      content.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'start' });
    } else {
      const next = new URLSearchParams({ page: 'quotes', deliveryAddressId });
      location.href = '/buyer/?' + next;
    }
  },
  onNavigate: (href) => {
    location.href = href;
  },
});
