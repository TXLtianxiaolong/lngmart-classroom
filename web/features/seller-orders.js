import {
  button,
  dataTable,
  element,
  formatYuan,
  listToolbar,
  searchControls,
  settlementBasisLabel,
} from '../ui.js';
import { dateLabel, moneyLabel, namedRecord } from './location-display.js';
import { openDeliveryRecordModal, openFulfillModal } from './fulfill-modal.js';
import {
  ORDER_STATUS_LABELS,
  formatTonsHundredths,
  orderStatusBadge,
  parseTonsToHundredths,
} from './order-shared.js';

const EMPTY_ORDERS_MESSAGE = '当前暂无买家订单。买家选价下单后将在此展示待接单订单。';

function formatSettlementTons(order) {
  const hundredths = Number.isSafeInteger(order.settlementTonsHundredths)
    ? order.settlementTonsHundredths
    : parseTonsToHundredths(order.settlementTons);
  if (hundredths !== null) return formatTonsHundredths(hundredths);
  return order.settlementTons == null ? '—' : `${order.settlementTons} 吨`;
}

function tonsCell(order) {
  const plannedText = order.plannedTons == null ? '—' : `${order.plannedTons} 吨`;
  if (order.settlementTons == null && !Number.isSafeInteger(order.settlementTonsHundredths)) {
    return plannedText;
  }
  const stack = element('div', undefined, 'cell-stack');
  stack.append(element('span', plannedText));
  stack.append(element('small', `结算 ${formatSettlementTons(order)}`, 'cell-stack-detail'));
  return stack;
}

function estimatedCell(order) {
  if (order.status === 'COMPLETED') return '已结算 ' + moneyLabel(order.settledFen);
  if (!Number.isSafeInteger(order.settlementFen)) {
    return moneyLabel(order.estimatedFen);
  }
  const stack = element('div', undefined, 'cell-stack');
  stack.append(element('span', moneyLabel(order.settlementFen)));
  stack.append(
    element('small', `预计结算（冻结 ${moneyLabel(order.frozenFen)}）`, 'cell-stack-detail'),
  );
  return stack;
}

async function fetchSellerOrders(requestOptions) {
  const response = await fetch('/api/orders', requestOptions);
  const payload = await response.json().catch(() => null);
  if (requestOptions?.signal?.aborted) return null;
  if (!response.ok) {
    throw new Error(payload?.error?.message || '读取订单列表失败，请重试。');
  }
  return Array.isArray(payload?.orders) ? payload.orders : [];
}

function mergeOrderSnapshot(orders, updatedOrder) {
  if (!updatedOrder?.id) return orders;
  let replaced = false;
  const next = orders.map((item) => {
    if (item.id === updatedOrder.id) {
      replaced = true;
      return { ...item, ...updatedOrder };
    }
    return item;
  });
  return replaced ? next : [updatedOrder, ...next];
}

export async function showSellerOrders(data, requestOptions) {
  const initialOrders = await fetchSellerOrders(requestOptions);
  if (!initialOrders) return [];

  const writable = data?.catalogWritable === true;
  let currentOrders = initialOrders;
  const pendingOrderIds = new Set();

  const { filter, input } = searchControls('搜索订单号、买家、货源地或收货站');
  const statusWrapper = element('label', undefined, 'directory-select');
  const statusSelect = element('select');
  statusSelect.name = 'status';
  statusSelect.add(new Option('全部状态', ''));
  for (const [value, title] of Object.entries(ORDER_STATUS_LABELS)) {
    statusSelect.add(new Option(title, value));
  }
  statusWrapper.append(element('span', '订单状态', 'sr-only'), statusSelect);
  filter.classList.add('directory-filters');
  filter.insertBefore(statusWrapper, filter.querySelector('button'));

  const url = new URL(location.href);
  input.value = url.searchParams.get('q') ?? '';
  statusSelect.value = url.searchParams.get('status') ?? '';
  if (statusSelect.selectedIndex < 0) statusSelect.value = '';

  const statusBanner = element('p', undefined, 'form-result list-banner');
  statusBanner.setAttribute('role', 'status');
  statusBanner.hidden = true;

  function setBanner(kind, message) {
    if (!message) {
      delete statusBanner.dataset.kind;
      statusBanner.textContent = '';
      statusBanner.hidden = true;
      return;
    }
    statusBanner.hidden = false;
    statusBanner.dataset.kind = kind;
    statusBanner.textContent = message;
  }

  async function refreshOrders(fallbackOrder) {
    try {
      const refreshed = await fetchSellerOrders(requestOptions);
      if (refreshed) {
        currentOrders = refreshed;
      } else if (fallbackOrder) {
        currentOrders = mergeOrderSnapshot(currentOrders, fallbackOrder);
      }
    } catch {
      if (fallbackOrder) {
        currentOrders = mergeOrderSnapshot(currentOrders, fallbackOrder);
      }
    }
    applyFilters();
  }

  async function submitTransition(order, actionPath, { pendingText, successMessage, failMessage }) {
    if (pendingOrderIds.has(order.id)) return;
    pendingOrderIds.add(order.id);
    applyFilters();

    try {
      const response = await fetch(`/api/orders/${encodeURIComponent(order.id)}/${actionPath}`, {
        method: 'POST',
        headers: {
          ...requestOptions?.headers,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({}),
        signal: requestOptions?.signal,
      });
      const payload = await response.json().catch(() => null);
      if (requestOptions?.signal?.aborted) return;
      if (!response.ok) {
        throw new Error(payload?.error?.message || failMessage);
      }
      const updated = payload?.order ?? order;
      setBanner('success', successMessage(updated));
      pendingOrderIds.delete(order.id);
      await refreshOrders(updated);
    } catch (error) {
      if (requestOptions?.signal?.aborted) return;
      pendingOrderIds.delete(order.id);
      const message =
        error instanceof TypeError ? '无法连接课堂服务，请确认服务正在运行后重试。' : error.message;
      setBanner('error', message || `${pendingText}失败，请重试。`);
      applyFilters();
    }
  }

  function actionsCell(order) {
    const busy = pendingOrderIds.has(order.id);

    if (order.status === 'PENDING_ACCEPTANCE') {
      if (!writable) return element('span', '仅查看', 'list-hint');
      const acceptButton = button(busy ? '接单中…' : '接单', 'button', 'button primary compact');
      acceptButton.disabled = busy;
      acceptButton.addEventListener('click', () => {
        acceptButton.disabled = true;
        submitTransition(order, 'accept', {
          pendingText: '接单',
          successMessage: (updated) => `订单 ${updated.orderNo} 已接单。`,
          failMessage: '接单失败，请刷新后重试。',
        });
      });
      return acceptButton;
    }

    if (order.status === 'ACCEPTED') {
      if (!writable) return element('span', '仅查看', 'list-hint');
      const startButton = button(busy ? '提交中…' : '开始配送', 'button', 'button primary compact');
      startButton.disabled = busy;
      startButton.addEventListener('click', () => {
        startButton.disabled = true;
        submitTransition(order, 'start', {
          pendingText: '开始配送',
          successMessage: (updated) => `订单 ${updated.orderNo} 已开始配送。`,
          failMessage: '开始配送失败，请刷新后重试。',
        });
      });
      return startButton;
    }

    if (order.status === 'IN_FULFILLMENT') {
      if (!writable) return element('span', '仅查看', 'list-hint');
      const fulfillButton = button('提交装卸凭证', 'button', 'button primary compact');
      fulfillButton.addEventListener('click', () => {
        openFulfillModal(order, requestOptions, {
          onSubmitted: async (updatedOrder) => {
            const target = updatedOrder ?? order;
            const summaryParts = [
              settlementBasisLabel(target.settlementBasis),
              `本单结算量 ${formatSettlementTons(target)}`,
            ];
            if (Number.isSafeInteger(target.settlementFen)) {
              summaryParts.push(`预计结算货款 ${formatYuan(target.settlementFen)} 元`);
            }
            setBanner(
              'success',
              `订单 ${target.orderNo} 已提交装卸凭证，进入「待买家确认」（${summaryParts.join('，')}）。`,
            );
            await refreshOrders(target);
          },
        });
      });
      return fulfillButton;
    }

    if (order.status === 'PENDING_SELLER_CONFIRM' && writable) {
      const confirm = button('确认结算', 'button', 'button primary compact');
      confirm.addEventListener('click', () => {
        openDeliveryRecordModal(order, requestOptions, async (updated) => {
          setBanner(
            'success',
            `订单 ${updated.orderNo} 已完成结算，实扣 ${formatYuan(updated.settledFen)} 元。`,
          );
          await refreshOrders(updated);
        });
      });
      return confirm;
    }

    if (order.status === 'PENDING_BUYER_CONFIRM') {
      const recordButton = button('查看交货记录', 'button', 'button compact');
      recordButton.addEventListener('click', () => openDeliveryRecordModal(order, requestOptions));
      if (!writable) return recordButton;

      const editButton = button('修改凭证', 'button', 'button primary compact');
      editButton.addEventListener('click', () => {
        openFulfillModal(order, requestOptions, {
          mode: 'edit',
          onSubmitted: async (updatedOrder) => {
            const target = updatedOrder ?? order;
            const summaryParts = [
              settlementBasisLabel(target.settlementBasis),
              `本单结算量 ${formatSettlementTons(target)}`,
            ];
            if (Number.isSafeInteger(target.settlementFen)) {
              summaryParts.push(`预计结算货款 ${formatYuan(target.settlementFen)} 元`);
            }
            setBanner(
              'success',
              `订单 ${target.orderNo} 装卸凭证已更新（${summaryParts.join('，')}）。`,
            );
            await refreshOrders(target);
          },
        });
      });

      const group = element('div', undefined, 'table-actions');
      group.append(editButton, recordButton);
      return group;
    }

    if (order.fulfilledAt) {
      const recordButton = button('查看交货记录', 'button', 'button compact');
      recordButton.addEventListener('click', () => openDeliveryRecordModal(order, requestOptions));
      return recordButton;
    }

    return element('span', writable ? '—' : '仅查看', 'list-hint');
  }

  function buildRows(orders) {
    return orders.map((order) => ({
      orderNo: order.orderNo,
      status: order.status,
      statusBadge: orderStatusBadge(order.status),
      buyerName: order.buyerName,
      sourceSiteName: order.sourceSiteName,
      sourceSiteCode: order.sourceSiteCode,
      source: namedRecord(order.sourceSiteName, order.sourceSiteCode),
      deliveryAddressName: order.deliveryAddressName,
      deliveryAddressCode: order.deliveryAddressCode,
      destination: order.deliveryAddressName,
      tons: tonsCell(order),
      unitPrice: moneyLabel(order.deliveredFenPerTon),
      estimated: estimatedCell(order),
      requiredArrival: dateLabel(order.requiredArrivalAt),
      createdAt: dateLabel(order.createdAt),
      actions: actionsCell(order),
    }));
  }

  const { panel, update } = dataTable({
    label: '订单履约列表',
    className: 'directory-panel seller-orders-panel',
    columns: [
      { key: 'orderNo', label: '订单号', className: 'code-column' },
      { key: 'statusBadge', label: '状态' },
      { key: 'buyerName', label: '买家企业' },
      { key: 'source', label: '货源地', className: 'site-column' },
      { key: 'destination', label: '收货站' },
      { key: 'tons', label: '采购吨数', amount: true },
      { key: 'unitPrice', label: '到站价（元/吨）', amount: true },
      { key: 'estimated', label: '预计/结算货款（元）', amount: true },
      { key: 'requiredArrival', label: '要求到站', className: 'date-column' },
      { key: 'createdAt', label: '下单时间', className: 'date-column' },
      { key: 'actions', label: '履约操作', className: 'actions-column' },
    ],
    rows: [],
    emptyMessage: EMPTY_ORDERS_MESSAGE,
  });

  function applyFilters() {
    const query = input.value.trim().toLocaleLowerCase('zh-CN');
    const selectedStatus = statusSelect.value;
    const matches = currentOrders.filter((order) => {
      const searchText = [
        order.orderNo,
        order.buyerName,
        order.sourceSiteName,
        order.sourceSiteCode,
        order.deliveryAddressName,
        order.deliveryAddressCode,
      ]
        .filter(Boolean)
        .join(' ')
        .toLocaleLowerCase('zh-CN');
      return searchText.includes(query) && (!selectedStatus || order.status === selectedStatus);
    });
    const hasFilters = Boolean(query || selectedStatus);
    update(
      buildRows(matches),
      hasFilters ? '未找到匹配记录，请调整搜索条件。' : EMPTY_ORDERS_MESSAGE,
    );
    for (const [name, value] of [
      ['q', input.value.trim()],
      ['status', selectedStatus],
    ]) {
      if (value) url.searchParams.set(name, value);
      else url.searchParams.delete(name);
    }
    history.replaceState(history.state, '', url);
  }

  filter.addEventListener('submit', (event) => {
    event.preventDefault();
    applyFilters();
  });
  filter.addEventListener('reset', (event) => {
    event.preventDefault();
    input.value = '';
    statusSelect.value = '';
    applyFilters();
  });
  statusSelect.addEventListener('change', () => applyFilters());

  const toolbar = listToolbar('销售订单', filter);
  if (!writable) {
    const heading = toolbar.querySelector('h2');
    if (heading) {
      const headingGroup = element('div', undefined, 'page-heading-main');
      headingGroup.append(heading, element('span', '当前实例为只读模式，仅供查看', 'list-hint'));
      toolbar.prepend(headingGroup);
    }
  }

  panel.prepend(toolbar, statusBanner);
  applyFilters();
  return [panel];
}
