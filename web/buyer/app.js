import { element, button, showBalance } from '../ui.js';
import { icon } from '../icons.js';
import { editorButton } from '../features/catalog-editor.js';
import {
  coordinateFields,
  copyCoordinates,
  infoCard,
  mapCard,
  mapPoint,
  regionLabel,
} from '../features/location-display.js';
import { findAddress, readBuyerProfile } from './profile.js';
import { renderQuotes } from './quotes.js';
import { renderOrderDetail, renderOrders } from './orders.js';

const tabs = {
  quotes: { title: '采购报价', icon: 'tag' },
  orders: { title: '我的订单', icon: 'order' },
  profile: { title: '买家资料', icon: 'person' },
};
const detailPages = {
  'address-detail': {
    title: '收货地详情',
    tab: 'profile',
    backHref: '/buyer/',
    backLabel: '返回买家资料',
  },
  'order-detail': {
    title: '订单详情',
    tab: 'orders',
    backHref: '/buyer/?page=orders',
    backLabel: '返回我的订单',
  },
};
const params = new URLSearchParams(location.search);
const rawPage = params.get('page');
const detail = Object.hasOwn(detailPages, rawPage) ? detailPages[rawPage] : null;
const active = detail ? detail.tab : Object.hasOwn(tabs, rawPage) ? rawPage : 'profile';
const titleText = detail ? detail.title : tabs[active].title;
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

function loadingPanel(text) {
  const status = element('div', text, 'status-panel');
  status.setAttribute('role', 'status');
  status.dataset.kind = 'loading';
  return status;
}

let current;
async function load() {
  current?.abort();
  const request = new AbortController();
  current = request;
  refresh.disabled = true;
  content.replaceChildren(loadingPanel('正在读取买家资料…'));
  try {
    const view = await readBuyerProfile({ signal: request.signal });
    if (request.signal.aborted) return;
    if (rawPage === 'address-detail') {
      renderAddress(view, request.signal);
      return;
    }
    if (active === 'quotes') {
      content.replaceChildren();
      await renderQuotes({ view, content, signal: request.signal, reload: load });
      return;
    }
    if (active === 'orders') {
      content.replaceChildren();
      if (rawPage === 'order-detail') {
        await renderOrderDetail({
          view,
          content,
          signal: request.signal,
          reload: load,
          orderNo: params.get('id') ?? '',
        });
      } else {
        await renderOrders({ view, content, signal: request.signal, reload: load });
      }
      return;
    }
    renderProfile(view);
  } catch (error) {
    if (request.signal.aborted) return;
    const status = element('div', undefined, 'status-panel');
    status.setAttribute('role', 'alert');
    status.dataset.kind = 'error';
    const retry = button('重新加载', 'button', 'button primary');
    retry.addEventListener('click', load);
    status.replaceChildren(element('p', error?.message || '读取买家资料失败，请稍后重试。'), retry);
    content.replaceChildren(status);
  } finally {
    if (current === request) refresh.disabled = false;
  }
}

title.textContent = titleText;
document.title = titleText + ' · 买家端 · LNGMart';
for (const link of document.querySelectorAll('.buyer-tabs a')) {
  link.prepend(icon(tabs[link.dataset.key].icon, 22));
  if (link.dataset.key === active) link.setAttribute('aria-current', 'page');
}
if (detail) {
  back.href = detail.backHref;
  back.setAttribute('aria-label', detail.backLabel);
  back.title = detail.backLabel;
  back.append(icon('chevron'));
  back.hidden = false;
}
refresh.prepend(icon('refresh', 16));
refresh.hidden = false;
refresh.addEventListener('click', () => {
  load();
});
window.addEventListener('pageshow', (event) => {
  if (event.persisted) load();
});
load();
