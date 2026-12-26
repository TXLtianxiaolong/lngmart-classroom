import { button, element, formatYuan, settlementBasisLabel } from '../ui.js';
import { icon } from '../icons.js';
import { dateLabel } from '../features/location-display.js';
import { formatTons, formatTonsDiff, orderStatusBadge } from '../features/order-shared.js';

const invalidData = '返回的订单数据不完整，请核对课堂服务后重试。';

const fulfillmentSteps = [
  { key: 'PENDING_ACCEPTANCE', label: '待接单' },
  { key: 'ACCEPTED', label: '已接单' },
  { key: 'IN_FULFILLMENT', label: '履约中' },
  { key: 'PENDING_BUYER_CONFIRM', label: '买家确认' },
  { key: 'PENDING_SELLER_CONFIRM', label: '卖家结算' },
];

function validOrder(item) {
  return (
    item &&
    typeof item.id === 'string' &&
    typeof item.orderNo === 'string' &&
    typeof item.status === 'string' &&
    typeof item.sourceSiteName === 'string' &&
    typeof item.deliveryAddressName === 'string' &&
    Number.isSafeInteger(item.deliveredFenPerTon) &&
    Number.isSafeInteger(item.estimatedFen) &&
    Number.isFinite(item.plannedTons)
  );
}

function amountBandLabel(status) {
  if (status === 'COMPLETED') return '实际扣款';
  if (status === 'CANCELLED') return '原预计货款';
  return '预计货款（已冻结）';
}

function orderProgress(status) {
  if (status === 'CANCELLED') {
    return element('p', '订单已取消，配送进度已终止。', 'order-progress-cancelled');
  }

  const allDone = status === 'COMPLETED';
  const currentIndex = allDone
    ? fulfillmentSteps.length
    : fulfillmentSteps.findIndex((step) => step.key === status);

  const list = element('ol', undefined, 'order-progress');
  list.setAttribute('aria-label', '配送进度');

  fulfillmentSteps.forEach((step, index) => {
    const isDone = allDone || (currentIndex >= 0 && index < currentIndex);
    const isCurrent = !allDone && index === currentIndex;
    const classes = ['order-progress-step'];
    if (isDone) classes.push('is-done');
    if (isCurrent) classes.push('is-current');

    const item = element('li', undefined, classes.join(' '));
    if (isCurrent) item.setAttribute('aria-current', 'step');

    const dot = element('span', isDone ? '✓' : String(index + 1), 'order-progress-dot');
    dot.setAttribute('aria-hidden', 'true');
    const label = element('span', step.label, 'order-progress-label');
    item.append(dot, label);
    list.append(item);
  });

  return list;
}

function orderDeliveryBox(order, confirm) {
  const hasFulfilled = order.fulfilledAt != null;
  const hasProgressMeta =
    order.acceptedAt != null ||
    order.startedAt != null ||
    Boolean(order.vehiclePlate) ||
    Boolean(order.sealNo);

  if (!hasFulfilled && !hasProgressMeta) return null;

  const box = element(
    'section',
    undefined,
    hasFulfilled ? 'order-delivery-box' : 'order-delivery-box order-delivery-progress',
  );
  box.setAttribute('aria-label', hasFulfilled ? '交货与结算核对' : '履约进度记录');

  const head = element('div', undefined, 'order-delivery-head');
  head.append(element('h3', hasFulfilled ? '交货与结算核对' : '履约进度记录'));
  if (order.settlementBasis) {
    head.append(
      element('span', settlementBasisLabel(order.settlementBasis), 'order-settlement-pill'),
    );
  }
  box.append(head);

  const completed = order.status === 'COMPLETED';

  if (hasFulfilled && !completed) {
    const highlight = element('div', undefined, 'order-settlement-highlight');
    const highlightMeta = element('div', undefined, 'order-settlement-meta');
    highlightMeta.append(
      element('span', '预计结算货款', 'order-settlement-label'),
      element(
        'span',
        settlementBasisLabel(order.settlementBasis) +
          ' · 本单结算量 ' +
          formatTons(order.settlementTons, order.settlementTonsHundredths),
        'order-settlement-sub',
      ),
    );
    const settlementValue = Number.isSafeInteger(order.settlementFen)
      ? formatYuan(order.settlementFen) + ' 元'
      : '—';
    highlight.append(highlightMeta, element('strong', settlementValue, 'order-settlement-value'));
    box.append(highlight);
  }

  const fields = [];
  if (hasFulfilled) {
    if (order.buyerConfirmedAt)
      fields.push(['买家确认时间', dateLabel(order.buyerConfirmedAt), false]);
    if (completed) {
      fields.push(['卖家确认时间', dateLabel(order.sellerConfirmedAt), false]);
      fields.push(['已解除冻结', formatYuan(order.estimatedFen) + ' 元', false]);
    }
    fields.push(
      ['实际装货净重', formatTons(order.loadedTons, order.loadedTonsHundredths), false],
      ['实际卸货净重', formatTons(order.unloadedTons, order.unloadedTonsHundredths), false],
      ['装卸吨差', formatTonsDiff(order.loadedTonsHundredths, order.unloadedTonsHundredths), false],
      ['合同结算方式', settlementBasisLabel(order.settlementBasis), false],
      ['本单结算量', formatTons(order.settlementTons, order.settlementTonsHundredths), false],
      ['装货凭证号', order.loadingVoucherNo || '—', false],
      ['卸货凭证号', order.unloadingVoucherNo || '—', false],
    );
  }

  if (order.vehiclePlate) fields.push(['车牌号', order.vehiclePlate, false]);
  if (order.sealNo) fields.push(['铅封号', order.sealNo, false]);
  if (order.acceptedAt) fields.push(['接单时间', dateLabel(order.acceptedAt), false]);
  if (order.startedAt) fields.push(['发车时间', dateLabel(order.startedAt), false]);
  if (order.fulfilledAt) fields.push(['提交交货时间', dateLabel(order.fulfilledAt), false]);
  if (order.fulfillmentNote) fields.push(['履约备注', order.fulfillmentNote, true]);

  if (fields.length > 0) {
    const grid = element('dl', undefined, 'order-delivery-grid');
    for (const [label, value, wide] of fields) {
      const item = element('div', undefined, wide ? 'order-delivery-wide' : undefined);
      item.append(element('dt', label), element('dd', value));
      grid.append(item);
    }
    box.append(grid);
  }

  if (completed) {
    box.append(element('p', '本单冻结已解除，货款已扣除。', 'order-freeze-note'));
  } else if (order.status !== 'CANCELLED') {
    const next =
      order.status === 'PENDING_SELLER_CONFIRM'
        ? '收货记录已确认，等待卖家结算。'
        : '双方确认后按结算量扣款。';
    box.append(
      element('p', `本单仍冻结 ${formatYuan(order.frozenFen)} 元。${next}`, 'order-freeze-note'),
    );
  }
  if (order.status === 'PENDING_BUYER_CONFIRM' && confirm) {
    const submit = button('确认收货记录', 'button', 'button primary');
    const result = element('p', undefined, 'form-result');
    result.setAttribute('role', 'alert');
    result.dataset.kind = 'error';
    submit.addEventListener('click', async () => {
      submit.disabled = true;
      submit.textContent = '确认中…';
      result.textContent = '';
      try {
        await confirm();
      } catch (error) {
        result.textContent = error.message;
        submit.disabled = false;
        submit.textContent = '确认收货记录';
      }
    });
    box.append(submit, result);
  }
  return box;
}

export async function readBuyerOrders({ signal } = {}) {
  const request = new AbortController();
  const cancel = () => request.abort(signal.reason);
  signal?.throwIfAborted();
  signal?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(() => request.abort(), 8000);
  let response;
  let payload;
  try {
    response = await fetch('/api/orders', {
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
    if (request.signal.aborted) throw new Error('读取我的订单超时，请重试。');
    if (error instanceof SyntaxError) throw new Error(invalidData);
    throw new Error('无法连接课堂服务，请确认服务已启动后重试。');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }

  if (!response.ok) {
    const message = payload?.error?.message;
    throw new Error(
      typeof message === 'string' && message.trim() ? message : '读取我的订单失败，请重试。',
    );
  }
  if (!Array.isArray(payload?.orders) || !payload.orders.every(validOrder)) {
    throw new Error(invalidData);
  }
  return payload;
}

function orderCard(order, confirm) {
  const card = element('article', undefined, 'panel buyer-order-card');

  const header = element('div', undefined, 'order-card-head');
  header.append(element('code', order.orderNo), orderStatusBadge(order.status));

  const routeHeadline = element(
    'p',
    order.sourceSiteName + ' → ' + order.deliveryAddressName,
    'order-card-route',
  );

  const progress = orderProgress(order.status);

  const amountBand = element('div', undefined, 'order-amount-band');
  amountBand.append(
    element('span', amountBandLabel(order.status), 'order-amount-label'),
    element(
      'strong',
      formatYuan(order.status === 'COMPLETED' ? order.settledFen : order.estimatedFen) + ' 元',
      'order-amount-value',
    ),
  );

  const deliveryBox = orderDeliveryBox(order, confirm);

  const details = element('dl', undefined, 'order-breakdown');
  const codeText = [order.quoteCode, order.routeCode].filter(Boolean).join(' · ') || '—';
  const fields = [
    ['采购吨数', String(order.plannedTons) + ' 吨', false],
    ['锁定到站价', formatYuan(order.deliveredFenPerTon) + ' 元/吨', false],
    ['要求到站时间', dateLabel(order.requiredArrivalAt), false],
    ['下单时间', dateLabel(order.createdAt), false],
    ['报价 / 线路', codeText, true],
  ];
  for (const [label, value, wide] of fields) {
    const item = element('div', undefined, wide ? 'order-breakdown-wide' : undefined);
    item.append(element('dt', label), element('dd', value));
    details.append(item);
  }

  card.append(header, routeHeadline, progress, amountBand);
  if (deliveryBox) card.append(deliveryBox);
  card.append(details);
  return card;
}

export async function renderBuyerOrders(container, { signal } = {}) {
  const data = await readBuyerOrders({ signal });
  if (signal?.aborted) return;

  if (!data.orders.length) {
    const empty = element('section', undefined, 'status-panel order-empty-panel');
    const heading = element('h2', '暂无采购订单');
    heading.prepend(icon('order', 20));
    const link = element('a', '前往采购报价', 'button primary');
    link.href = '/buyer/?page=quotes';
    empty.append(heading, element('p', '请前往「报价」选择收货站和有效报价下单。'), link);
    container.replaceChildren(empty);
    return;
  }

  const summaryBar = element(
    'p',
    '共 ' + data.orders.length + ' 笔订单 · 按下单时间倒序',
    'buyer-order-count',
  );
  const list = element('div', undefined, 'buyer-order-list');
  for (const order of data.orders) {
    async function confirm() {
      let response, payload;
      try {
        response = await fetch(`/api/orders/${encodeURIComponent(order.id)}/buyer-confirm`, {
          method: 'POST',
          headers: { Authorization: 'Bearer classroom-buyer' },
          signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
        });
        payload = await response.json();
      } catch {
        if (signal.aborted) return;
        throw new Error('未能读取确认结果，请刷新订单核对后重试。');
      }
      if (signal.aborted) return;
      if (!response.ok) throw new Error(payload.error.message);
      const updated = orderCard(payload.order);
      const banner = element('p', '收货记录已确认，等待卖家结算。', 'buyer-order-banner');
      banner.setAttribute('role', 'status');
      updated.prepend(banner);
      card.replaceWith(updated);
    }
    const card = orderCard(order, data.writable ? confirm : null);
    list.append(card);
  }
  container.replaceChildren(summaryBar, list);
}
