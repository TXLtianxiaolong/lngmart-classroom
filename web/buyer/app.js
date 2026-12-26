import { element, button, formatYuan, showBalance } from '../ui.js';
import { icon } from '../icons.js';
import { ambient, countUp, entrance, toast } from '../features/living.js';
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
import { renderOrders } from './orders.js';
import { tradingRequest, TradingRequestError } from './trading-api.js';
import { bpLabel, orderStatusBadge, settlementBasisLabel, yuanLabel } from './trading-ui.js';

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
const quoteConfirm = active === 'quotes' && Boolean(params.get('quoteId'));
const orderDetail = active === 'orders' && Boolean(params.get('id'));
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
    // 账户三值 countUp 后停住（可用 / 总 / 冻结），与运营端同一份课堂库读数。
    const values = section.querySelectorAll('.balances dd');
    const fen = view.accountFen;
    if (fen && values.length === 3) {
      const targets = [fen.availableFen, fen.totalFen, fen.reservedFen];
      values.forEach((dd, index) =>
        countUp(dd, targets[index], { duration: 900, format: (n) => formatYuan(n) }),
      );
    }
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

// 任务 3.1：合同摘要只读（口径 / 允差 / 途损归属），与后端 /api/contract 同源。
async function contractSummaryCard(signal) {
  try {
    const { contract } = await tradingRequest('/api/contract', { signal });
    return infoCard(
      '合同摘要（只读）',
      [
        [
          '合同状态',
          badge(contract.status === 'ACTIVE' ? '生效中' : '待核对', contract.status === 'ACTIVE'),
        ],
        ['结算口径', settlementBasisLabel(contract.settlementBasis)],
        ['允差', bpLabel(contract.toleranceBp)],
        ['途损归属', contract.lossNote],
        ['到期日', contract.expiresAt ? contract.expiresAt.slice(0, 10) : '待核对'],
      ],
      'book',
    );
  } catch (error) {
    if (error instanceof TradingRequestError && error.status === 404) {
      return infoCard('合同摘要（只读）', [['合同', '暂无课堂合同，请联系运营同学。']], 'book');
    }
    const panel = element('section', undefined, 'panel detail-card');
    panel.append(
      element('h2', '合同摘要（只读）'),
      element('p', error.message, 'trade-notice danger'),
    );
    const retry = button('重新加载', 'button', 'button compact');
    retry.addEventListener('click', load);
    panel.append(retry);
    return panel;
  }
}

// 任务 3.1：在途冻结明细（bootstrap.frozenOrders），逐单可核对、合计与冻结金额一致。
function frozenOrdersPanel(view) {
  const rows = view.frozenOrders ?? [];
  const panel = element('section', undefined, 'panel addresses frozen-orders');
  const heading = element('h2', '在途冻结明细');
  heading.prepend(icon('wallet'));
  heading.append(element('small', rows.length + ' 单'));
  panel.append(heading);
  if (!rows.length) {
    panel.append(element('p', '暂无在途冻结。下单后冻结明细会显示在这里。', 'address-empty'));
    return panel;
  }
  for (const row of rows) {
    const link = element('a', undefined, 'address-row');
    link.href = '/buyer/?page=orders&id=' + encodeURIComponent(row.id);
    const body = element('div');
    body.append(
      element('strong', row.orderNo),
      element('span', '冻结 ' + yuanLabel(row.frozenFen)),
    );
    link.append(body, orderStatusBadge(row.status), icon('chevron', 18));
    panel.append(link);
  }
  const total = rows.reduce((sum, row) => sum + row.frozenFen, 0);
  panel.append(
    element('p', '合计冻结 ' + yuanLabel(total) + '（与上方冻结金额一致）', 'frozen-total'),
  );
  return panel;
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

async function renderProfile(view, signal) {
  const panels = element('div', undefined, 'profile-sections');
  panels.append(
    qualifications(view),
    await contractSummaryCard(signal),
    frozenOrdersPanel(view),
    addresses(view),
  );
  const overview = summary(view);
  content.replaceChildren(overview, panels);
  entrance([overview, ...panels.children], { stagger: 90, delay: 80 });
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
async function load() {
  current?.abort();
  const request = new AbortController();
  current = request;
  refresh.disabled = true;
  const status = element('div', undefined, 'status-panel');
  status.setAttribute('role', 'status');
  status.dataset.kind = 'loading';
  status.append(element('p', '正在读取' + (quoteConfirm ? '报价与账户' : tab.title) + '…'));
  const skeleton = element('div', undefined, 'loading-skeleton');
  skeleton.setAttribute('aria-hidden', 'true');
  for (const width of ['72%', '54%', '88%']) {
    const bar = element('div', undefined, 'lv-skel');
    bar.style.width = width;
    skeleton.append(bar);
  }
  status.append(skeleton);
  content.replaceChildren(status);
  try {
    const context = { content, params, signal: request.signal, reload: load };
    if (detail || active === 'profile') {
      const view = await readBuyerProfile({ signal: request.signal });
      if (request.signal.aborted) return;
      if (detail) renderAddress(view, request.signal);
      else await renderProfile(view, request.signal);
    } else if (active === 'quotes') {
      await renderQuotes(context);
    } else {
      await renderOrders(context);
    }
    if (request.signal.aborted) return;
  } catch (error) {
    if (request.signal.aborted) return;
    status.dataset.kind = 'error';
    const retry = button('重新加载', 'button', 'button primary');
    retry.addEventListener('click', load);
    status.replaceChildren(element('p', error.message), retry);
    toast(error.message, 'err');
  } finally {
    if (current === request) refresh.disabled = false;
  }
}

title.textContent = quoteConfirm
  ? '下单确认'
  : orderDetail
    ? '订单详情'
    : detail
      ? '收货地详情'
      : tab.title;
document.title = title.textContent + ' · 买家端 · LNGMart';
for (const link of document.querySelectorAll('.buyer-tabs a')) {
  link.prepend(icon(tabs[link.dataset.key].icon, 22));
  if (link.dataset.key === active) link.setAttribute('aria-current', 'page');
}
if (detail || quoteConfirm || orderDetail) {
  back.append(icon('chevron'));
  back.hidden = false;
  back.setAttribute('aria-label', '返回' + tab.title);
  if (quoteConfirm) {
    const query = new URLSearchParams({ page: 'quotes' });
    if (params.get('addressId')) query.set('addressId', params.get('addressId'));
    back.href = '/buyer/?' + query;
  } else if (orderDetail) {
    back.href = '/buyer/?page=orders';
  }
}
ambient();
refresh.prepend(icon('refresh', 16));
refresh.hidden = false;
refresh.addEventListener('click', load);
window.addEventListener('pageshow', (event) => {
  if (event.persisted) load();
});
load();
