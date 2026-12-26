import { button, element, formField, formatYuan } from '../ui.js';
import { icon } from '../icons.js';
import { dateLabel, regionLabel } from '../features/location-display.js';
import { openOrderModal, parseFormattedYuanToFen } from './order-modal.js';

const invalidData = '返回的报价数据不完整，请核对课堂服务后重试。';

function validQuote(item) {
  return (
    item &&
    typeof item.id === 'string' &&
    typeof item.code === 'string' &&
    typeof item.sourceSiteName === 'string' &&
    Number.isSafeInteger(item.exFactoryFenPerTon) &&
    Number.isSafeInteger(item.freightFenPerTon) &&
    Number.isSafeInteger(item.deliveredFenPerTon) &&
    item.exFactoryFenPerTon + item.freightFenPerTon === item.deliveredFenPerTon
  );
}

export async function readBuyerQuotes(deliveryAddressId, { signal } = {}) {
  const request = new AbortController();
  const cancel = () => request.abort(signal.reason);
  signal?.throwIfAborted();
  signal?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(() => request.abort(), 8000);
  let response;
  let payload;
  try {
    const query = new URLSearchParams({ deliveryAddressId });
    response = await fetch('/api/quotes?' + query, {
      method: 'GET',
      mode: 'same-origin',
      redirect: 'error',
      headers: { Authorization: 'Bearer classroom-buyer' },
      signal: request.signal,
    });
    payload = await response.json();
    request.signal.throwIfAborted();
  } catch (error) {
    signal?.throwIfAborted();
    if (request.signal.aborted) throw new Error('读取采购报价超时，请重试。');
    if (error instanceof SyntaxError) throw new Error(invalidData);
    throw new Error('无法连接课堂服务，请确认服务已启动后重试。');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }

  if (!response.ok) {
    const message = payload?.error?.message;
    throw new Error(
      typeof message === 'string' && message.trim() ? message : '读取采购报价失败，请重试。',
    );
  }
  if (!Array.isArray(payload?.quotes) || !payload.quotes.every(validQuote)) {
    throw new Error(invalidData);
  }
  return payload;
}

function quoteCard(
  quote,
  { deliveryAddress, account, plannedTons, writable, signal, onOrderCreated } = {},
) {
  const card = element('article', undefined, 'panel buyer-quote-card');

  const header = element('div', undefined, 'quote-card-head');
  const sourceWrap = element('div', undefined, 'quote-source');
  sourceWrap.append(
    element('strong', quote.sourceSiteName),
    element('span', regionLabel(quote.sourceRegion) + ' · ' + quote.sellerName, 'quote-sub'),
  );
  header.append(sourceWrap, element('code', quote.code));

  const delivered = element('div', undefined, 'quote-delivered');
  delivered.append(
    element('span', '到站价（元/吨）', 'quote-delivered-label'),
    element('strong', formatYuan(quote.deliveredFenPerTon), 'quote-delivered-value'),
  );

  const details = element('dl', undefined, 'quote-breakdown');
  for (const [label, value] of [
    ['出厂价', formatYuan(quote.exFactoryFenPerTon) + ' 元/吨'],
    ['每吨运费', formatYuan(quote.freightFenPerTon) + ' 元/吨'],
    ['配送线路', quote.routeCode || '—'],
    ['有效期至', dateLabel(quote.validUntil)],
  ]) {
    const item = element('div');
    item.append(element('dt', label), element('dd', value));
    details.append(item);
  }

  card.append(header, delivered, details);

  if (writable === true && deliveryAddress) {
    const actions = element('div', undefined, 'quote-card-actions');
    const orderButton = button('选此报价下单', 'button', 'button primary');
    orderButton.addEventListener('click', () =>
      openOrderModal({
        quote,
        deliveryAddress,
        account,
        plannedTons,
        signal,
        onOrderCreated,
      }),
    );
    actions.append(orderButton);
    card.append(actions);
  }

  return card;
}

export function renderBuyerQuotes(container, view, { initialAddressId, signal, onOrderCreated }) {
  const addresses = view.deliveryAddresses;
  if (!addresses.length) {
    const empty = element('section', undefined, 'status-panel');
    const link = element('a', '前往买家资料', 'button primary');
    link.href = '/buyer/';
    empty.append(
      element('h2', '暂无可用收货站'),
      element('p', '请先在「资料」中新增收货地，再查看对应到站报价。'),
      link,
    );
    container.replaceChildren(empty);
    return null;
  }

  const chosen = addresses.find((place) => place.id === initialAddressId) ?? addresses[0];
  const currentAccount = view.account
    ? {
        ...view.account,
        availableFen: parseFormattedYuanToFen(view.account.available),
      }
    : null;

  const stationPanel = element('section', undefined, 'panel buyer-station-bar');
  const select = element('select');
  select.name = 'deliveryAddressId';
  for (const address of addresses) {
    const suffix = address.district || address.city || address.code;
    select.add(new Option(address.name + (suffix ? '（' + suffix + '）' : ''), address.id));
  }
  select.value = chosen.id;

  const addressMeta = element('p', '', 'station-address-meta');
  function updateAddressMeta(id) {
    const place = addresses.find((item) => item.id === id);
    addressMeta.textContent = place ? place.address + ' · ' + place.code : '';
  }
  updateAddressMeta(chosen.id);

  const stationHeader = element('div', undefined, 'station-selector-row');
  stationHeader.append(formField('当前收货站', select));
  stationPanel.append(stationHeader, addressMeta);

  if (!view.contract?.active) {
    const warning = element(
      'p',
      '当前购销合同未处于生效状态，暂无法查看可配送报价。',
      'station-contract-warning',
    );
    stationPanel.append(warning);
  }

  const bannerSlot = element('div', undefined, 'buyer-order-banner-slot');
  const results = element('section', undefined, 'buyer-quote-results');
  results.setAttribute('aria-live', 'polite');

  container.replaceChildren(stationPanel, bannerSlot, results);

  function handleOrderCreated(result) {
    if (currentAccount && Number.isSafeInteger(result?.account?.availableFen)) {
      currentAccount.availableFen = result.account.availableFen;
      currentAccount.available = formatYuan(result.account.availableFen);
      if (Number.isSafeInteger(result.account.reservedFen)) {
        currentAccount.reserved = formatYuan(result.account.reservedFen);
      }
      if (Number.isSafeInteger(result.account.totalFen)) {
        currentAccount.total = formatYuan(result.account.totalFen);
      }
    }

    const order = result?.order;
    if (order) {
      const banner = element('div', undefined, 'buyer-order-banner');
      banner.setAttribute('role', 'status');
      const message = element('span');
      const orderCode = element('strong', order.orderNo);
      const balanceSuffix = Number.isSafeInteger(result?.account?.availableFen)
        ? '，当前可用余额 ' + formatYuan(result.account.availableFen) + ' 元。'
        : '。';
      message.append(
        '下单成功！订单号 ',
        orderCode,
        '（预计货款 ' + formatYuan(order.estimatedFen) + ' 元已冻结）' + balanceSuffix,
      );
      const ordersLink = element('a', '查看我的订单', 'text-link');
      ordersLink.href = '/buyer/?page=orders';
      banner.append(message, ordersLink);
      bannerSlot.replaceChildren(banner);
    }

    onOrderCreated?.(result);
  }

  let activeRequest;
  signal?.addEventListener('abort', () => activeRequest?.abort(), { once: true });

  async function loadStation(addressId) {
    activeRequest?.abort();
    const request = new AbortController();
    activeRequest = request;

    const status = element('div', undefined, 'status-panel');
    status.setAttribute('role', 'status');
    status.dataset.kind = 'loading';
    status.textContent = '正在查询该收货站有效报价…';
    results.replaceChildren(status);

    try {
      const data = await readBuyerQuotes(addressId, { signal: request.signal });
      if (request.signal.aborted || signal?.aborted) return;

      if (!data.quotes.length) {
        const empty = element('div', undefined, 'status-panel quote-empty-panel');
        const heading = element('h2', '当前收货站暂无有效报价');
        heading.prepend(icon('tag', 20));
        empty.append(
          heading,
          element(
            'p',
            '卖家尚未针对可配送至本站的启用货源发布报价，或相关货源、线路已停用、报价已过期。可切换其他收货站，或向底部 AI 助手询问其他可用站点的到站报价。',
          ),
        );
        results.replaceChildren(empty);
        return;
      }

      const deliveryAddress = addresses.find((place) => place.id === addressId) ?? chosen;
      const summaryBar = element(
        'p',
        '共 ' + data.quotes.length + ' 条有效报价 · 按到站价从低到高排序',
        'buyer-quote-count',
      );
      const list = element('div', undefined, 'buyer-quote-list');
      for (const quote of data.quotes) {
        list.append(
          quoteCard(quote, {
            deliveryAddress,
            account: currentAccount,
            plannedTons: view.plannedTons,
            writable: view.catalogWritable === true,
            signal,
            onOrderCreated: handleOrderCreated,
          }),
        );
      }
      results.replaceChildren(summaryBar, list);
    } catch (error) {
      if (request.signal.aborted || signal?.aborted) return;
      status.dataset.kind = 'error';
      const retry = button('重新加载', 'button', 'button primary');
      retry.addEventListener('click', () => loadStation(addressId));
      status.replaceChildren(element('p', error.message), retry);
    }
  }

  function selectStation(nextId) {
    if (!addresses.some((place) => place.id === nextId)) return false;
    select.value = nextId;
    updateAddressMeta(nextId);
    const nextUrl = new URL(location.href);
    nextUrl.searchParams.set('page', 'quotes');
    nextUrl.searchParams.set('deliveryAddressId', nextId);
    history.replaceState(history.state, '', nextUrl);
    loadStation(nextId);
    return true;
  }

  select.addEventListener('change', () => {
    selectStation(select.value);
  });

  loadStation(chosen.id);

  return {
    getSelectedAddressId: () => select.value,
    selectStation,
  };
}
