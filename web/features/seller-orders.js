import { element } from '../ui.js';
import {
  CLOSE_REASON_LABELS,
  ORDER_STATUS_META,
  TRANSIT_TYPE_LABELS,
  errorMessage,
  formatDateTime,
  formatDiffRate,
  formatTons,
  formatYuan,
  kgToTonsInput,
  orderStatusLabel,
  parseTonsInput,
  settlementBasisLabel,
  tradeApi,
} from '../trading-common.js';
import {
  actionButton,
  authorizedImage,
  badge,
  card,
  confirmAction,
  confirmDialog,
  emptyBlock,
  errorBlock,
  field,
  input,
  kv,
  loadingBlock,
  notice,
  orderBadge,
  pickupBadge,
  priceBreakdown,
  reportBadge,
  select,
  setNotice,
  stat,
  textarea,
  timeline,
  withBusy,
} from './trading-ui.js';

// Shown once after a successful action re-reads the page through loadPage().
let flash = null;

const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const HISTORY_LABELS = {
  CREATE: '新增报备',
  UPDATE: '修改报备',
  SUBMIT: '提交报备',
  VERIFY: '核验通过',
  REJECT: '驳回',
  RESUBMIT: '重新提交',
};
const EVENT_LABELS = {
  CREATED: '提交订单',
  ORDER_CREATED: '提交订单',
  ACCEPTED: '卖家接单',
  ORDER_ACCEPTED: '卖家接单',
  STARTED: '开始履约',
  ORDER_STARTED: '开始履约',
  SUBMITTED: '提交交割资料',
  DELIVERY_SUBMITTED: '提交交割资料',
  BUYER_CONFIRMED: '买家确认收货',
  BUYER_RETURNED: '买家退回',
  RETURNED: '买家退回',
  FINAL_CONFIRMED: '卖家最终确认',
  COMPLETED: '订单完成',
  OPS_CLOSE: '运营强制关闭',
  OPS_CLOSED: '运营强制关闭',
  ACCEPT_TIMEOUT: '接单超时关闭',
  CLOSED_TIMEOUT: '接单超时关闭',
  CLOSED: '订单关闭',
  OPS_PROXY_CONFIRM: '运营代最终确认',
  PROXY_CONFIRMED: '运营代最终确认',
};

function orderUrl(orderNo) {
  const search = new URLSearchParams({ page: 'seller-orders' });
  if (orderNo) search.set('order', orderNo);
  return '/?' + search.toString();
}

function codeNode(text) {
  return element('code', text ?? '—', 'trade-code');
}

function validateReason(value, max, label = '原因') {
  const text = String(value ?? '').trim();
  if (text.length < 1) return `请填写${label}（1–${max} 字）。`;
  if (text.length > max) return `${label}不能超过 ${max} 字。`;
  return null;
}

function imageProblem(file) {
  if (!file) return '请选择图片文件。';
  if (!IMAGE_TYPES.includes(file.type)) {
    return `「${file.name}」不是支持的图片类型，仅支持 JPEG、PNG、WebP。`;
  }
  if (file.size <= 0) return `「${file.name}」是空文件，请重新选择。`;
  if (file.size > MAX_IMAGE_BYTES) return `「${file.name}」超过 5 MB 限制。`;
  return '';
}

// Backend notice fields are arrays of strings; tolerate a single string as well.
function noticeText(value) {
  if (Array.isArray(value)) return value.filter(Boolean).join('；');
  return value ? String(value) : '';
}

// Builds a readable line for an order_events row using its detail object.
function timelineDetailText(entry) {
  const detail = entry?.detail && typeof entry.detail === 'object' ? entry.detail : null;
  if (!detail) {
    const text = entry?.desc ?? entry?.description ?? entry?.detail ?? entry?.note ?? '';
    return typeof text === 'string' ? text : '';
  }
  switch (entry.type) {
    case 'SUBMITTED':
      return detail.version != null ? `交割版本 v${detail.version}` : '';
    case 'BUYER_CONFIRMED':
      return [
        detail.version != null ? `确认版本 v${detail.version}` : '',
        detail.acknowledged ? '已勾选阅知超差/铅封异常' : '',
      ]
        .filter(Boolean)
        .join('；');
    case 'BUYER_RETURNED':
      return [
        detail.reason ? `退回原因：${detail.reason}` : '',
        detail.version != null ? `被退回版本 v${detail.version}` : '',
      ]
        .filter(Boolean)
        .join('；');
    case 'FINAL_CONFIRMED':
      return detail.version != null ? `完成版本 v${detail.version}` : '';
    case 'OPS_PROXY_CONFIRMED':
      return [
        detail.version != null ? `完成版本 v${detail.version}` : '',
        detail.reason ? `代确认原因：${detail.reason}` : '',
      ]
        .filter(Boolean)
        .join('；');
    case 'OPS_CLOSED':
      return detail.reason ? `运营关闭原因：${detail.reason}` : '';
    default:
      return '';
  }
}

function regionText(value) {
  if (!value) return null;
  if (typeof value === 'string') return value;
  if (typeof value === 'object') {
    return (
      [value.province, value.city, value.district, value.name].filter(Boolean).join(' ') || null
    );
  }
  return null;
}

// Seller order views may expose delivery/source info flat or nested; read both shapes.
function orderPlace(order) {
  const delivery =
    order?.deliveryAddress && typeof order.deliveryAddress === 'object'
      ? order.deliveryAddress
      : {};
  const source = order?.sourceSite && typeof order.sourceSite === 'object' ? order.sourceSite : {};
  const flatDeliveryAddress =
    typeof order?.deliveryAddress === 'string' ? order.deliveryAddress : null;
  return {
    deliveryName: order?.deliveryName ?? delivery.name ?? null,
    deliveryAddress:
      flatDeliveryAddress ??
      order?.deliveryAddressText ??
      delivery.address ??
      delivery.detail ??
      null,
    deliveryRegion:
      regionText(order?.deliveryRegion) ??
      regionText(delivery.region) ??
      regionText(delivery) ??
      null,
    sourceSiteName: order?.sourceSiteName ?? source.name ?? null,
    sourceSiteAddress: order?.sourceSiteAddress ?? source.address ?? null,
  };
}

function closeTextOf(order) {
  return order?.closeReasonText ?? order?.closeReasonDetail ?? order?.closeReasonNote ?? '';
}

function closedNotice(order) {
  const detail = closeTextOf(order);
  let head;
  if (order.closeReason === 'ACCEPT_TIMEOUT') head = '订单因接单超时自动关闭';
  else if (order.closeReason === 'OPS_CLOSE') head = '订单已被运营强制关闭';
  else head = '订单已关闭';
  return notice(
    'warn',
    `${head}${detail ? '，原因说明：' + detail : ''}。买家冻结资金已解冻，报价占用已释放，不扣款。`,
  );
}

function attachmentList(value) {
  if (!value) return [];
  const list = Array.isArray(value) ? value.filter(Boolean) : [value];
  return list.map((item) => {
    if (item && typeof item === 'object') return item;
    return { id: item, url: '/api/attachments/' + encodeURIComponent(item) };
  });
}

function ticketAttachments(ticket) {
  const direct = attachmentList(ticket?.photos ?? ticket?.photoAttachments ?? ticket?.attachments);
  if (direct.length) return direct;
  const ids = Array.isArray(ticket?.photoIds) ? ticket.photoIds : [];
  return ids
    .filter((id) => id != null)
    .map((id) =>
      typeof id === 'object' ? id : { id, url: '/api/attachments/' + encodeURIComponent(id) },
    );
}

function photoGrid(role, attachments, alt, signal) {
  const grid = element('div', undefined, 'trade-photo-grid');
  for (const attachment of attachments) {
    grid.append(authorizedImage(role, attachment, { alt, signal }));
  }
  return grid;
}

function ticketsView(label, tickets, env) {
  const wrap = element('div', undefined, 'trade-stack-sm');
  if (!tickets.length) {
    wrap.append(element('p', `${label}：暂无。`, 'trade-small'));
    return wrap;
  }
  const list = element('ul', undefined, 'trade-history');
  for (const ticket of tickets) {
    const li = element('li');
    li.append(element('strong', `${label} ${ticket.ticketNo ?? '—'}`));
    li.append(element('span', ticket.description || '无说明'));
    const photos = ticketAttachments(ticket);
    if (photos.length) li.append(photoGrid('seller', photos, `${label}照片`, env.signal));
    else li.append(element('span', '未上传照片', 'trade-small'));
    list.append(li);
  }
  wrap.append(list);
  return wrap;
}

function tradeStep(title, { status = null, done = false, pending = false } = {}) {
  const step = element(
    'section',
    undefined,
    'trade-step' + (done ? ' done' : pending ? ' pending' : ''),
  );
  const head = element('h4');
  head.append(element('span', title));
  if (status) head.append(status);
  step.append(head);
  return step;
}

function isTripLoaded(trip) {
  return (
    trip?.loadedAt != null ||
    (Number.isSafeInteger(trip?.loadedWeightKg) && trip.loadedWeightKg > 0)
  );
}

function isTripSealed(trip) {
  return trip?.sealAt != null || Boolean(trip?.sealNo);
}

function tripArrived(trip, isDelivery) {
  if (!isDelivery) return false;
  if (trip?.arrivedAt != null) return true;
  const events = Array.isArray(trip?.transitEvents) ? trip.transitEvents : [];
  return events.some((event) => event?.type === 'ARRIVE');
}

function isTripSealChecked(trip) {
  return trip?.sealCheckResult === 'NORMAL' || trip?.sealCheckResult === 'ABNORMAL';
}

function isTripUnloaded(trip) {
  return (
    trip?.unloadedAt != null ||
    (Number.isSafeInteger(trip?.unloadedWeightKg) && trip.unloadedWeightKg > 0)
  );
}

function editToggle(label, buildForm) {
  const wrap = element('div', undefined, 'trade-stack-sm');
  const actions = element('div', undefined, 'trade-actions');
  const button = actionButton(label);
  const host = element('div');
  let open = false;
  button.addEventListener('click', () => {
    open = !open;
    button.textContent = open ? '收起' : label;
    if (open) host.replaceChildren(buildForm());
    else host.replaceChildren();
  });
  actions.append(button);
  wrap.append(actions, host);
  return wrap;
}

async function uploadAttachment({ orderNo, tripId, purpose, file, signal }) {
  const attachment = await tradeApi(
    'seller',
    `/api/orders/${encodeURIComponent(orderNo)}/attachments`,
    {
      method: 'POST',
      raw: true,
      body: file,
      headers: {
        'Content-Type': file.type || 'application/octet-stream',
        'x-purpose': purpose,
        'x-trip-id': String(tripId ?? ''),
      },
      signal,
    },
  );
  if (!attachment || attachment.id == null) {
    throw new Error('照片已上传但服务端未返回附件编号，请重试。');
  }
  return attachment;
}

async function runAction({
  button,
  feedback,
  method,
  path,
  body,
  busyLabel,
  successMessage,
  signal,
  reload,
}) {
  setNotice(feedback, 'info', '');
  await withBusy(
    button,
    async () => {
      try {
        const result = await tradeApi('seller', path, { method, body, signal });
        flash = {
          kind: 'success',
          message: typeof successMessage === 'function' ? successMessage(result) : successMessage,
        };
        reload();
      } catch (error) {
        if (error?.name === 'AbortError') return;
        setNotice(feedback, 'error', errorMessage(error));
        feedback.scrollIntoView?.({ block: 'nearest' });
      }
    },
    busyLabel,
  );
}

// ---------- Price / settlement helpers ----------

function multiplyKgPrice(kg, priceFenPerTon) {
  if (
    !Number.isSafeInteger(kg) ||
    !Number.isSafeInteger(priceFenPerTon) ||
    kg < 0 ||
    priceFenPerTon < 0
  ) {
    return null;
  }
  const value = (BigInt(kg) * BigInt(priceFenPerTon) + 500n) / 1000n;
  return value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : null;
}

function sellerPriceItems(order) {
  const isDelivery = order.pickupType === 'DELIVERY';
  const items = [
    { label: '出厂价（元/吨）', value: formatYuan(order.exFactoryFenPerTon) },
    {
      label: '每吨运费（元/吨）',
      value: isDelivery ? formatYuan(order.freightFenPerTon) : '自提免运费',
    },
  ];
  if (isDelivery) {
    const arrival = Number.isSafeInteger(order.arrivalFenPerTon)
      ? order.arrivalFenPerTon
      : Number.isSafeInteger(order.exFactoryFenPerTon) &&
          Number.isSafeInteger(order.freightFenPerTon)
        ? order.exFactoryFenPerTon + order.freightFenPerTon
        : null;
    items.push({ label: '到站价（元/吨）', value: arrival != null ? formatYuan(arrival) : '—' });
  }
  items.push(
    { label: '订单单价（元/吨）', value: formatYuan(order.unitPriceFenPerTon) },
    { label: '采购吨数（吨）', value: formatTons(order.purchaseKg) },
    { label: '预计货款（元）', value: formatYuan(order.estimatedFen), highlight: true },
  );
  return items;
}

function computeSettlementSummary(order, trips) {
  const isDelivery = order.pickupType === 'DELIVERY';
  let loadedTotalKg = 0;
  let unloadedTotalKg = 0;
  for (const trip of trips) {
    if (Number.isSafeInteger(trip?.loadedWeightKg)) loadedTotalKg += trip.loadedWeightKg;
    if (isDelivery && Number.isSafeInteger(trip?.unloadedWeightKg))
      unloadedTotalKg += trip.unloadedWeightKg;
  }
  const basis = order.settlementBasis;
  const settlementKg = isDelivery && basis === 'UNLOADED_WEIGHT' ? unloadedTotalKg : loadedTotalKg;
  const unitPrice = order.unitPriceFenPerTon;
  const settlementFen = Number.isSafeInteger(unitPrice)
    ? multiplyKgPrice(settlementKg, unitPrice)
    : null;
  const hasLoaded = loadedTotalKg > 0;
  const orderDiffRate =
    isDelivery && hasLoaded ? Math.abs(loadedTotalKg - unloadedTotalKg) / loadedTotalKg : null;
  const overTolerance = Boolean(
    isDelivery && hasLoaded && Math.abs(loadedTotalKg - unloadedTotalKg) * 1000 > loadedTotalKg * 5,
  );
  const tripRates = isDelivery
    ? trips.map((trip) => {
        const loaded = Number.isSafeInteger(trip?.loadedWeightKg) ? trip.loadedWeightKg : null;
        const unloaded = Number.isSafeInteger(trip?.unloadedWeightKg)
          ? trip.unloadedWeightKg
          : null;
        if (loaded == null || unloaded == null || loaded <= 0) {
          return { seq: trip?.seq ?? null, rate: null, over: false };
        }
        const diff = Math.abs(loaded - unloaded);
        return { seq: trip?.seq ?? null, rate: diff / loaded, over: diff * 1000 > loaded * 5 };
      })
    : [];
  return {
    loadedTotalKg,
    unloadedTotalKg,
    settlementKg,
    settlementFen,
    unitPriceText: Number.isSafeInteger(unitPrice) ? formatYuan(unitPrice) + ' 元/吨' : '—',
    hasLoaded,
    orderDiffRate,
    overTolerance,
    tripRates,
  };
}

function tripIssues(order, trip) {
  const isDelivery = order.pickupType === 'DELIVERY';
  const issues = [];
  if (!isDelivery && trip.reportStatus !== 'VERIFIED') issues.push('报备未核验通过');
  if (!isTripLoaded(trip)) issues.push('未登记装货');
  if (!isTripSealed(trip)) issues.push('未登记铅封');
  if (isDelivery) {
    if (!tripArrived(trip, true)) issues.push('未登记到达');
    if (!isTripSealChecked(trip)) issues.push('未验封');
    else if (trip.sealCheckResult === 'ABNORMAL') {
      if (!trip.sealCheckNote) issues.push('验封异常缺少说明');
      if (!attachmentList(trip.sealCheckPhotos).length) issues.push('验封异常缺少照片');
    }
    if (!isTripUnloaded(trip)) issues.push('未登记卸货');
  }
  return issues;
}

function normalizeTripDiffRates(raw) {
  let value = raw;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      value = null;
    }
  }
  if (!Array.isArray(value)) return [];
  return value
    .map((item, index) => {
      if (typeof item === 'number') {
        return { label: `第 ${index + 1} 车`, rate: item, over: Math.abs(item) > 0.005 };
      }
      const rate = item?.rate ?? item?.diffRate ?? item?.diff_rate ?? null;
      const seq = item?.seq ?? item?.tripSeq ?? item?.trip_seq;
      const label = seq != null ? `第 ${seq} 车` : `第 ${index + 1} 车`;
      const over =
        Boolean(item?.overTolerance ?? item?.over_tolerance) ||
        (typeof rate === 'number' && Math.abs(rate) > 0.005);
      return { label, rate, over };
    })
    .filter((item) => item.rate != null);
}

function versionDetailNode(version, order) {
  const isDelivery = order.pickupType === 'DELIVERY';
  const wrap = element('div', undefined, 'trade-stack-sm');
  const head = element('div', undefined, 'trade-row-head');
  head.append(element('strong', `交割版本 v${version?.version ?? '—'}`));
  const chips = element('div', undefined, 'trade-chip-list');
  chips.append(version?.overTolerance ? badge('超差', 'danger') : badge('未超差', 'success'));
  if (version?.hasSealIssue) chips.append(badge('含铅封异常', 'danger'));
  head.append(chips);
  wrap.append(head);
  const rows = [
    ['提交时间', formatDateTime(version?.submittedAt)],
    ['汇总装货量', formatTons(version?.loadedTotalKg) + ' 吨'],
  ];
  if (isDelivery || version?.unloadedTotalKg != null) {
    rows.push(['汇总卸货量', formatTons(version?.unloadedTotalKg) + ' 吨']);
  }
  rows.push(
    ['结算量', formatTons(version?.settlementKg) + ' 吨'],
    ['结算金额', formatYuan(version?.settlementFen) + ' 元'],
  );
  if (isDelivery) {
    rows.push([
      '整单差异率',
      version?.orderDiffRate != null ? formatDiffRate(version.orderDiffRate) : '—',
    ]);
  }
  rows.push([
    '是否超差',
    version?.overTolerance ? badge('超差', 'danger') : badge('未超差', 'success'),
  ]);
  if (isDelivery) rows.push(['差异说明', version?.diffNote || '—']);
  rows.push(['铅封异常', version?.hasSealIssue ? badge('存在铅封异常', 'danger') : '无']);
  wrap.append(kv(rows));
  const rates = normalizeTripDiffRates(version?.tripDiffRates);
  if (rates.length) {
    const rateChips = element('div', undefined, 'trade-chip-list');
    rateChips.append(element('span', '各车次差异率：', 'trade-small'));
    for (const item of rates) {
      rateChips.append(
        badge(
          `${item.label} ${formatDiffRate(item.rate)}${item.over ? '（超差）' : ''}`,
          item.over ? 'danger' : 'success',
          { plain: true },
        ),
      );
    }
    wrap.append(rateChips);
  }
  return wrap;
}

// ---------- Trip step forms ----------

function quantityForm({ order, trip, kind, editing, env, feedback }) {
  const { signal, reload } = env;
  const isLoad = kind === 'LOAD';
  const label = isLoad ? '装货' : '卸货';
  const purpose = isLoad ? 'LOAD_TICKET' : 'UNLOAD_TICKET';
  const endpoint = `/api/orders/${encodeURIComponent(order.orderNo)}/trips/${encodeURIComponent(trip.id)}/${isLoad ? 'load' : 'unload'}`;
  const sourceTickets = isLoad ? trip.loadTickets : trip.unloadTickets;
  const initialTickets =
    editing && Array.isArray(sourceTickets) && sourceTickets.length ? sourceTickets : [{}];
  const initialWeight = editing
    ? kgToTonsInput(isLoad ? trip.loadedWeightKg : trip.unloadedWeightKg)
    : '';

  const form = element('form', undefined, 'trade-stack-sm');
  form.noValidate = true;
  const weightInput = input({
    name: 'weightTons',
    type: 'text',
    placeholder: isLoad ? '如 20.000' : '如 19.900',
    value: initialWeight,
    maxlength: 14,
  });
  weightInput.inputMode = 'decimal';
  weightInput.autocomplete = 'off';
  form.append(
    field(`${label}重量（吨）`, weightInput, {
      hint: `大于 0，最多 3 位小数；${isLoad ? '为该车装后磅单净重' : '为该车卸后磅单净重'}`,
    }),
  );

  const ticketsHost = element('div', undefined, 'trade-stack-sm');
  form.append(ticketsHost);
  const rows = [];

  function renumber() {
    rows.forEach((row, index) => {
      row.title.textContent = `${label}凭证 ${index + 1}`;
      row.removeButton.hidden = rows.length <= 1;
    });
  }

  function addRow(ticket) {
    const existingPhotos = ticketAttachments(ticket);
    const existingIds = existingPhotos.map((photo) => photo?.id).filter((id) => id != null);
    for (const id of Array.isArray(ticket?.photoIds) ? ticket.photoIds : []) {
      if ((typeof id === 'string' || typeof id === 'number') && !existingIds.includes(id)) {
        existingIds.push(id);
      }
    }
    const row = element('div', undefined, 'ticket-edit-row');
    const head = element('div', undefined, 'ticket-edit-head');
    const title = element('strong', `${label}凭证 ${rows.length + 1}`);
    const removeButton = element('button', '移除', 'trade-link-button danger');
    removeButton.type = 'button';
    head.append(title, removeButton);
    const fields = element('div', undefined, 'trade-inline-fields');
    const ticketNoInput = input({
      name: 'ticketNo',
      placeholder: '如 BZ-001',
      maxlength: 64,
      value: ticket?.ticketNo ?? '',
    });
    const descInput = input({
      name: 'description',
      placeholder: '凭证说明，如 装货磅单',
      maxlength: 200,
      value: ticket?.description ?? '',
    });
    fields.append(
      field('凭证编号', ticketNoInput, { hint: '1–64 个字符，同一订单同一类型不可重复' }),
      field('凭证说明', descInput, { hint: '1–200 个字符' }),
    );
    const photoField = element('label', undefined, 'trade-field');
    photoField.append(element('span', '磅单照片（可选，最多 2 张）', 'trade-field-label'));
    if (existingPhotos.length) {
      photoField.append(photoGrid('seller', existingPhotos, `${label}磅单照片`, signal));
    }
    const fileInput = element('input');
    fileInput.type = 'file';
    fileInput.accept = 'image/jpeg,image/png,image/webp';
    fileInput.multiple = true;
    photoField.append(fileInput);
    photoField.append(
      element(
        'small',
        `仅支持 JPEG、PNG、WebP，单张不超过 5 MB；${existingIds.length ? `已上传 ${existingIds.length} 张，` : ''}每条凭证照片合计最多 2 张。`,
      ),
    );
    row.append(head, fields, photoField);
    const entry = {
      row,
      title,
      removeButton,
      ticketNoInput,
      descInput,
      fileInput,
      baseIds: existingIds,
    };
    rows.push(entry);
    ticketsHost.append(row);
    removeButton.addEventListener('click', () => {
      if (rows.length <= 1) return;
      const index = rows.indexOf(entry);
      if (index >= 0) rows.splice(index, 1);
      row.remove();
      renumber();
    });
    renumber();
  }

  for (const ticket of initialTickets) addRow(ticket ?? {});

  const ticketActions = element('div', undefined, 'trade-actions');
  const addButton = actionButton('添加凭证');
  addButton.addEventListener('click', () => {
    if (rows.length >= 10) {
      setNotice(feedback, 'error', '每个车次最多登记 10 条凭证。');
      feedback.scrollIntoView?.({ block: 'nearest' });
      return;
    }
    setNotice(feedback, 'info', '');
    addRow({});
  });
  ticketActions.append(addButton);
  form.append(ticketActions);

  const submit = actionButton(editing ? `保存${label}修改` : `登记${label}`, {
    kind: 'primary',
    type: 'submit',
  });
  const actions = element('div', undefined, 'trade-actions');
  actions.append(submit);
  form.append(actions);

  function collectTickets() {
    const tickets = [];
    rows.forEach((row, index) => {
      const ticketNo = row.ticketNoInput.value.trim();
      const description = row.descInput.value.trim();
      if (ticketNo.length < 1 || ticketNo.length > 64) {
        throw new Error(`${label}凭证 ${index + 1}：凭证编号应为 1–64 个字符。`);
      }
      if (description.length < 1 || description.length > 200) {
        throw new Error(`${label}凭证 ${index + 1}：凭证说明应为 1–200 个字符。`);
      }
      const files = [...(row.fileInput.files ?? [])];
      if (row.baseIds.length + files.length > 2) {
        throw new Error(`${label}凭证 ${index + 1}：每条凭证最多上传 2 张磅单照片。`);
      }
      for (const file of files) {
        const problem = imageProblem(file);
        if (problem) throw new Error(`${label}凭证 ${index + 1}：${problem}`);
      }
      tickets.push({ ticketNo, description, baseIds: row.baseIds, files });
    });
    return tickets;
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    setNotice(feedback, 'info', '');
    let weightText;
    let tickets;
    try {
      weightText = weightInput.value.trim();
      let kg;
      try {
        kg = parseTonsInput(weightText, `${label}重量`);
      } catch (error) {
        throw new Error(error.message);
      }
      if (kg <= 0) throw new Error(`${label}重量应大于 0 吨。`);
      tickets = collectTickets();
    } catch (error) {
      setNotice(feedback, 'error', error.message);
      feedback.scrollIntoView?.({ block: 'nearest' });
      return;
    }
    await withBusy(
      submit,
      async () => {
        try {
          const payloadTickets = [];
          for (const ticket of tickets) {
            const photoIds = [...ticket.baseIds];
            for (const file of ticket.files) {
              const attachment = await uploadAttachment({
                orderNo: order.orderNo,
                tripId: trip.id,
                purpose,
                file,
                signal,
              });
              photoIds.push(attachment.id);
            }
            payloadTickets.push({
              ticketNo: ticket.ticketNo,
              description: ticket.description,
              photoIds,
            });
          }
          const result = await tradeApi('seller', endpoint, {
            method: 'PUT',
            body: { weightTons: weightText, tickets: payloadTickets },
            signal,
          });
          const extra = noticeText(
            result?.notice ?? result?.warning ?? result?.trip?.notice ?? result?.order?.notice,
          );
          flash = {
            kind: 'success',
            message: `${label}信息已${editing ? '修改' : '登记'}。` + (extra ? ' ' + extra : ''),
          };
          reload();
        } catch (error) {
          if (error?.name === 'AbortError') return;
          let message = errorMessage(error);
          const tripSeq = error?.details?.tripSeq;
          if (
            error?.code === 'DUPLICATE_TICKET' &&
            tripSeq != null &&
            !message.includes(`第 ${tripSeq} 车`) &&
            !message.includes(`车次 ${tripSeq}`)
          ) {
            message += `（已占用车次：第 ${tripSeq} 车）`;
          }
          setNotice(feedback, 'error', message);
          feedback.scrollIntoView?.({ block: 'nearest' });
        }
      },
      editing ? '正在保存…' : '正在提交…',
    );
  });
  return form;
}

function sealForm({ order, trip, env, feedback }) {
  const { signal, reload } = env;
  const endpoint = `/api/orders/${encodeURIComponent(order.orderNo)}/trips/${encodeURIComponent(trip.id)}/seal`;
  const form = element('form', undefined, 'trade-stack-sm');
  form.noValidate = true;
  const grid = element('div', undefined, 'trade-form-grid');
  const sealInput = input({ name: 'sealNo', placeholder: '如 SF-001', maxlength: 64 });
  const fileInput = element('input');
  fileInput.type = 'file';
  fileInput.accept = 'image/jpeg,image/png,image/webp';
  const photoField = element('label', undefined, 'trade-field');
  photoField.append(
    element('span', '铅封照片（必填 1 张）', 'trade-field-label'),
    fileInput,
    element('small', '仅支持 JPEG、PNG、WebP，单张不超过 5 MB'),
  );
  grid.append(
    field('铅封编号', sealInput, { hint: '1–64 个字符；每个车次仅可登记一次' }),
    photoField,
  );
  const submit = actionButton('登记铅封', { kind: 'primary', type: 'submit' });
  const actions = element('div', undefined, 'trade-actions');
  actions.append(submit);
  form.append(grid, actions);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    setNotice(feedback, 'info', '');
    let sealNo;
    let file;
    try {
      sealNo = sealInput.value.trim();
      if (sealNo.length < 1 || sealNo.length > 64) throw new Error('铅封编号应为 1–64 个字符。');
      const files = [...(fileInput.files ?? [])];
      if (!files.length) throw new Error('请上传 1 张铅封照片。');
      if (files.length > 1) throw new Error('铅封照片仅需上传 1 张。');
      const problem = imageProblem(files[0]);
      if (problem) throw new Error(problem);
      file = files[0];
    } catch (error) {
      setNotice(feedback, 'error', error.message);
      feedback.scrollIntoView?.({ block: 'nearest' });
      return;
    }
    await withBusy(
      submit,
      async () => {
        try {
          const attachment = await uploadAttachment({
            orderNo: order.orderNo,
            tripId: trip.id,
            purpose: 'SEAL',
            file,
            signal,
          });
          await tradeApi('seller', endpoint, {
            method: 'PUT',
            body: { sealNo, photoAttachmentId: attachment.id },
            signal,
          });
          flash = { kind: 'success', message: `第 ${trip.seq ?? ''} 车铅封已登记。` };
          reload();
        } catch (error) {
          if (error?.name === 'AbortError') return;
          setNotice(feedback, 'error', errorMessage(error));
          feedback.scrollIntoView?.({ block: 'nearest' });
        }
      },
      '正在登记铅封…',
    );
  });
  return form;
}

function transitForm({ order, trip, events, env, feedback }) {
  const { signal, reload } = env;
  const endpoint = `/api/orders/${encodeURIComponent(order.orderNo)}/trips/${encodeURIComponent(trip.id)}/transit`;
  const hasDepart = events.some((event) => event?.type === 'DEPART');
  const form = element('form', undefined, 'trade-stack-sm');
  form.noValidate = true;
  const grid = element('div', undefined, 'trade-inline-fields');
  const typeSelect = select({
    name: 'type',
    options: Object.entries(TRANSIT_TYPE_LABELS).map(([value, label]) => ({ value, label })),
    value: hasDepart ? 'TRANSIT' : 'DEPART',
  });
  for (const option of typeSelect.options) {
    if (!hasDepart && option.value !== 'DEPART') option.disabled = true;
  }
  const locationInput = input({ name: 'location', placeholder: '如 太仓港区', maxlength: 60 });
  const noteInput = input({ name: 'note', placeholder: '可选，最多 200 字', maxlength: 200 });
  grid.append(
    field('节点类型', typeSelect, {
      hint: hasDepart ? '已有发车记录，可登记在途或到达' : '需先登记发车节点',
    }),
    field('地点', locationInput, { hint: '1–60 个字符' }),
    field('说明（可选）', noteInput, { hint: '0–200 个字符' }),
  );
  const submit = actionButton('添加在途节点', { kind: 'primary', type: 'submit' });
  const actions = element('div', undefined, 'trade-actions');
  actions.append(submit);
  form.append(grid, actions);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    setNotice(feedback, 'info', '');
    let body;
    try {
      const type = typeSelect.value;
      if (!Object.hasOwn(TRANSIT_TYPE_LABELS, type)) throw new Error('请选择有效的在途节点类型。');
      if (!hasDepart && type !== 'DEPART') throw new Error('请先登记发车节点，再登记在途或到达。');
      const location = locationInput.value.trim();
      if (location.length < 1 || location.length > 60) {
        throw new Error('在途节点地点应为 1–60 个字符。');
      }
      const note = noteInput.value.trim();
      if (note.length > 200) throw new Error('在途节点说明不能超过 200 个字。');
      body = { type, location };
      if (note) body.note = note;
    } catch (error) {
      setNotice(feedback, 'error', error.message);
      feedback.scrollIntoView?.({ block: 'nearest' });
      return;
    }
    await withBusy(
      submit,
      async () => {
        try {
          await tradeApi('seller', endpoint, { method: 'POST', body, signal });
          flash = {
            kind: 'success',
            message: `第 ${trip.seq ?? ''} 车已登记在途节点：${TRANSIT_TYPE_LABELS[body.type]} · ${body.location}。`,
          };
          reload();
        } catch (error) {
          if (error?.name === 'AbortError') return;
          setNotice(feedback, 'error', errorMessage(error));
          feedback.scrollIntoView?.({ block: 'nearest' });
        }
      },
      '正在登记…',
    );
  });
  return form;
}

function sealCheckForm({ order, trip, env, feedback }) {
  const { signal, reload } = env;
  const endpoint = `/api/orders/${encodeURIComponent(order.orderNo)}/trips/${encodeURIComponent(trip.id)}/seal-check`;
  const form = element('form', undefined, 'trade-stack-sm');
  form.noValidate = true;
  const resultSelect = select({
    name: 'result',
    options: [
      { value: 'NORMAL', label: '正常（封号一致、铅封外观完好）' },
      { value: 'ABNORMAL', label: '异常（封号不一致或铅封外观破损）' },
    ],
    value: 'NORMAL',
  });
  const extra = element('div', undefined, 'trade-stack-sm');
  const noteField = field(
    '异常说明（异常时必填，1–300 字）',
    textarea({
      name: 'note',
      rows: 3,
      maxlength: 300,
      placeholder: '请说明封号核对情况与铅封外观破损情况',
    }),
  );
  const photoField = element('label', undefined, 'trade-field');
  const fileInput = element('input');
  fileInput.type = 'file';
  fileInput.accept = 'image/jpeg,image/png,image/webp';
  fileInput.multiple = true;
  photoField.append(
    element('span', '异常照片（异常时必填 1–3 张）', 'trade-field-label'),
    fileInput,
    element('small', '仅支持 JPEG、PNG、WebP，单张不超过 5 MB'),
  );
  extra.append(noteField, photoField);
  const noteArea = noteField.querySelector('textarea');
  const syncExtra = () => {
    extra.hidden = resultSelect.value !== 'ABNORMAL';
  };
  resultSelect.addEventListener('change', syncExtra);
  syncExtra();
  const submit = actionButton('提交验封结果', { kind: 'primary', type: 'submit' });
  const actions = element('div', undefined, 'trade-actions');
  actions.append(submit);
  form.append(
    field('验封结果', resultSelect, {
      hint: '封签完好不能代替称重，验封后仍须登记卸货重量与卸货凭证',
    }),
    extra,
    actions,
  );

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    setNotice(feedback, 'info', '');
    const result = resultSelect.value;
    let body;
    let files = [];
    try {
      if (result === 'NORMAL') {
        body = { result: 'NORMAL' };
      } else if (result === 'ABNORMAL') {
        const note = noteArea.value.trim();
        if (note.length < 1 || note.length > 300) throw new Error('验封异常说明应为 1–300 个字。');
        files = [...(fileInput.files ?? [])];
        if (files.length < 1 || files.length > 3)
          throw new Error('验封异常须上传 1–3 张异常照片。');
        for (const file of files) {
          const problem = imageProblem(file);
          if (problem) throw new Error(problem);
        }
        body = { result: 'ABNORMAL', note };
      } else {
        throw new Error('请选择验封结果。');
      }
    } catch (error) {
      setNotice(feedback, 'error', error.message);
      feedback.scrollIntoView?.({ block: 'nearest' });
      return;
    }
    await withBusy(
      submit,
      async () => {
        try {
          if (result === 'ABNORMAL') {
            const photoIds = [];
            for (const file of files) {
              const attachment = await uploadAttachment({
                orderNo: order.orderNo,
                tripId: trip.id,
                purpose: 'UNSEAL_EXCEPTION',
                file,
                signal,
              });
              photoIds.push(attachment.id);
            }
            body = { ...body, photoIds };
          }
          await tradeApi('seller', endpoint, { method: 'PUT', body, signal });
          flash = {
            kind: 'success',
            message: `第 ${trip.seq ?? ''} 车验封结果已登记：${result === 'ABNORMAL' ? '异常' : '正常'}。`,
          };
          reload();
        } catch (error) {
          if (error?.name === 'AbortError') return;
          setNotice(feedback, 'error', errorMessage(error));
          feedback.scrollIntoView?.({ block: 'nearest' });
        }
      },
      '正在提交验封…',
    );
  });
  return form;
}

function newTripForm(order, env) {
  const { signal, reload } = env;
  const form = element('form', undefined, 'trade-step pending');
  form.noValidate = true;
  const title = element('h4');
  title.append(element('span', '新增车次'), badge('配送报备', 'info', { plain: true }));
  const grid = element('div', undefined, 'trade-inline-fields');
  const plateInput = input({ name: 'plateNo', placeholder: '如 苏E12345', maxlength: 20 });
  const nameInput = input({ name: 'driverName', placeholder: '司机姓名', maxlength: 40 });
  const phoneInput = input({ name: 'driverPhone', placeholder: '11 位手机号', maxlength: 11 });
  phoneInput.inputMode = 'numeric';
  phoneInput.autocomplete = 'off';
  grid.append(
    field('车牌号', plateInput, { hint: '1–20 个字符' }),
    field('司机姓名', nameInput, { hint: '1–40 个字符' }),
    field('司机手机号', phoneInput, { hint: '11 位数字，以 1 开头' }),
  );
  const feedback = notice('info', '');
  feedback.hidden = true;
  const submit = actionButton('新增车次', { kind: 'primary', type: 'submit' });
  const actions = element('div', undefined, 'trade-actions');
  actions.append(submit);
  form.append(
    title,
    element(
      'p',
      '配送订单由卖家新增车次，提交后报备即生效；已装货后车牌号与司机姓名锁定，仅可修改手机号。',
      'trade-small',
    ),
    grid,
    actions,
    feedback,
  );

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    setNotice(feedback, 'info', '');
    let values;
    try {
      const plateNo = plateInput.value.trim();
      const driverName = nameInput.value.trim();
      const driverPhone = phoneInput.value.trim();
      if (plateNo.length < 1 || plateNo.length > 20) throw new Error('车牌号应为 1–20 个字符。');
      if (driverName.length < 1 || driverName.length > 40) {
        throw new Error('司机姓名应为 1–40 个字符。');
      }
      if (!/^1\d{10}$/.test(driverPhone)) throw new Error('司机手机号应为以 1 开头的 11 位数字。');
      values = { plateNo, driverName, driverPhone };
    } catch (error) {
      setNotice(feedback, 'error', error.message);
      return;
    }
    setNotice(feedback, 'info', '');
    await withBusy(
      submit,
      async () => {
        try {
          await tradeApi('seller', `/api/orders/${encodeURIComponent(order.orderNo)}/trips`, {
            method: 'POST',
            body: values,
            signal,
          });
          flash = { kind: 'success', message: `车次（${values.plateNo}）已新增并报备生效。` };
          reload();
        } catch (error) {
          if (error?.name === 'AbortError') return;
          setNotice(feedback, 'error', errorMessage(error));
        }
      },
      '正在新增车次…',
    );
  });
  return form;
}

async function editTripReport(order, trip, loaded, button, feedback, env) {
  const { signal, reload } = env;
  const seq = trip.seq ?? '—';
  const values = await confirmDialog({
    title: loaded ? `修改第 ${seq} 车司机手机号` : `修改第 ${seq} 车报备`,
    description: loaded
      ? '车次已登记装货，车牌号与司机姓名已锁定，仅可修改司机手机号并保留变更历史；如需更换车辆或司机，请删除该车次后重新新增并登记。'
      : '修改报备立即生效并保留变更记录；装货登记后车牌号与司机姓名不可再修改。',
    confirmLabel: '保存修改',
    fields: loaded
      ? [
          {
            name: 'driverPhone',
            label: '司机手机号（11 位数字）',
            value: trip.driverPhone ?? '',
            placeholder: '11 位手机号',
            maxlength: 11,
          },
        ]
      : [
          {
            name: 'plateNo',
            label: '车牌号（1–20 个字符）',
            value: trip.plateNo ?? '',
            maxlength: 20,
          },
          {
            name: 'driverName',
            label: '司机姓名（1–40 个字符）',
            value: trip.driverName ?? '',
            maxlength: 40,
          },
          {
            name: 'driverPhone',
            label: '司机手机号（11 位数字）',
            value: trip.driverPhone ?? '',
            placeholder: '11 位手机号',
            maxlength: 11,
          },
        ],
    validate: (inputValues) => {
      if (!/^1\d{10}$/.test(String(inputValues.driverPhone ?? '').trim())) {
        return '司机手机号应为以 1 开头的 11 位数字。';
      }
      if (loaded) return null;
      const plate = String(inputValues.plateNo ?? '').trim();
      const name = String(inputValues.driverName ?? '').trim();
      if (plate.length < 1 || plate.length > 20) return '车牌号应为 1–20 个字符。';
      if (name.length < 1 || name.length > 40) return '司机姓名应为 1–40 个字符。';
      return null;
    },
  });
  if (!values) return;
  const body = loaded
    ? { driverPhone: String(values.driverPhone).trim() }
    : {
        plateNo: String(values.plateNo).trim(),
        driverName: String(values.driverName).trim(),
        driverPhone: String(values.driverPhone).trim(),
      };
  await runAction({
    button,
    feedback,
    method: 'PATCH',
    path: `/api/orders/${encodeURIComponent(order.orderNo)}/trips/${encodeURIComponent(trip.id)}`,
    body,
    busyLabel: '正在保存…',
    successMessage: loaded ? `第 ${seq} 车司机手机号已更新。` : `第 ${seq} 车报备已更新。`,
    signal,
    reload,
  });
}

async function deleteTrip(order, trip, isDelivery, button, feedback, env) {
  const { signal, reload } = env;
  const seq = trip.seq ?? '—';
  const values = await confirmAction({
    title: `删除第 ${seq} 车`,
    description: isDelivery
      ? `确认删除第 ${seq} 车（${trip.plateNo ?? '—'}）？该车次的报备、装货、凭证、照片引用与在途节点将一并移除，且不可恢复。`
      : `该自提车次已装货，确认删除第 ${seq} 车（${trip.plateNo ?? '—'}）？该车次的报备、装货、铅封、凭证与照片引用将一并移除；如需重新报备，需由买家在买家端重新提交车次。`,
    confirmLabel: '确认删除',
  });
  if (!values) return;
  await runAction({
    button,
    feedback,
    method: 'DELETE',
    path: `/api/orders/${encodeURIComponent(order.orderNo)}/trips/${encodeURIComponent(trip.id)}`,
    body: undefined,
    busyLabel: '正在删除…',
    successMessage: `第 ${seq} 车已删除。`,
    signal,
    reload,
  });
}

// ---------- Trip card ----------

function tripCard(order, trip, env) {
  const { signal, editable } = env;
  const isDelivery = order.pickupType === 'DELIVERY';
  const seq = trip.seq ?? '—';
  const reportStatus = trip.reportStatus ?? (isDelivery ? 'VERIFIED' : 'PENDING_VERIFY');
  const loaded = isTripLoaded(trip);
  const sealed = isTripSealed(trip);
  const arrived = tripArrived(trip, isDelivery);
  const checked = isTripSealChecked(trip);
  const unloaded = isDelivery ? isTripUnloaded(trip) : false;
  const tripBase = `/api/orders/${encodeURIComponent(order.orderNo)}/trips/${encodeURIComponent(trip.id)}`;
  const node = element('article', undefined, 'trade-trip');
  const feedback = notice('info', '');
  feedback.hidden = true;

  const head = element('header', undefined, 'trade-trip-head');
  const heading = element('h3');
  heading.append(element('span', `第 ${seq} 车`));
  if (trip.plateNo) heading.append(element('code', trip.plateNo, 'trade-code'));
  heading.append(reportBadge(reportStatus));
  head.append(heading);
  const headActions = element('div', undefined, 'trade-card-actions');
  if (editable && isDelivery) {
    const editButton = actionButton(loaded ? '修改手机号' : '修改报备');
    editButton.addEventListener('click', () => {
      editTripReport(order, trip, loaded, editButton, feedback, env);
    });
    headActions.append(editButton);
  }
  const canDelete = editable && (isDelivery || loaded);
  if (canDelete) {
    const deleteButton = actionButton('删除车次', { kind: 'danger-button' });
    deleteButton.addEventListener('click', () => {
      deleteTrip(order, trip, isDelivery, deleteButton, feedback, env);
    });
    headActions.append(deleteButton);
  }
  if (headActions.childNodes.length) head.append(headActions);
  node.append(head, feedback);

  if (reportStatus === 'REJECTED') {
    node.append(
      notice(
        'warn',
        '报备已驳回' +
          (trip.rejectReason ? '：' + trip.rejectReason : '') +
          '。请等待买家在买家端修改并重新提交报备，卖家不能代填或修改自提报备。',
      ),
    );
  }

  const reportRows = [
    ['车牌号', trip.plateNo || '—'],
    ['司机姓名', trip.driverName || '—'],
    ['司机手机号', trip.driverPhone || '—'],
    ['报备状态', reportBadge(reportStatus)],
    ['报备时间', formatDateTime(trip.reportedAt)],
  ];
  if (trip.verifiedAt) reportRows.push(['核验时间', formatDateTime(trip.verifiedAt)]);
  if (isDelivery) reportRows.push(['报备生效', '配送车次由卖家报备，提交即生效']);
  node.append(kv(reportRows));

  const history = Array.isArray(trip.history) ? trip.history : [];
  if (history.length) {
    const details = element('details');
    details.append(element('summary', `报备变更记录（${history.length} 条）`, 'trade-small'));
    const list = element('ul', undefined, 'trade-history');
    list.style.marginTop = '8px';
    for (const item of history) {
      const li = element('li');
      li.append(element('strong', HISTORY_LABELS[item?.action] ?? item?.action ?? '变更'));
      const time = item?.createdAt ?? item?.created_at ?? null;
      if (time) li.append(element('span', formatDateTime(time)));
      if (item?.reason) li.append(element('span', '原因：' + item.reason));
      list.append(li);
    }
    details.append(list);
    node.append(details);
  }

  // Self pickup report verification (seller only, before loading).
  if (editable && !isDelivery && reportStatus === 'PENDING_VERIFY') {
    const verifyStep = tradeStep('报备核验', {
      status: badge('待核验', 'waiting'),
      pending: true,
    });
    verifyStep.append(
      element(
        'p',
        '请核对车牌号、司机姓名与司机手机号：核验通过后报备生效，可登记装货与铅封；驳回须填写原因（1–200 字），买家修改后可重新提交核验。',
        'trade-small',
      ),
    );
    const verifyButton = actionButton('核验通过', { kind: 'primary' });
    verifyButton.addEventListener('click', () => {
      runAction({
        button: verifyButton,
        feedback,
        method: 'POST',
        path: `${tripBase}/verify`,
        body: { approved: true },
        busyLabel: '正在核验…',
        successMessage: `第 ${seq} 车报备已核验通过，可登记装货与铅封。`,
        signal,
        reload: env.reload,
      });
    });
    const rejectButton = actionButton('驳回', { kind: 'danger-button' });
    rejectButton.addEventListener('click', async () => {
      const values = await confirmDialog({
        title: `驳回第 ${seq} 车报备`,
        description:
          '驳回后车次状态变为「已驳回」，买家可在买家端修改报备并重新提交核验；驳回原因对买家可见。',
        confirmLabel: '确认驳回',
        danger: true,
        fields: [
          {
            name: 'reason',
            type: 'textarea',
            label: '驳回原因（必填，1–200 字）',
            placeholder: '请说明需要修改的报备信息',
            rows: 3,
            maxlength: 200,
          },
        ],
        validate: (inputValues) => validateReason(inputValues.reason, 200, '驳回原因'),
      });
      if (!values) return;
      runAction({
        button: rejectButton,
        feedback,
        method: 'POST',
        path: `${tripBase}/verify`,
        body: { approved: false, reason: values.reason.trim() },
        busyLabel: '正在驳回…',
        successMessage: `第 ${seq} 车报备已驳回，等待买家修改后重新提交。`,
        signal,
        reload: env.reload,
      });
    });
    const actions = element('div', undefined, 'trade-actions');
    actions.append(verifyButton, rejectButton);
    verifyStep.append(actions);
    node.append(verifyStep);
  }

  // Step 1: loading registration.
  const loadTickets = Array.isArray(trip.loadTickets) ? trip.loadTickets : [];
  const loadStep = tradeStep('装货登记', {
    done: loaded,
    pending: !loaded,
    status: loaded ? badge('已装货', 'success') : badge('待登记', 'muted'),
  });
  if (loaded) {
    loadStep.append(
      kv([
        ['装货重量', formatTons(trip.loadedWeightKg) + ' 吨'],
        ['装货时间', formatDateTime(trip.loadedAt)],
        ['装货凭证', `${loadTickets.length} 条`],
      ]),
    );
    loadStep.append(ticketsView('装货凭证', loadTickets, env));
    if (editable && !sealed) {
      loadStep.append(
        editToggle('修改装货', () =>
          quantityForm({ order, trip, kind: 'LOAD', editing: true, env, feedback }),
        ),
      );
    }
  } else if (editable) {
    if (reportStatus === 'VERIFIED') {
      loadStep.append(quantityForm({ order, trip, kind: 'LOAD', editing: false, env, feedback }));
    } else if (!isDelivery) {
      loadStep.append(
        element(
          'p',
          reportStatus === 'REJECTED'
            ? '报备已驳回，需买家修改并重新提交、经卖家核验通过后方可登记装货。'
            : '报备待核验，核验通过后方可登记装货；卖家不能代填或修改自提报备。',
          'trade-small',
        ),
      );
    } else {
      loadStep.append(element('p', '报备生效后可登记装货。', 'trade-small'));
    }
  } else {
    loadStep.append(element('p', '未登记装货信息。', 'trade-small'));
  }
  node.append(loadStep);

  // Step 2: seal.
  const sealStep = tradeStep('加铅封', {
    done: sealed,
    pending: !sealed,
    status: sealed ? badge('已铅封', 'success') : badge('待登记', 'muted'),
  });
  if (sealed) {
    sealStep.append(
      kv([
        ['铅封编号', trip.sealNo || '—'],
        ['铅封时间', formatDateTime(trip.sealAt)],
      ]),
    );
    const sealPhotos = attachmentList(trip.sealPhoto);
    if (sealPhotos.length) sealStep.append(photoGrid('seller', sealPhotos, '铅封照片', signal));
    else sealStep.append(element('p', '未上传铅封照片。', 'trade-small'));
  } else if (editable && loaded) {
    sealStep.append(sealForm({ order, trip, env, feedback }));
  } else if (editable) {
    sealStep.append(element('p', '完成装货登记后可登记铅封；铅封照片必填 1 张。', 'trade-small'));
  } else {
    sealStep.append(element('p', '未登记铅封。', 'trade-small'));
  }
  node.append(sealStep);

  if (!isDelivery) return node;

  // Step 3: transit events (delivery only).
  const events = Array.isArray(trip.transitEvents) ? trip.transitEvents : [];
  const transitStep = tradeStep('在途节点', {
    done: arrived,
    pending: !arrived,
    status: arrived
      ? badge('已到达', 'success')
      : events.length
        ? badge(`已登记 ${events.length} 条`, 'info')
        : badge('待发车', 'muted'),
  });
  if (events.length) {
    transitStep.append(
      timeline(
        events.map((event) => ({
          label: `${TRANSIT_TYPE_LABELS[event?.type] ?? event?.type ?? '节点'}${event?.location ? ' · ' + event.location : ''}`,
          time: event?.createdAt ?? event?.time ?? null,
          desc: event?.note || '',
          state: 'done',
        })),
        { emptyText: '暂无在途节点。' },
      ),
    );
  } else {
    transitStep.append(element('p', '暂无在途节点。', 'trade-small'));
  }
  if (arrived) {
    const arriveEvent = events.find((event) => event?.type === 'ARRIVE');
    const arriveAt = trip.arrivedAt ?? arriveEvent?.createdAt ?? arriveEvent?.time ?? null;
    transitStep.append(
      element(
        'p',
        `车辆已到达（${formatDateTime(arriveAt)}），到达后不再追加在途节点。`,
        'trade-small',
      ),
    );
  } else if (editable && sealed) {
    transitStep.append(transitForm({ order, trip, events, env, feedback }));
  } else if (editable) {
    transitStep.append(
      element(
        'p',
        '完成铅封后可登记发车、在途与到达节点；登记发车后才能登记在途与到达，到达仅可登记一次。',
        'trade-small',
      ),
    );
  }
  node.append(transitStep);

  // Step 4: seal check (delivery only).
  const checkStep = tradeStep('验封', {
    done: checked,
    pending: !checked,
    status: checked
      ? trip.sealCheckResult === 'ABNORMAL'
        ? badge('异常', 'danger')
        : badge('正常', 'success')
      : badge('待验封', 'muted'),
  });
  if (checked) {
    const checkRows = [
      [
        '验封结果',
        trip.sealCheckResult === 'ABNORMAL' ? badge('异常', 'danger') : badge('正常', 'success'),
      ],
    ];
    const checkedAt = trip.sealCheckedAt ?? trip.sealCheckAt ?? null;
    if (checkedAt) checkRows.push(['验封时间', formatDateTime(checkedAt)]);
    if (trip.sealCheckNote) checkRows.push(['异常说明', trip.sealCheckNote]);
    checkStep.append(kv(checkRows));
    const checkPhotos = attachmentList(trip.sealCheckPhotos);
    if (checkPhotos.length) {
      checkStep.append(photoGrid('seller', checkPhotos, '验封异常照片', signal));
    }
    if (trip.sealCheckResult === 'ABNORMAL') {
      checkStep.append(
        notice(
          'warn',
          `该车次验封结果为异常${trip.sealCheckNote ? '：' + trip.sealCheckNote : ''}。异常照片与说明将随交割版本一并展示，买家确认时须阅知。`,
        ),
      );
    }
  } else if (editable && arrived) {
    checkStep.append(sealCheckForm({ order, trip, env, feedback }));
  } else if (editable) {
    checkStep.append(element('p', '车辆到达后可登记验封结果；未验封不得登记卸货。', 'trade-small'));
  } else {
    checkStep.append(element('p', '未登记验封结果。', 'trade-small'));
  }
  node.append(checkStep);

  // Step 5: unloading (delivery only).
  const unloadTickets = Array.isArray(trip.unloadTickets) ? trip.unloadTickets : [];
  const unloadStep = tradeStep('卸货登记', {
    done: unloaded,
    pending: !unloaded,
    status: unloaded ? badge('已卸货', 'success') : badge('待登记', 'muted'),
  });
  if (unloaded) {
    unloadStep.append(
      kv([
        ['卸货重量', formatTons(trip.unloadedWeightKg) + ' 吨'],
        ['卸货时间', formatDateTime(trip.unloadedAt)],
        ['卸货凭证', `${unloadTickets.length} 条`],
      ]),
    );
    unloadStep.append(ticketsView('卸货凭证', unloadTickets, env));
    if (editable && checked) {
      unloadStep.append(
        editToggle('修改卸货', () =>
          quantityForm({ order, trip, kind: 'UNLOAD', editing: true, env, feedback }),
        ),
      );
    }
  } else if (editable && checked) {
    unloadStep.append(quantityForm({ order, trip, kind: 'UNLOAD', editing: false, env, feedback }));
  } else if (editable) {
    unloadStep.append(
      element('p', '完成验封后可登记卸货重量与卸货凭证；封签完好不能代替称重。', 'trade-small'),
    );
  } else {
    unloadStep.append(element('p', '未登记卸货信息。', 'trade-small'));
  }
  node.append(unloadStep);
  return node;
}

function tripsCard(order, trips, env) {
  const isDelivery = order.pickupType === 'DELIVERY';
  const editable = order.status === 'IN_DELIVERY';
  const c = card({
    title: editable ? '车次管理' : '车次明细',
    subtitle: isDelivery
      ? '配送车次由卖家报备，并依次登记装货、铅封、在途、验封与卸货；同一订单同一类型的凭证编号不可重复。'
      : '自提车次由买家在买家端提交报备，卖家核验通过后方可登记装货与铅封；卖家不能代填或修改自提报备。',
    icon: 'truck',
  });
  if (editable && isDelivery) c.body.append(newTripForm(order, env));
  if (!trips.length) {
    c.body.append(
      emptyBlock(
        editable && isDelivery ? '尚未登记车次' : editable ? '暂无报备车次' : '暂无车次记录',
        editable
          ? isDelivery
            ? '请先在上方新增车次（报备即生效），再为每个车次登记装货、铅封及配送的在途、验封、卸货。'
            : '自提车次由买家在买家端「我的订单 → 订单详情」新增并提交报备，提交后会显示在这里供核验。'
          : '该订单没有车次记录。',
      ),
    );
  } else {
    const list = element('div', undefined, 'trade-list');
    for (const trip of trips) list.append(tripCard(order, trip, { ...env, editable }));
    c.body.append(list);
  }
  return c.node;
}

// ---------- Submit delivery card ----------

function submitCard(order, trips, env) {
  const { signal, reload } = env;
  const isDelivery = order.pickupType === 'DELIVERY';
  const c = card({
    title: '提交交割资料',
    subtitle:
      '系统按合同结算方式汇总各车次重量并生成不可变的交割版本；提交后车次资料固化不可修改，等待买家确认。',
    icon: 'check',
  });
  const summary = computeSettlementSummary(order, trips);
  const purchaseKg = Number.isSafeInteger(order.purchaseKg) ? order.purchaseKg : null;
  const overQty = [];
  if (purchaseKg != null) {
    if (summary.loadedTotalKg > purchaseKg) {
      overQty.push(
        `汇总装货量 ${formatTons(summary.loadedTotalKg)} 吨超过采购吨数 ${formatTons(purchaseKg)} 吨`,
      );
    }
    if (isDelivery && summary.unloadedTotalKg > purchaseKg) {
      overQty.push(
        `汇总卸货量 ${formatTons(summary.unloadedTotalKg)} 吨超过采购吨数 ${formatTons(purchaseKg)} 吨`,
      );
    }
    if (summary.settlementKg > purchaseKg) {
      overQty.push(
        `结算量 ${formatTons(summary.settlementKg)} 吨超过采购吨数 ${formatTons(purchaseKg)} 吨`,
      );
    }
  }
  const incomplete = trips
    .map((trip) => ({ seq: trip.seq, issues: tripIssues(order, trip) }))
    .filter((item) => item.issues.length);

  if (order.returnUsed) {
    const record = order.returnRecord;
    c.body.append(
      notice(
        'warn',
        '买家已使用退回机会并退回本单（每单仅可退回一次）。请根据退回原因修改车次后重新提交；重提后买家只能确认，不能再次退回。' +
          (record?.reason ? '退回原因：' + record.reason : ''),
      ),
    );
  }
  if (order.latestVersionDetail) {
    const wrap = element('div', undefined, 'trade-stack-sm');
    wrap.append(
      element(
        'p',
        order.returnUsed
          ? `上一版本 v${order.latestVersionDetail.version ?? '—'}（已被退回，只读留存）`
          : `当前最新版本 v${order.latestVersionDetail.version ?? '—'}`,
        'trade-subheading',
      ),
    );
    wrap.append(versionDetailNode(order.latestVersionDetail, order));
    c.body.append(wrap);
  }

  c.body.append(
    element('p', '当前车次汇总（提交前预览，最终以服务端校验与生成版本为准）', 'trade-subheading'),
  );
  if (!trips.length) {
    c.body.append(
      notice(
        'warn',
        '尚未登记任何车次。请先新增车次并完成报备、装货、铅封及（配送）到达、验封、卸货后再提交。',
      ),
    );
  }
  const stats = element('div', undefined, 'trade-stats');
  stats.append(stat({ label: '车次数', value: String(trips.length), hint: '至少 1 个完整车次' }));
  stats.append(stat({ label: '汇总装货量', value: formatTons(summary.loadedTotalKg) + ' 吨' }));
  if (isDelivery) {
    stats.append(stat({ label: '汇总卸货量', value: formatTons(summary.unloadedTotalKg) + ' 吨' }));
  }
  stats.append(
    stat({
      label: `结算量（${settlementBasisLabel(order.settlementBasis)}）`,
      value: formatTons(summary.settlementKg) + ' 吨',
      accent: true,
    }),
  );
  stats.append(
    stat({
      label: '结算金额（元）',
      value: summary.settlementFen != null ? formatYuan(summary.settlementFen) : '—',
      hint: `结算量 × 订单单价 ${summary.unitPriceText}，四舍五入到分`,
    }),
  );
  if (isDelivery) {
    stats.append(
      stat({
        label: '整单差异率',
        value: summary.hasLoaded ? formatDiffRate(summary.orderDiffRate) : '—',
        hint: !summary.hasLoaded
          ? '登记车次装货重量后计算'
          : summary.overTolerance
            ? '严格大于 0.5%，属超差'
            : '未超过 0.5%',
      }),
    );
  }
  c.body.append(stats);
  if (!isDelivery) {
    c.body.append(element('p', '自提订单按装货量结算，不判定差异，不计运费。', 'trade-small'));
  }
  if (isDelivery && summary.tripRates.length) {
    const chips = element('div', undefined, 'trade-chip-list');
    chips.append(element('span', '各车次差异率：', 'trade-small'));
    for (const item of summary.tripRates) {
      if (item.rate == null) {
        chips.append(badge(`第 ${item.seq ?? '—'} 车 待称重`, 'muted', { plain: true }));
        continue;
      }
      chips.append(
        badge(
          `第 ${item.seq ?? '—'} 车 ${formatDiffRate(item.rate)}${item.over ? '（超差）' : ''}`,
          item.over ? 'danger' : 'success',
          { plain: true },
        ),
      );
    }
    c.body.append(chips);
  }
  if (trips.length && incomplete.length) {
    c.body.append(
      notice(
        'warn',
        '以下车次尚未完成全部步骤，提交将被服务端拒绝：' +
          incomplete
            .map((item) => `第 ${item.seq ?? '—'} 车（${item.issues.join('、')}）`)
            .join('；') +
          '。',
      ),
    );
  }
  if (overQty.length) {
    c.body.append(
      notice(
        'error',
        '超量校验未通过：' + overQty.join('；') + '。请核对磅单，不支持超量补款，订单保持履约中。',
      ),
    );
  }
  if (isDelivery) {
    if (summary.overTolerance) {
      c.body.append(
        notice(
          'warn',
          `整单差异率 ${formatDiffRate(summary.orderDiffRate)} 严格大于 0.5%，判定为超差，必须填写差异说明；提交后买家确认时须勾选已阅知。`,
        ),
      );
    }
    if (trips.some((trip) => trip.sealCheckResult === 'ABNORMAL')) {
      c.body.append(
        notice('warn', '本单存在验封异常车次，提交后买家确认时须勾选已阅知铅封异常记录。'),
      );
    }
  }

  const feedback = notice('info', '');
  feedback.hidden = true;
  let noteArea = null;
  if (isDelivery) {
    noteArea = textarea({
      name: 'diffNote',
      rows: 3,
      maxlength: 500,
      placeholder: summary.overTolerance
        ? '存在超差，请填写差异说明（1–500 字）'
        : '未超差，无需填写差异说明',
    });
    c.body.append(
      field('差异说明', noteArea, {
        hint: summary.overTolerance
          ? '存在超差：必填 1–500 字，说明差异原因与处理情况。'
          : '未超差：无需填写（仅存在超差时差异说明随交割版本保存）。',
        full: true,
      }),
    );
  }

  const submitButton = actionButton('提交交割资料', { kind: 'primary' });
  submitButton.addEventListener('click', async () => {
    const fail = (message) => {
      setNotice(feedback, 'error', message);
      feedback.scrollIntoView?.({ block: 'nearest' });
    };
    setNotice(feedback, 'info', '');
    if (!trips.length) return fail('请至少登记 1 个车次并完成全部步骤后再提交交割资料。');
    if (incomplete.length) {
      return fail(
        '车次步骤未完成：' +
          incomplete
            .map((item) => `第 ${item.seq ?? '—'} 车（${item.issues.join('、')}）`)
            .join('；') +
          '。',
      );
    }
    if (overQty.length) return fail('超量校验未通过：' + overQty.join('；') + '。');
    const noteText = noteArea ? noteArea.value.trim() : '';
    if (summary.overTolerance) {
      if (noteText.length < 1 || noteText.length > 500) {
        return fail('存在超差，请填写差异说明（1–500 字）后再提交。');
      }
    } else if (noteText.length > 500) {
      return fail('差异说明不能超过 500 字。');
    }
    const nextVersion = (Number.isSafeInteger(order.latestVersion) ? order.latestVersion : 0) + 1;
    const values = await confirmDialog({
      title: '提交交割资料',
      description:
        `将生成交割版本 v${nextVersion}（以服务端为准）：` +
        (isDelivery
          ? `汇总装货 ${formatTons(summary.loadedTotalKg)} 吨、汇总卸货 ${formatTons(summary.unloadedTotalKg)} 吨，`
          : '') +
        `结算量 ${formatTons(summary.settlementKg)} 吨（${settlementBasisLabel(order.settlementBasis)}），订单单价 ${summary.unitPriceText}，结算金额 ${summary.settlementFen != null ? formatYuan(summary.settlementFen) + ' 元' : '—'}。` +
        (isDelivery
          ? `整单差异率 ${summary.hasLoaded ? formatDiffRate(summary.orderDiffRate) : '—'}，${summary.overTolerance ? '已超差（差异说明随版本提交）' : '未超差'}。`
          : '') +
        '提交后车次资料固化不可修改，等待买家确认。',
      confirmLabel: '确认提交交割资料',
    });
    if (!values) return;
    await runAction({
      button: submitButton,
      feedback,
      method: 'POST',
      path: `/api/orders/${encodeURIComponent(order.orderNo)}/submit`,
      body: summary.overTolerance && noteText ? { diffNote: noteText } : {},
      busyLabel: '正在提交…',
      successMessage: '交割资料已提交并生成新版本，等待买家确认。',
      signal,
      reload,
    });
  });
  const actions = element('div', undefined, 'trade-actions');
  actions.append(submitButton);
  c.body.append(actions, feedback);
  return c.node;
}

// ---------- Order detail ----------

function summaryCard(order) {
  const isDelivery = order.pickupType === 'DELIVERY';
  const place = orderPlace(order);
  const c = card({
    title: '订单摘要',
    subtitle: `订单号 ${order.orderNo ?? '—'} · 最近更新 ${formatDateTime(order.updatedAt)}`,
    icon: 'order',
    actions: [orderBadge(order), pickupBadge(order.pickupType)],
  });
  c.body.append(priceBreakdown(sellerPriceItems(order)));

  c.body.append(
    kv([
      ['订单号', codeNode(order.orderNo)],
      ['订单状态', orderBadge(order)],
      ['提货方式', pickupBadge(order.pickupType)],
      ['结算方式', settlementBasisLabel(order.settlementBasis)],
      ['接单截止时间', formatDateTime(order.acceptDeadlineAt)],
      ['最新交割版本', order.latestVersion ? 'v' + order.latestVersion : '未提交'],
      ['买家确认版本', order.buyerConfirmedVersion ? 'v' + order.buyerConfirmedVersion : '未确认'],
      ['最近更新', formatDateTime(order.updatedAt)],
    ]),
  );

  c.body.append(element('p', '货源地与收货信息', 'trade-subheading'));
  const placeRows = [];
  const sourceText = place.sourceSiteName
    ? place.sourceSiteName + (place.sourceSiteAddress ? ' · ' + place.sourceSiteAddress : '')
    : '—';
  if (isDelivery) {
    placeRows.push(
      ['货源地', sourceText],
      ['收货地名称', place.deliveryName || '—'],
      ['收货地址', place.deliveryAddress || '—'],
      ['收货区域', place.deliveryRegion || '—'],
      ['要求到站时间', formatDateTime(order.requiredTime)],
    );
  } else {
    placeRows.push(
      ['提货地点（货源地）', sourceText],
      ['交货方式', '到货源地自提（自提免运费）'],
      ['要求提货时间', formatDateTime(order.requiredTime)],
    );
  }
  c.body.append(kv(placeRows));

  const record = order.returnRecord;
  if (
    record &&
    typeof record === 'object' &&
    (record.reason || record.createdAt || record.returnedAt || record.versionNumber != null)
  ) {
    c.body.append(element('p', '退回记录（每单仅可退回一次）', 'trade-subheading'));
    c.body.append(
      kv([
        ['退回原因', record.reason || '—'],
        ['退回时间', formatDateTime(record.createdAt ?? record.returnedAt)],
        ['被退回版本', record.versionNumber != null ? 'v' + record.versionNumber : '—'],
      ]),
    );
  }

  if (order.status === 'CLOSED') {
    c.body.append(closedNotice(order));
  } else if (order.completeReason || order.completedByRole === 'OPS') {
    c.body.append(
      notice(
        'info',
        `本单由运营代最终确认${order.completeReason ? '，原因：' + order.completeReason : ''}。`,
      ),
    );
  }
  return c.node;
}

function actionCard(order, env) {
  const { signal, reload, trips } = env;
  const isDelivery = order.pickupType === 'DELIVERY';
  const orderNo = order.orderNo ?? '';
  const basePath = `/api/orders/${encodeURIComponent(orderNo)}`;
  const status = order.status;

  if (status === 'PENDING_ACCEPT') {
    const c = card({
      title: '接单确认',
      subtitle: '请在接单截止时间前接单；超过截止时间订单将自动关闭并解冻买家资金。',
      icon: 'clock',
    });
    c.body.append(
      kv([
        ['接单截止时间', formatDateTime(order.acceptDeadlineAt)],
        ['订单单价', formatYuan(order.unitPriceFenPerTon) + ' 元/吨'],
        ['采购吨数', formatTons(order.purchaseKg) + ' 吨'],
        ['预计货款', formatYuan(order.estimatedFen) + ' 元'],
      ]),
    );
    c.body.append(
      notice(
        'info',
        `接单不改变资金与可供量；接单后请尽快「${isDelivery ? '开始配送' : '开始备货'}」。`,
      ),
    );
    const feedback = notice('info', '');
    feedback.hidden = true;
    const button = actionButton('接单', { kind: 'primary' });
    button.addEventListener('click', () => {
      runAction({
        button,
        feedback,
        method: 'POST',
        path: `${basePath}/accept`,
        body: {},
        busyLabel: '正在接单…',
        successMessage: `订单已接单，请尽快${isDelivery ? '开始配送' : '开始备货'}。`,
        signal,
        reload,
      });
    });
    const actions = element('div', undefined, 'trade-actions');
    actions.append(button);
    c.body.append(actions, feedback);
    return c.node;
  }

  if (status === 'ACCEPTED') {
    const actionLabel = isDelivery ? '开始配送' : '开始备货';
    const c = card({
      title: '开始履约',
      subtitle: `订单已接单，点击「${actionLabel}」后进入履约中，可登记车次与履约资料。`,
      icon: 'truck',
    });
    c.body.append(
      notice(
        'info',
        isDelivery
          ? '开始配送后请登记车次报备，并依次完成装货、铅封、在途、验封与卸货。'
          : '开始备货后等待买家提交自提车次报备，由卖家核验通过后登记装货与铅封。',
      ),
    );
    const feedback = notice('info', '');
    feedback.hidden = true;
    const button = actionButton(actionLabel, { kind: 'primary' });
    button.addEventListener('click', () => {
      runAction({
        button,
        feedback,
        method: 'POST',
        path: `${basePath}/start`,
        body: {},
        busyLabel: '正在开始履约…',
        successMessage: `已${actionLabel}，订单进入履约中。`,
        signal,
        reload,
      });
    });
    const actions = element('div', undefined, 'trade-actions');
    actions.append(button);
    c.body.append(actions, feedback);
    return c.node;
  }

  if (status === 'IN_DELIVERY') return null;

  if (status === 'PENDING_BUYER_CONFIRM') {
    const c = card({
      title: '等待买家确认',
      subtitle:
        '交割资料已固化并提交；买家确认收货后订单进入「待卖家确认」，买家退回后订单回到「履约中」（每单仅可退回一次）。',
      icon: 'clock',
    });
    c.body.append(
      notice(
        'info',
        `当前最新交割版本 v${order.latestVersion ?? '—'}，等待买家企业确认收货或退回。`,
      ),
    );
    if (order.latestVersionDetail)
      c.body.append(versionDetailNode(order.latestVersionDetail, order));
    return c.node;
  }

  if (status === 'PENDING_SELLER_CONFIRM') {
    const version = order.latestVersionDetail;
    const computed = trips && trips.length ? computeSettlementSummary(order, trips) : null;
    const settlementKg = version?.settlementKg ?? computed?.settlementKg ?? null;
    const settlementFen = version?.settlementFen ?? computed?.settlementFen ?? null;
    const frozenFen = Number.isSafeInteger(order.estimatedFen) ? order.estimatedFen : null;
    const refundFen =
      Number.isSafeInteger(settlementFen) && frozenFen != null ? frozenFen - settlementFen : null;
    const c = card({
      title: '最终确认',
      subtitle:
        '买家已确认收货，请核对交割版本与结算金额后最终确认；确认后将按结算金额扣款并解冻本单冻结金额。',
      icon: 'check',
    });
    c.body.append(
      kv([
        ['买家确认版本', order.buyerConfirmedVersion ? 'v' + order.buyerConfirmedVersion : '—'],
        ['最新交割版本', order.latestVersion ? 'v' + order.latestVersion : '—'],
        ['结算量', settlementKg != null ? formatTons(settlementKg) + ' 吨' : '—'],
        [
          '订单单价',
          Number.isSafeInteger(order.unitPriceFenPerTon)
            ? formatYuan(order.unitPriceFenPerTon) + ' 元/吨'
            : '—',
        ],
        ['结算金额', settlementFen != null ? formatYuan(settlementFen) + ' 元' : '—'],
        ['冻结金额（预计货款）', frozenFen != null ? formatYuan(frozenFen) + ' 元' : '—'],
        ['预计退回可用余额差额', refundFen != null ? formatYuan(refundFen) + ' 元' : '—'],
      ]),
    );
    if (version) {
      if (version.overTolerance || version.hasSealIssue) {
        c.body.append(
          notice(
            'warn',
            `本单存在${[version.overTolerance ? '超差' : '', version.hasSealIssue ? '铅封异常' : ''].filter(Boolean).join('与')}，买家确认时已阅知。`,
          ),
        );
      }
      c.body.append(versionDetailNode(version, order));
    }
    const feedback = notice('info', '');
    feedback.hidden = true;
    const button = actionButton('最终确认', { kind: 'primary' });
    button.addEventListener('click', async () => {
      const values = await confirmDialog({
        title: '最终确认交割结算',
        description:
          `订单 ${orderNo}：结算量 ${settlementKg != null ? formatTons(settlementKg) + ' 吨' : '—'}，结算金额 ${settlementFen != null ? formatYuan(settlementFen) + ' 元' : '—'}，冻结金额（预计货款） ${frozenFen != null ? formatYuan(frozenFen) + ' 元' : '—'}` +
          (refundFen != null ? `，预计退回可用余额 ${formatYuan(refundFen)} 元` : '') +
          '。确认后将按结算金额扣款并解冻本单冻结金额，订单变为已完成，不可撤销。',
        confirmLabel: '确认结算扣款',
      });
      if (!values) return;
      await runAction({
        button,
        feedback,
        method: 'POST',
        path: `${basePath}/final-confirm`,
        body: {},
        busyLabel: '正在结算…',
        successMessage: '最终确认完成，订单已完成并按结算金额扣款。',
        signal,
        reload,
      });
    });
    const actions = element('div', undefined, 'trade-actions');
    actions.append(button);
    c.body.append(actions, feedback);
    return c.node;
  }

  if (status === 'COMPLETED') {
    const version = order.latestVersionDetail;
    const c = card({
      title: '订单已完成',
      subtitle: '订单已结算完成，车次与交割版本资料只读留存。',
      icon: 'check',
    });
    c.body.append(
      kv([
        ['完成时间', formatDateTime(order.completedAt)],
        ['完成方式', order.completedByRole === 'OPS' ? '运营代最终确认' : '卖家最终确认'],
        [
          '结算金额',
          version && Number.isSafeInteger(version.settlementFen)
            ? formatYuan(version.settlementFen) + ' 元'
            : '—',
        ],
        ['完成原因', order.completeReason || '—'],
      ]),
    );
    c.body.append(
      notice(
        'success',
        '订单已完成：已按结算金额扣款、解冻本单冻结金额，并结清报价占用与成交吨数。',
      ),
    );
    if (version) c.body.append(versionDetailNode(version, order));
    return c.node;
  }

  if (status === 'CLOSED') {
    const c = card({
      title: '订单已关闭',
      subtitle: '已关闭订单只读，不可再接单、履约或确认。',
      icon: 'lock',
    });
    c.body.append(closedNotice(order));
    c.body.append(
      kv([
        ['关闭原因', orderStatusLabel('CLOSED', order.closeReason)],
        ['关闭时间', formatDateTime(order.closedAt)],
        [
          order.closeReason === 'OPS_CLOSE' ? '运营关闭原因' : '关闭说明',
          closeTextOf(order) || (order.closeReason === 'ACCEPT_TIMEOUT' ? '接单超时自动关闭' : '—'),
        ],
      ]),
    );
    if (order.latestVersionDetail)
      c.body.append(versionDetailNode(order.latestVersionDetail, order));
    return c.node;
  }

  const fallback = card({ title: '订单状态', icon: 'info' });
  fallback.body.append(notice('warn', '订单状态待核对，暂不提供操作；请刷新后重试。'));
  return fallback.node;
}

function buildOrderTimeline(order) {
  if (Array.isArray(order.timeline) && order.timeline.length) {
    const items = [];
    for (const entry of order.timeline) {
      if (!entry) continue;
      const label =
        entry.label ??
        entry.title ??
        EVENT_LABELS[entry.type] ??
        (entry.type ? String(entry.type) : '进度更新');
      const time = entry.time ?? entry.at ?? entry.createdAt ?? entry.created_at ?? null;
      const desc = timelineDetailText(entry);
      const state =
        entry.state ??
        (entry.type === 'BUYER_RETURNED' ||
        entry.type === 'OPS_CLOSED' ||
        entry.type === 'OPS_CLOSE' ||
        entry.type === 'CLOSED_TIMEOUT' ||
        entry.type === 'ACCEPT_TIMEOUT'
          ? 'alert'
          : entry.type === 'FINAL_CONFIRMED' || entry.type === 'OPS_PROXY_CONFIRMED'
            ? 'current'
            : '');
      items.push({ label, time, desc, state });
    }
    if (items.length) return timeline(items);
  }
  const isDelivery = order.pickupType === 'DELIVERY';
  const items = [];
  const add = (label, time, desc = '', state = 'done') => {
    if (time) items.push({ label, time, desc, state });
  };
  add('提交订单', order.createdAt);
  add('卖家接单', order.acceptedAt);
  add(isDelivery ? '开始配送' : '开始备货', order.startedAt);
  add(
    '提交交割资料',
    order.submittedAt,
    order.latestVersion ? `交割版本 v${order.latestVersion}` : '',
  );
  const record = order.returnRecord;
  if (record && (record.createdAt || record.returnedAt)) {
    items.push({
      label: '买家退回',
      time: record.createdAt ?? record.returnedAt,
      desc:
        `原因：${record.reason ?? '—'}` +
        (record.versionNumber != null ? `；被退回版本 v${record.versionNumber}` : ''),
      state: 'alert',
    });
  }
  add(
    '买家确认收货',
    order.buyerConfirmedAt,
    order.buyerConfirmedVersion ? `确认版本 v${order.buyerConfirmedVersion}` : '',
  );
  if (order.completedAt) {
    items.push({
      label: order.completedByRole === 'OPS' ? '运营代最终确认' : '卖家最终确认',
      time: order.completedAt,
      desc: order.completeReason ? `代确认原因：${order.completeReason}` : '',
      state: 'current',
    });
  }
  if (order.closedAt) {
    items.push({
      label: '订单关闭（' + (CLOSE_REASON_LABELS[order.closeReason] ?? '已关闭') + '）',
      time: order.closedAt,
      desc: closeTextOf(order),
      state: 'alert',
    });
  }
  return timeline(items, { emptyText: '暂无进度记录。' });
}

function buildOrderDetail(order, env) {
  const trips = Array.isArray(order.trips) ? order.trips : [];
  const detailEnv = { ...env, trips };
  const blocks = [summaryCard(order)];
  const action = actionCard(order, detailEnv);
  if (action) blocks.push(action);
  const progress = card({
    title: '进度时间线',
    subtitle: '节点时间以服务端记录为准。',
    icon: 'clock',
  });
  progress.body.append(buildOrderTimeline(order));
  blocks.push(progress.node);
  blocks.push(tripsCard(order, trips, detailEnv));
  if (order.status === 'IN_DELIVERY') blocks.push(submitCard(order, trips, detailEnv));
  return blocks;
}

// ---------- Order list ----------

function orderListStats(orders) {
  const count = (...statuses) => orders.filter((order) => statuses.includes(order.status)).length;
  const pending = count('PENDING_ACCEPT', 'ACCEPTED');
  return [
    stat({ label: '全部', value: String(orders.length), hint: '当前卖家全部订单' }),
    stat({
      label: '待处理',
      value: String(pending),
      hint: '待接单 + 已接单',
      accent: pending > 0,
    }),
    stat({
      label: '履约中',
      value: String(count('IN_DELIVERY')),
      hint: '车次登记与交割资料准备中',
    }),
    stat({
      label: '待确认',
      value: String(count('PENDING_BUYER_CONFIRM', 'PENDING_SELLER_CONFIRM')),
      hint: '待买家确认 + 待卖家最终确认',
    }),
    stat({ label: '已完成', value: String(count('COMPLETED')), hint: '已结算扣款' }),
    stat({ label: '已关闭', value: String(count('CLOSED')), hint: '接单超时或运营关闭' }),
  ];
}

function orderListCard(order) {
  const href = orderUrl(order.orderNo);
  const isDelivery = order.pickupType === 'DELIVERY';
  const place = orderPlace(order);
  const node = element('article', undefined, 'trade-row-card link-card');
  const head = element('header', undefined, 'trade-row-head');
  const title = element('div', undefined, 'trade-row-title');
  const link = element('a', order.orderNo ?? '订单号待核对', 'text-link');
  link.href = href;
  if (order.orderNo) link.setAttribute('aria-label', '查看订单 ' + order.orderNo + ' 详情');
  title.append(link, orderBadge(order), pickupBadge(order.pickupType));
  head.append(title, element('span', '查看详情 →', 'trade-small'));
  node.append(head);

  const route = isDelivery
    ? `${place.sourceSiteName || '货源地'} → ${place.deliveryName || place.deliveryRegion || place.deliveryAddress || '收货地'}`
    : `${place.sourceSiteName || '货源地'} → 到货源地自提`;
  node.append(element('p', route, 'trade-small'));

  const grid = element('div', undefined, 'trade-row-grid');
  const cells = [
    [
      '采购吨数',
      Number.isSafeInteger(order.purchaseKg) ? formatTons(order.purchaseKg) + ' 吨' : '—',
    ],
    [
      '订单单价',
      Number.isSafeInteger(order.unitPriceFenPerTon)
        ? formatYuan(order.unitPriceFenPerTon) + ' 元/吨'
        : '—',
    ],
    [
      '预计货款',
      Number.isSafeInteger(order.estimatedFen) ? formatYuan(order.estimatedFen) + ' 元' : '—',
    ],
    [isDelivery ? '要求到站时间' : '要求提货时间', formatDateTime(order.requiredTime)],
  ];
  if (order.status === 'PENDING_ACCEPT') {
    cells.push(['接单截止时间', formatDateTime(order.acceptDeadlineAt)]);
  }
  cells.push(['最近更新', formatDateTime(order.updatedAt)]);
  for (const [label, value] of cells) {
    const cell = element('div');
    cell.append(element('span', label), element('b', value));
    grid.append(cell);
  }
  node.append(grid);

  node.addEventListener('click', (event) => {
    if (event.target.closest?.('a, button')) return;
    if (window.getSelection?.()?.toString()) return;
    location.href = href;
  });
  return node;
}

function buildOrderListView(orders, { filters }) {
  const stats = element('div', undefined, 'trade-stats');
  stats.append(...orderListStats(orders));

  const c = card({
    title: '订单列表',
    subtitle: `仅展示当前卖家的订单，共 ${orders.length} 条；支持按状态、提货方式与关键字筛选。`,
    icon: 'truck',
  });

  const statusSelect = select({
    name: 'status',
    options: [
      { label: '全部状态', value: '' },
      ...Object.entries(ORDER_STATUS_META).map(([value, meta]) => ({ value, label: meta.label })),
    ],
    value: filters.status,
  });
  const pickupSelect = select({
    name: 'pickupType',
    options: [
      { label: '全部提货方式', value: '' },
      { label: '配送', value: 'DELIVERY' },
      { label: '自提', value: 'SELF_PICKUP' },
    ],
    value: filters.pickupType,
  });
  const keywordInput = input({
    name: 'keyword',
    type: 'search',
    placeholder: '搜索订单号 / 收货地 / 货源地',
    value: filters.keyword,
    maxlength: 64,
  });
  const resetButton = actionButton('重置');
  const keywordField = field('关键字', keywordInput);
  keywordField.style.flex = '2 1 240px';
  const filterBar = element('form', undefined, 'trade-filters');
  filterBar.setAttribute('role', 'search');
  filterBar.append(
    field('订单状态', statusSelect),
    field('提货方式', pickupSelect),
    keywordField,
    resetButton,
  );
  c.body.append(filterBar);

  const countLine = element('p', undefined, 'trade-small');
  const emptyHost = element('div');
  const listHost = element('div', undefined, 'trade-list');
  c.body.append(countLine, emptyHost, listHost);

  function resetAll() {
    statusSelect.value = '';
    pickupSelect.value = '';
    keywordInput.value = '';
    filters.status = '';
    filters.pickupType = '';
    filters.keyword = '';
    apply();
  }

  function apply() {
    filters.status = statusSelect.value;
    filters.pickupType = pickupSelect.value;
    filters.keyword = keywordInput.value.trim();
    const keyword = filters.keyword.toLowerCase();
    const matches = orders.filter((order) => {
      if (filters.status && order.status !== filters.status) return false;
      if (filters.pickupType && order.pickupType !== filters.pickupType) return false;
      if (!keyword) return true;
      const place = orderPlace(order);
      const haystack = [
        order.orderNo,
        place.deliveryName,
        place.deliveryRegion,
        place.deliveryAddress,
        place.sourceSiteName,
        place.sourceSiteAddress,
        order.pickupType === 'SELF_PICKUP' ? '到货源地自提' : '',
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return haystack.includes(keyword);
    });
    const filtered = Boolean(filters.status || filters.pickupType || keyword);
    countLine.textContent = filtered
      ? `筛选结果 ${matches.length} 条（全部 ${orders.length} 条）`
      : `共 ${orders.length} 条`;
    if (!matches.length) {
      listHost.replaceChildren();
      if (!orders.length) {
        emptyHost.replaceChildren(
          emptyBlock(
            '暂无订单',
            '买家下单后订单会出现在这里。请确认已发布有效报价，且买家已完成下单。',
          ),
        );
      } else {
        const empty = emptyBlock(
          '没有符合筛选条件的订单',
          '请调整订单状态、提货方式或关键字后重试。',
        );
        empty.append(actionButton('重置筛选', { onClick: resetAll }));
        emptyHost.replaceChildren(empty);
      }
      return;
    }
    emptyHost.replaceChildren();
    listHost.replaceChildren(...matches.map((order) => orderListCard(order)));
  }

  filterBar.addEventListener('submit', (event) => {
    event.preventDefault();
    apply();
  });
  statusSelect.addEventListener('change', apply);
  pickupSelect.addEventListener('change', apply);
  keywordInput.addEventListener('input', apply);
  resetButton.addEventListener('click', resetAll);
  apply();
  return [stats, c.node];
}

function renderOrderList({ root, signal }) {
  const filters = { status: '', pickupType: '', keyword: '' };
  const host = element('div', undefined, 'trade-stack');
  root.append(host);

  async function load() {
    host.replaceChildren(loadingBlock('正在读取订单…'));
    try {
      const payload = await tradeApi('seller', '/api/orders', { signal });
      if (signal?.aborted) return;
      const orders = Array.isArray(payload) ? payload : (payload?.orders ?? []);
      host.replaceChildren(...buildOrderListView(orders, { filters }));
    } catch (error) {
      if (error?.name === 'AbortError' || signal?.aborted) return;
      host.replaceChildren(errorBlock(error, load));
    }
  }
  load();
}

// ---------- Detail shell ----------

function renderOrderDetail({ root, orderNo, signal, reload }) {
  const top = element('div', undefined, 'trade-actions');
  const back = element('a', '返回订单列表', 'button');
  back.href = '/?page=seller-orders';
  const refreshButton = actionButton('刷新订单', { iconName: 'refresh', onClick: () => reload() });
  top.append(back, refreshButton);
  root.append(top);
  const host = element('div', undefined, 'trade-stack');
  root.append(host);
  let seq = 0;

  async function load() {
    const current = ++seq;
    host.replaceChildren(loadingBlock('正在读取订单详情…'));
    try {
      const payload = await tradeApi('seller', '/api/orders/' + encodeURIComponent(orderNo), {
        signal,
      });
      if (signal?.aborted || current !== seq) return;
      const order = payload?.order ?? payload;
      if (!order || typeof order !== 'object' || (!order.orderNo && !order.status)) {
        host.replaceChildren(
          emptyBlock(
            '未能读取订单详情',
            '服务端返回的订单数据不完整，请刷新后重试或返回订单列表。',
          ),
        );
        return;
      }
      host.replaceChildren(...buildOrderDetail(order, { signal, reload }));
    } catch (error) {
      if (error?.name === 'AbortError' || signal?.aborted || current !== seq) return;
      if (error?.status === 404) {
        const empty = emptyBlock(
          '未找到该订单',
          '订单号可能不存在，或该订单不属于当前卖家。请返回订单列表重新选择。',
        );
        empty.append(actionButton('重试', { iconName: 'refresh', onClick: load }));
        host.replaceChildren(empty);
      } else {
        host.replaceChildren(errorBlock(error, load));
      }
    }
  }
  load();
}

export function showSellerOrders(_data, options, _record, context = {}) {
  const reload = context?.reload ?? (() => location.reload());
  const signal = options?.signal;
  const flashMessage = flash;
  flash = null;
  const root = element('div', undefined, 'trade-stack');
  if (flashMessage) root.prepend(notice(flashMessage.kind, flashMessage.message));
  const orderNo = new URLSearchParams(location.search).get('order') || '';
  if (orderNo) renderOrderDetail({ root, orderNo, signal, reload });
  else renderOrderList({ root, signal, reload });
  return [root];
}
