// Buyer H5: order list and order detail (delivery confirmation, one-time return, self-pickup trip reports).
import { element, button } from '../ui.js';
import {
  CLOSE_REASON_LABELS,
  errorMessage,
  formatDateTime,
  formatDiffRate,
  formatRateInline,
  formatTons,
  formatYuan,
  tradeApi,
  TRANSIT_TYPE_LABELS,
} from '../trading-common.js';
import {
  badge,
  buyerImage,
  card,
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
  stepper,
  timeline,
  withBusy,
} from './trading-ui.js';

const FLOW = [
  ['PENDING_ACCEPT', '待接单'],
  ['ACCEPTED', '已接单'],
  ['IN_DELIVERY', '履约中'],
  ['PENDING_BUYER_CONFIRM', '待买家确认'],
  ['PENDING_SELLER_CONFIRM', '待卖家确认'],
  ['COMPLETED', '已完成'],
];

// Pairs are [label, value] for the shared select() helper.
const STATUS_FILTERS = [
  ['全部订单', 'ALL'],
  ['待接单', 'PENDING_ACCEPT'],
  ['已接单', 'ACCEPTED'],
  ['履约中', 'IN_DELIVERY'],
  ['待买家确认', 'PENDING_BUYER_CONFIRM'],
  ['待卖家确认', 'PENDING_SELLER_CONFIRM'],
  ['已完成', 'COMPLETED'],
  ['已关闭', 'CLOSED'],
];

// Survives the full page reload triggered by buyer actions (same module instance until navigation).
let flash = null;

function setFlash(kind, message) {
  flash = message ? { kind, message } : null;
}

function firstValue(...values) {
  for (const value of values) {
    if (value !== undefined && value !== null && value !== '') return value;
  }
  return undefined;
}

function pickField(source, ...keys) {
  if (!source || typeof source !== 'object') return undefined;
  for (const key of keys) {
    const value = source[key];
    if (value !== undefined && value !== null) return value;
  }
  return undefined;
}

function textOr(value, fallback = '—') {
  return value === undefined || value === null || value === '' ? fallback : String(value);
}

function trimEnd(text) {
  return String(text ?? '')
    .replace(/[。．.!！\s]+$/u, '')
    .trim();
}

function sentence(...parts) {
  const text = parts
    .map((part) => trimEnd(part))
    .filter(Boolean)
    .join('。');
  return text ? text + '。' : '';
}

function yuanUnit(fen) {
  return Number.isSafeInteger(fen) ? formatYuan(fen) + ' 元' : '—';
}

function tonsUnit(kg) {
  return Number.isSafeInteger(kg) ? formatTons(kg) + ' 吨' : '—';
}

function rateText(fen) {
  return Number.isSafeInteger(fen) ? formatRateInline(fen) : '—';
}

function joinParts(...parts) {
  const list = parts
    .map((part) => (typeof part === 'string' ? part.trim() : part))
    .filter((part) => part !== undefined && part !== null && part !== '');
  return list.length ? list.join(' · ') : '—';
}

function parseYuanText(text) {
  if (typeof text !== 'string') return null;
  const normalized = text.replace(/[,\s]/g, '').replace(/^−/, '-');
  const match = /^(-?)(\d+)\.(\d{2})$/.exec(normalized);
  if (!match) return null;
  const fen = Number(match[2]) * 100 + Number(match[3]);
  if (!Number.isSafeInteger(fen)) return null;
  return match[1] ? -fen : fen;
}

function normalizeAccount(account) {
  if (!account || typeof account !== 'object') return null;
  if ([account.totalFen, account.reservedFen, account.availableFen].every(Number.isSafeInteger)) {
    return {
      totalFen: account.totalFen,
      reservedFen: account.reservedFen,
      availableFen: account.availableFen,
    };
  }
  const totalFen = parseYuanText(account.total);
  const reservedFen = parseYuanText(account.reserved);
  const availableFen = parseYuanText(account.available);
  if (![totalFen, reservedFen, availableFen].every(Number.isSafeInteger)) return null;
  return { totalFen, reservedFen, availableFen };
}

function parseMaybeJson(value) {
  if (typeof value !== 'string') return value ?? null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function detailHref(orderNo) {
  return '/buyer/?page=order-detail&id=' + encodeURIComponent(String(orderNo ?? ''));
}

function basisText(value) {
  if (value === 'LOADED_WEIGHT') return '按装结算';
  if (value === 'UNLOADED_WEIGHT') return '按卸结算';
  if (typeof value === 'string' && value.trim()) return value.trim();
  return '未约定';
}

// ---- Order field accessors (tolerant to camelCase / snake_case snapshots) ----
function orderNoOf(order) {
  return firstValue(pickField(order, 'orderNo', 'order_no', 'code'));
}

function orderStatus(order) {
  return pickField(order, 'status', 'orderStatus') ?? '';
}

function orderPickup(order) {
  return pickField(order, 'pickupType', 'pickup_type') ?? '';
}

function purchaseKgOf(order) {
  return pickField(order, 'purchaseKg', 'purchaseWeightKg', 'purchase_kg');
}

function estimatedFenOf(order) {
  return pickField(order, 'estimatedFen', 'estimatedAmountFen', 'estimated_fen', 'estimatedAmount');
}

function unitPriceOf(order) {
  return pickField(order, 'unitPriceFenPerTon', 'unitPriceFen', 'unit_price_fen_per_ton');
}

function exFactoryOf(order) {
  return pickField(order, 'exFactoryFenPerTon', 'exFactoryFen', 'ex_factory_fen_per_ton');
}

function freightOf(order) {
  return pickField(order, 'freightFenPerTon', 'freightFen', 'freight_fen_per_ton');
}

function arrivalOf(order) {
  return pickField(order, 'arrivalFenPerTon', 'arrivalFen', 'arrival_fen_per_ton');
}

function requiredTimeOf(order) {
  return pickField(order, 'requiredTime', 'requiredTimeAt', 'required_time');
}

function createdAtOf(order) {
  return pickField(order, 'createdAt', 'created_at');
}

function latestVersionOf(order) {
  const version = pickField(order, 'latestVersion', 'latest_version');
  return Number.isSafeInteger(version) ? version : null;
}

function sellerNameOf(order) {
  const seller = order?.seller;
  if (seller && typeof seller === 'object' && typeof seller.name === 'string') return seller.name;
  return pickField(order, 'sellerName', 'seller_name');
}

function sourceSiteOf(order) {
  const site = order?.sourceSite;
  if (site && typeof site === 'object') {
    return {
      name: firstValue(
        pickField(site, 'name', 'siteName', 'sourceSiteName'),
        pickField(order, 'sourceSiteName', 'sourceName'),
      ),
      address: firstValue(
        pickField(site, 'address', 'siteAddress', 'sourceSiteAddress'),
        pickField(order, 'sourceSiteAddress', 'sourceAddress'),
      ),
    };
  }
  return {
    name: pickField(order, 'sourceSiteName', 'sourceName'),
    address: pickField(order, 'sourceSiteAddress', 'sourceAddress'),
  };
}

function deliveryOf(order) {
  const raw = order?.deliveryAddress;
  if (raw && typeof raw === 'object') {
    const region = firstValue(
      pickField(raw, 'region', 'deliveryRegion'),
      joinParts(pickField(raw, 'province'), pickField(raw, 'city'), pickField(raw, 'district')),
    );
    return {
      name: firstValue(pickField(raw, 'name', 'deliveryName'), pickField(order, 'deliveryName')),
      address: firstValue(
        pickField(raw, 'address', 'detail', 'detailAddress', 'fullAddress', 'deliveryAddress'),
        pickField(order, 'deliveryAddressText', 'deliveryAddressDetail'),
      ),
      region: region === '—' ? undefined : region,
    };
  }
  return {
    name: pickField(order, 'deliveryName', 'deliveryAddressName'),
    address: typeof raw === 'string' ? raw : pickField(order, 'deliveryAddressDetail'),
    region: pickField(order, 'deliveryRegion'),
  };
}

function closeSummary(order) {
  const reason = pickField(order, 'closeReason', 'close_reason');
  const text = pickField(
    order,
    'closeReasonText',
    'close_reason_text',
    'closeReasonDetail',
    'reason',
  );
  const label =
    CLOSE_REASON_LABELS[reason] ??
    (typeof reason === 'string' && reason.trim() ? reason.trim() : '已关闭');
  return {
    label,
    text: typeof text === 'string' && text.trim() ? text.trim() : '',
  };
}

function completeMode(order) {
  const role = pickField(order, 'completedByRole', 'completed_by_role');
  const reason = pickField(order, 'completeReason', 'complete_reason');
  const mode =
    role === 'OPS' || role === 'ops'
      ? '运营代最终确认'
      : role === 'SELLER' || role === 'seller'
        ? '卖家最终确认'
        : '已完成';
  return {
    mode,
    reason: typeof reason === 'string' && reason.trim() ? reason.trim() : '',
  };
}

function versionDetailOf(order) {
  const raw = parseMaybeJson(
    firstValue(
      pickField(order, 'latestVersionDetail', 'latestVersionDetailJson', 'latest_version_detail'),
      pickField(order, 'versionDetail'),
    ),
  );
  if (!raw || typeof raw !== 'object') return null;
  return {
    version: firstValue(
      pickField(raw, 'version', 'versionNumber', 'version_number'),
      latestVersionOf(order),
    ),
    loadedTotalKg: pickField(raw, 'loadedTotalKg', 'totalLoadedKg', 'loaded_total_kg'),
    unloadedTotalKg: pickField(raw, 'unloadedTotalKg', 'totalUnloadedKg', 'unloaded_total_kg'),
    settlementKg: pickField(raw, 'settlementKg', 'settlement_kg'),
    settlementFen: pickField(raw, 'settlementFen', 'settlementAmountFen', 'settlement_fen'),
    orderDiffRate: pickField(raw, 'orderDiffRate', 'order_diff_rate', 'diffRate'),
    overTolerance: Boolean(pickField(raw, 'overTolerance', 'over_tolerance')),
    diffNote: pickField(raw, 'diffNote', 'diff_note', 'differenceNote') ?? '',
    hasSealIssue: Boolean(pickField(raw, 'hasSealIssue', 'has_seal_issue', 'sealIssue')),
    submittedAt: pickField(raw, 'submittedAt', 'submitted_at', 'createdAt'),
  };
}

function returnRecordOf(order) {
  const raw = parseMaybeJson(pickField(order, 'returnRecord', 'return_record'));
  if (!raw || typeof raw !== 'object') return null;
  const snapshotRaw = parseMaybeJson(
    pickField(raw, 'snapshot', 'snapshotJson', 'snapshot_json', 'versionSnapshot'),
  );
  const snapshot =
    snapshotRaw && typeof snapshotRaw === 'object'
      ? snapshotRaw.summary && typeof snapshotRaw.summary === 'object'
        ? snapshotRaw.summary
        : snapshotRaw
      : null;
  return {
    reason: pickField(raw, 'reason', 'returnReason'),
    createdAt: pickField(raw, 'createdAt', 'returnedAt', 'created_at', 'returned_at'),
    versionNumber: pickField(raw, 'versionNumber', 'version', 'version_number'),
    snapshot,
  };
}

// ---- Shared small UI helpers ----
function emptyWithActions(title, description, actions) {
  const wrap = element('div', undefined, 'trade-stack-sm');
  wrap.append(emptyBlock(title, description));
  if (actions.length) {
    const bar = element('div', undefined, 'buyer-empty-actions');
    bar.append(...actions);
    wrap.append(bar);
  }
  return wrap;
}

function line(label, value) {
  return element('p', `${label}：${textOr(value)}`, 'trade-line');
}

function disposeImages(root) {
  for (const figure of root.querySelectorAll('.trade-photo')) figure.dispose?.();
}

function photoOf(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') {
    return { url: '/api/attachments/' + encodeURIComponent(String(value)) };
  }
  if (typeof value === 'string') return value.trim() ? { url: value } : null;
  if (typeof value !== 'object') return null;
  if (typeof value.url === 'string' && value.url) return value;
  const id = firstValue(value.id, value.attachmentId, value.attachment_id);
  if (id !== undefined) {
    return { ...value, url: '/api/attachments/' + encodeURIComponent(String(id)) };
  }
  return null;
}

function photoGrid(photos, signal, alt) {
  const list = Array.isArray(photos) ? photos : photos ? [photos] : [];
  const grid = element('div', undefined, 'trade-photo-grid');
  for (const photo of list) {
    const attachment = photoOf(photo);
    if (attachment?.url) grid.append(buyerImage(attachment, { signal, alt }));
  }
  return grid.childElementCount ? grid : null;
}

function ticketsBlock(tickets, emptyText, signal) {
  const list = Array.isArray(tickets) ? tickets : [];
  const wrap = element('div', undefined, 'buyer-tickets');
  if (!list.length) {
    wrap.append(element('p', emptyText, 'trade-small'));
    return wrap;
  }
  for (const ticket of list) {
    const item = element('div', undefined, 'buyer-ticket');
    item.append(line('凭证编号', pickField(ticket, 'ticketNo', 'ticket_no', 'code')));
    const description = pickField(ticket, 'description', 'desc', 'note');
    if (description) item.append(line('说明', description));
    const photos = pickField(
      ticket,
      'photos',
      'attachments',
      'photoAttachments',
      'ticketPhotos',
      'ticket_photos',
    );
    const grid = photoGrid(photos, signal, '磅单照片');
    if (grid) item.append(grid);
    wrap.append(item);
  }
  return wrap;
}

function textInput(name, value, placeholder, maxlength, type = 'text') {
  const control = input({ type, value, placeholder, name, maxlength });
  control.setAttribute('autocomplete', 'off');
  return control;
}

function validateTripReport(plate, name, phone) {
  const plateNo = String(plate ?? '').trim();
  const driverName = String(name ?? '').trim();
  const driverPhone = String(phone ?? '').trim();
  if (plateNo.length < 1 || plateNo.length > 20) throw new Error('车牌号应为 1–20 个字符。');
  if (driverName.length < 1 || driverName.length > 40)
    throw new Error('司机姓名应为 1–40 个字符。');
  if (!/^1\d{10}$/.test(driverPhone)) throw new Error('司机手机号应为以 1 开头的 11 位数字。');
  return { plateNo, driverName, driverPhone };
}

// ---- Trip rendering ----
function stepNode(title, done, statusNode) {
  const step = element('section', undefined, 'trade-step ' + (done ? 'done' : 'pending'));
  const heading = document.createElement('h4');
  heading.append(element('span', title));
  if (statusNode) heading.append(statusNode);
  step.append(heading);
  return step;
}

function reportStep(trip, { isSelf, reportStatus }) {
  const step = stepNode('报备', reportStatus === 'VERIFIED', reportBadge(reportStatus));
  step.append(
    line('车牌号', pickField(trip, 'plateNo', 'plate_no')),
    line('司机姓名', pickField(trip, 'driverName', 'driver_name')),
    line('司机手机号', pickField(trip, 'driverPhone', 'driver_phone')),
    line('报备时间', formatDateTime(pickField(trip, 'reportedAt', 'reported_at'))),
  );
  const verifiedAt = pickField(trip, 'verifiedAt', 'verified_at');
  if (verifiedAt) step.append(line('核验时间', formatDateTime(verifiedAt)));
  const updatedAt = pickField(trip, 'reportUpdatedAt', 'report_updated_at');
  if (updatedAt) step.append(line('最近修改', formatDateTime(updatedAt)));
  if (reportStatus === 'PENDING_VERIFY') {
    step.append(
      element('p', isSelf ? '等待卖家核验，核验通过后方可装货。' : '等待报备生效。', 'trade-small'),
    );
  }
  return step;
}

function loadStep(trip, loadedKg, signal) {
  const loadedAt = pickField(trip, 'loadedAt', 'loaded_at');
  const loaded = (Number.isSafeInteger(loadedKg) && loadedKg > 0) || Boolean(loadedAt);
  const step = stepNode('装货', loaded, null);
  if (!loaded) {
    step.append(element('p', '尚未登记装货重量与凭证。', 'trade-small'));
    return step;
  }
  step.append(line('装货重量', tonsUnit(loadedKg)));
  if (loadedAt) step.append(line('装货时间', formatDateTime(loadedAt)));
  step.append(element('p', '装货凭证', 'trade-step-label'));
  step.append(
    ticketsBlock(pickField(trip, 'loadTickets', 'load_tickets'), '尚未登记装货凭证', signal),
  );
  return step;
}

function sealStep(trip, signal) {
  const sealNo = pickField(trip, 'sealNo', 'seal_no');
  const sealAt = pickField(trip, 'sealAt', 'seal_at');
  const photo = photoOf(pickField(trip, 'sealPhoto', 'seal_photo', 'sealPhotoAttachment'));
  const done = Boolean(sealNo) || Boolean(sealAt);
  const step = stepNode('铅封', done, null);
  if (!done && !photo) {
    step.append(element('p', '尚未加铅封。', 'trade-small'));
    return step;
  }
  if (sealNo) step.append(line('铅封编号', sealNo));
  if (sealAt) step.append(line('铅封时间', formatDateTime(sealAt)));
  const grid = photoGrid(photo ? [photo] : [], signal, '铅封照片');
  if (grid) step.append(grid);
  else if (done) step.append(element('p', '暂无铅封照片。', 'trade-small'));
  return step;
}

function transitStep(trip) {
  const events = Array.isArray(trip.transitEvents)
    ? trip.transitEvents
    : Array.isArray(trip.transit_events)
      ? trip.transit_events
      : [];
  const arrivedAt = pickField(trip, 'arrivedAt', 'arrived_at');
  const done = events.length > 0 || Boolean(arrivedAt);
  const step = stepNode('在途', done, null);
  if (!done) {
    step.append(element('p', '尚未登记发车与在途节点。', 'trade-small'));
    return step;
  }
  const items = events.map((event) => {
    const type = pickField(event, 'type', 'eventType');
    return {
      label:
        (TRANSIT_TYPE_LABELS[type] ?? textOr(type, '在途')) +
        ' · ' +
        textOr(pickField(event, 'location', 'place'), '地点待核对'),
      time: pickField(event, 'createdAt', 'at', 'time', 'created_at'),
      desc: firstValue(pickField(event, 'note', 'desc', 'description')),
      state: 'done',
    };
  });
  step.append(timeline(items, { emptyText: '已到达，暂无节点记录' }));
  return step;
}

function sealCheckStep(trip, signal) {
  const result = pickField(trip, 'sealCheckResult', 'seal_check_result');
  const note = pickField(trip, 'sealCheckNote', 'seal_check_note');
  const checkedAt = pickField(trip, 'sealCheckedAt', 'seal_checked_at');
  const done = Boolean(result);
  let statusNode = null;
  if (result === 'NORMAL') statusNode = badge('验封正常', 'success', { plain: true });
  else if (result === 'ABNORMAL') statusNode = badge('验封异常', 'danger', { plain: true });
  else if (result) statusNode = badge(textOr(result), 'muted', { plain: true });
  const step = stepNode('验封', done, statusNode);
  if (!done) {
    step.append(element('p', '尚未登记验封结果。', 'trade-small'));
    return step;
  }
  const resultText = result === 'NORMAL' ? '正常' : result === 'ABNORMAL' ? '异常' : textOr(result);
  step.append(line('验封结果', resultText));
  if (checkedAt) step.append(line('验封时间', formatDateTime(checkedAt)));
  if (note) step.append(line('异常说明', note));
  const photos = photoGrid(
    pickField(trip, 'sealCheckPhotos', 'seal_check_photos', 'unsealExceptionPhotos'),
    signal,
    '验封异常照片',
  );
  if (photos) step.append(photos);
  return step;
}

function unloadStep(trip, signal) {
  const unloadedKg = pickField(trip, 'unloadedWeightKg', 'unloaded_weight_kg');
  const unloadedAt = pickField(trip, 'unloadedAt', 'unloaded_at');
  const done = (Number.isSafeInteger(unloadedKg) && unloadedKg > 0) || Boolean(unloadedAt);
  const step = stepNode('卸货', done, null);
  if (!done) {
    step.append(element('p', '尚未登记卸货重量与凭证。', 'trade-small'));
    return step;
  }
  step.append(line('卸货重量', tonsUnit(unloadedKg)));
  if (unloadedAt) step.append(line('卸货时间', formatDateTime(unloadedAt)));
  step.append(element('p', '卸货凭证', 'trade-step-label'));
  step.append(
    ticketsBlock(pickField(trip, 'unloadTickets', 'unload_tickets'), '尚未登记卸货凭证', signal),
  );
  return step;
}

function createTripBlock(orderNo, signal, reload) {
  const block = element('section', undefined, 'buyer-subcard');
  block.append(element('h3', '新增提货车次'));
  const form = element('form', undefined, 'buyer-subform');
  form.noValidate = true;
  const plateInput = textInput('plateNo', '', '如 苏E12345', 20);
  const nameInput = textInput('driverName', '', '司机姓名', 40);
  const phoneInput = textInput('driverPhone', '', '11 位手机号', 11, 'tel');
  phoneInput.setAttribute('inputmode', 'numeric');
  const grid = element('div', undefined, 'trade-form-grid');
  grid.append(
    field('车牌号', plateInput, { hint: '1–20 个字符' }),
    field('司机姓名', nameInput, { hint: '1–40 个字符' }),
    field('司机手机号', phoneInput, { hint: '11 位数字，以 1 开头' }),
  );
  const createNotice = notice('error', '');
  createNotice.hidden = true;
  const submit = button('提交报备', 'submit', 'button primary');
  const actions = element('div', undefined, 'trade-actions');
  actions.append(submit);
  form.append(grid, createNotice, actions);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (signal.aborted) return;
    let values;
    try {
      values = validateTripReport(plateInput.value, nameInput.value, phoneInput.value);
    } catch (error) {
      setNotice(createNotice, 'error', errorMessage(error));
      return;
    }
    setNotice(createNotice, 'error', '');
    await withBusy(
      submit,
      async () => {
        try {
          await tradeApi('buyer', `/api/orders/${encodeURIComponent(orderNo)}/trips`, {
            method: 'POST',
            body: values,
            signal,
          });
        } catch (error) {
          if (error?.name === 'AbortError' || signal.aborted) return;
          setNotice(createNotice, 'error', errorMessage(error));
          return;
        }
        if (signal.aborted) return;
        setFlash('success', `车次 ${values.plateNo} 已提交报备，等待卖家核验。`);
        await reload();
      },
      '正在提交…',
    );
  });
  block.append(form);
  return block;
}

function tripManageBlock(
  trip,
  { orderNo, signal, reload, tripId, seq, plateNo, driverName, driverPhone, loaded },
) {
  const block = element('section', undefined, 'buyer-subcard buyer-trip-manage');
  const manageNotice = notice('error', '');
  manageNotice.hidden = true;
  if (!tripId) {
    block.append(element('p', '车次标识缺失，暂无法修改或删除，请刷新后重试。', 'trade-small'));
    return block;
  }
  const path = `/api/orders/${encodeURIComponent(orderNo)}/trips/${encodeURIComponent(String(tripId))}`;

  if (!loaded) {
    block.append(element('h3', '修改报备'));
    const form = element('form', undefined, 'buyer-subform');
    form.noValidate = true;
    const plate = textInput('plateNo', plateNo ?? '', '车牌号', 20);
    const name = textInput('driverName', driverName ?? '', '司机姓名', 40);
    const phone = textInput('driverPhone', driverPhone ?? '', '11 位手机号', 11, 'tel');
    phone.setAttribute('inputmode', 'numeric');
    const grid = element('div', undefined, 'trade-form-grid');
    grid.append(
      field('车牌号', plate, { hint: '1–20 个字符' }),
      field('司机姓名', name, { hint: '1–40 个字符' }),
      field('司机手机号', phone, { hint: '11 位数字，以 1 开头' }),
    );
    const save = button('保存并重新提交核验', 'submit', 'button primary');
    const actions = element('div', undefined, 'trade-actions');
    actions.append(save);
    form.append(grid, manageNotice, actions);
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (signal.aborted) return;
      let values;
      try {
        values = validateTripReport(plate.value, name.value, phone.value);
      } catch (error) {
        setNotice(manageNotice, 'error', errorMessage(error));
        return;
      }
      setNotice(manageNotice, 'error', '');
      await withBusy(
        save,
        async () => {
          try {
            await tradeApi('buyer', path, { method: 'PATCH', body: values, signal });
          } catch (error) {
            if (error?.name === 'AbortError' || signal.aborted) return;
            setNotice(manageNotice, 'error', errorMessage(error));
            return;
          }
          if (signal.aborted) return;
          setFlash('success', `第 ${seq} 车报备已更新并重新提交卖家核验。`);
          await reload();
        },
        '正在保存…',
      );
    });
    block.append(form);
    block.append(
      element(
        'p',
        '卖家核验前可修改车牌号、司机姓名与手机号，或删除该车次；保存修改后将重新回到「待核验」。',
        'trade-small',
      ),
    );
    const remove = button('删除车次', 'button buyer-danger-button');
    remove.addEventListener('click', async () => {
      if (signal.aborted) return;
      const confirmed = await confirmDialog({
        title: '删除提货车次',
        description: `确认删除第 ${seq} 车（${textOr(plateNo, '车牌待核对')}）？删除后报备信息与已上传照片引用将一并移除，需重新新增并等待卖家核验。`,
        confirmLabel: '确认删除',
        cancelLabel: '取消',
        danger: true,
      });
      if (!confirmed || signal.aborted) return;
      setNotice(manageNotice, 'error', '');
      await withBusy(
        remove,
        async () => {
          try {
            await tradeApi('buyer', path, { method: 'DELETE', signal });
          } catch (error) {
            if (error?.name === 'AbortError' || signal.aborted) return;
            setNotice(manageNotice, 'error', errorMessage(error));
            return;
          }
          if (signal.aborted) return;
          setFlash('success', `已删除第 ${seq} 车，可重新新增提货车次并提交报备。`);
          await reload();
        },
        '正在删除…',
      );
    });
    const removeActions = element('div', undefined, 'trade-actions');
    removeActions.append(remove);
    block.append(removeActions);
    return block;
  }

  block.append(element('h3', '修改司机手机号'));
  block.append(
    element(
      'p',
      `车牌号 ${textOr(plateNo)} 与司机 ${textOr(driverName)} 已随装货锁定；仅可修改司机手机号，如需更换车辆或司机请联系卖家处理。`,
      'trade-small',
    ),
  );
  const form = element('form', undefined, 'buyer-subform');
  form.noValidate = true;
  const phone = textInput('driverPhone', driverPhone ?? '', '11 位手机号', 11, 'tel');
  phone.setAttribute('inputmode', 'numeric');
  const save = button('保存手机号', 'submit', 'button primary');
  const actions = element('div', undefined, 'trade-actions');
  actions.append(save);
  form.append(field('司机手机号', phone, { hint: '11 位数字，以 1 开头' }), manageNotice, actions);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (signal.aborted) return;
    const driverPhoneValue = phone.value.trim();
    if (!/^1\d{10}$/.test(driverPhoneValue)) {
      setNotice(manageNotice, 'error', '司机手机号应为以 1 开头的 11 位数字。');
      return;
    }
    setNotice(manageNotice, 'error', '');
    await withBusy(
      save,
      async () => {
        try {
          await tradeApi('buyer', path, {
            method: 'PATCH',
            body: { driverPhone: driverPhoneValue },
            signal,
          });
        } catch (error) {
          if (error?.name === 'AbortError' || signal.aborted) return;
          setNotice(manageNotice, 'error', errorMessage(error));
          return;
        }
        if (signal.aborted) return;
        setFlash('success', `第 ${seq} 车司机手机号已更新。`);
        await reload();
      },
      '正在保存…',
    );
  });
  block.append(form);
  return block;
}

function tripCard(trip, { orderNo, signal, reload, canManage, isSelf }) {
  const seq = firstValue(pickField(trip, 'seq', 'sequence'), '?');
  const tripId = pickField(trip, 'id', 'tripId', 'trip_id');
  const plateNo = pickField(trip, 'plateNo', 'plate_no');
  const driverName = pickField(trip, 'driverName', 'driver_name');
  const driverPhone = pickField(trip, 'driverPhone', 'driver_phone');
  const reportStatus = pickField(trip, 'reportStatus', 'report_status') ?? 'PENDING_VERIFY';
  const rejectReason = pickField(trip, 'rejectReason', 'reject_reason');
  const loadedKg = pickField(trip, 'loadedWeightKg', 'loaded_weight_kg');
  const loadedAt = pickField(trip, 'loadedAt', 'loaded_at');
  const loaded = (Number.isSafeInteger(loadedKg) && loadedKg > 0) || Boolean(loadedAt);

  const node = element('article', undefined, 'trade-trip buyer-trip');
  const head = element('div', undefined, 'trade-trip-head');
  const heading = element('h3');
  heading.append(
    element('span', `第 ${seq} 车 · ${textOr(plateNo, '车牌待核对')}`),
    reportBadge(reportStatus),
  );
  head.append(heading);
  node.append(head);
  if (reportStatus === 'REJECTED' && rejectReason) {
    node.append(
      notice(
        'error',
        `卖家已驳回该车次报备：${rejectReason}${canManage ? '。请修改报备信息后重新提交核验。' : ''}`,
      ),
    );
  }

  const steps = element('div', undefined, 'trade-trip-steps');
  steps.append(reportStep(trip, { isSelf, reportStatus }));
  steps.append(loadStep(trip, loadedKg, signal));
  steps.append(sealStep(trip, signal));
  if (!isSelf) {
    steps.append(transitStep(trip));
    steps.append(sealCheckStep(trip, signal));
    steps.append(unloadStep(trip, signal));
  }
  node.append(steps);
  if (isSelf) {
    node.append(
      element('p', '自提车次完成装货并加铅封即视为交货，不登记在途、验封与卸货。', 'trade-small'),
    );
  }
  if (canManage) {
    node.append(
      tripManageBlock(trip, {
        orderNo,
        signal,
        reload,
        tripId,
        seq,
        plateNo,
        driverName,
        driverPhone,
        loaded,
      }),
    );
  }
  return node;
}

function orderTripsCard(order, { orderNo, pickup, status, signal, reload }) {
  const isSelf = pickup === 'SELF_PICKUP';
  const canManage = isSelf && status === 'IN_DELIVERY';
  const trips = Array.isArray(order.trips) ? order.trips : [];
  const cardNode = card({
    title: canManage ? '提货车次' : '车次明细',
    icon: 'truck',
    className: 'buyer-trips',
    subtitle: canManage
      ? '报备由买家提交，卖家核验通过后方可装货；装货后车牌与司机锁定，仅可修改手机号。'
      : trips.length
        ? `共 ${trips.length} 车`
        : undefined,
  });
  if (canManage) cardNode.body.append(createTripBlock(orderNo, signal, reload));
  if (!trips.length) {
    cardNode.body.append(
      emptyBlock(
        '暂无车次',
        canManage
          ? '尚未报备车次，请在上方新增提货车次并提交报备。'
          : isSelf
            ? '买家报备提货车次并经卖家核验后，这里会展示各车次的报备、装货与铅封进度。'
            : '订单进入履约中后，卖家报备车次并登记装货、铅封、在途、验封、卸货，这里会展示每车的详细记录与凭证照片。',
      ),
    );
    return cardNode.node;
  }
  const list = element('div', undefined, 'trade-stack-sm');
  for (const trip of trips)
    list.append(tripCard(trip, { orderNo, signal, reload, canManage, isSelf }));
  cardNode.body.append(list);
  return cardNode.node;
}

// ---- Detail cards ----
function orderHeadCard(order, orderNo) {
  const status = orderStatus(order);
  const pickup = orderPickup(order);
  const sellerName = sellerNameOf(order);
  const cardNode = card({
    title: '订单 ' + orderNo,
    subtitle: sellerName ? '卖家：' + sellerName : undefined,
    icon: 'order',
    className: 'buyer-order-head',
  });
  const chips = element('div', undefined, 'trade-chip-list');
  chips.append(orderBadge(order), pickupBadge(pickup));
  const version = latestVersionOf(order);
  if (version !== null) chips.append(badge('最新交割版本 v' + version, 'info', { plain: true }));
  const confirmedVersion = pickField(order, 'buyerConfirmedVersion', 'buyer_confirmed_version');
  if (confirmedVersion !== undefined && Number(confirmedVersion) > 0) {
    chips.append(badge('买家确认版本 v' + confirmedVersion, 'success', { plain: true }));
  }
  cardNode.body.append(chips);

  if (status === 'CLOSED') {
    const close = closeSummary(order);
    cardNode.body.append(
      notice(
        'error',
        sentence(
          '订单已关闭（' + close.label + '）',
          close.text ? '关闭原因：' + close.text : '',
          '本单预计货款已解冻并释放报价占用（如适用），无需后续操作',
        ),
      ),
    );
  } else if (status === 'COMPLETED') {
    const done = completeMode(order);
    cardNode.body.append(
      notice(
        'success',
        sentence(
          '订单已完成（' + done.mode + '）',
          done.reason ? '完成原因：' + done.reason : '',
          '资金已按交割版本结算金额扣款并结清占用',
        ),
      ),
    );
  }

  const rows = [
    ['订单号', element('span', orderNo, 'trade-code')],
    ['下单时间', formatDateTime(createdAtOf(order))],
    [
      pickup === 'SELF_PICKUP' ? '要求提货时间' : '要求到站时间',
      formatDateTime(requiredTimeOf(order)),
    ],
  ];
  const acceptDeadline = pickField(order, 'acceptDeadlineAt', 'accept_deadline_at');
  if (status === 'PENDING_ACCEPT' && acceptDeadline) {
    rows.push(['接单截止时间', formatDateTime(acceptDeadline)]);
  }
  const acceptedAt = pickField(order, 'acceptedAt', 'accepted_at');
  const startedAt = pickField(order, 'startedAt', 'started_at');
  const submittedAt = pickField(order, 'submittedAt', 'submitted_at');
  const buyerConfirmedAt = pickField(order, 'buyerConfirmedAt', 'buyer_confirmed_at');
  const completedAt = pickField(order, 'completedAt', 'completed_at');
  const closedAt = pickField(order, 'closedAt', 'closed_at');
  if (acceptedAt) rows.push(['接单时间', formatDateTime(acceptedAt)]);
  if (startedAt) rows.push(['开始履约时间', formatDateTime(startedAt)]);
  if (submittedAt) rows.push(['提交交割时间', formatDateTime(submittedAt)]);
  if (buyerConfirmedAt) rows.push(['买家确认时间', formatDateTime(buyerConfirmedAt)]);
  if (completedAt) rows.push(['完成时间', formatDateTime(completedAt)]);
  if (closedAt) rows.push(['关闭时间', formatDateTime(closedAt)]);
  if (status === 'COMPLETED') {
    const done = completeMode(order);
    rows.push(['完成方式', done.mode + (done.reason ? '：' + done.reason : '')]);
  }
  if (status === 'CLOSED') {
    const close = closeSummary(order);
    rows.push(['关闭原因', close.label + (close.text ? '：' + close.text : '')]);
  }
  cardNode.body.append(kv(rows));
  return cardNode.node;
}

function progressSteps(order, status) {
  if (status === 'CLOSED') {
    let reached = 0;
    if (pickField(order, 'submittedAt', 'submitted_at')) reached = 3;
    else if (pickField(order, 'startedAt', 'started_at')) reached = 2;
    else if (pickField(order, 'acceptedAt', 'accepted_at')) reached = 1;
    return FLOW.map(([, label], index) => ({
      label,
      state: index < reached ? 'done' : index === reached ? 'closed' : '',
      detail: index === reached ? '已关闭' : '',
    }));
  }
  const index = FLOW.findIndex(([key]) => key === status);
  return FLOW.map(([, label], i) => ({
    label,
    state: index < 0 ? '' : i < index ? 'done' : i === index ? 'current' : '',
    detail: i === index ? (status === 'COMPLETED' ? '已完成' : '当前') : '',
  }));
}

function progressCard(order, status) {
  const cardNode = card({ title: '订单进度', icon: 'route', className: 'buyer-progress' });
  cardNode.body.append(stepper(progressSteps(order, status)));
  const rawTimeline = Array.isArray(order.timeline) ? order.timeline : [];
  if (rawTimeline.length) {
    cardNode.body.append(element('h3', '节点记录', 'trade-subtitle'));
    cardNode.body.append(
      timeline(
        rawTimeline.map((item) => {
          if (typeof item === 'string') return { label: item };
          return {
            label: textOr(
              firstValue(pickField(item, 'label', 'title', 'type', 'name')),
              '订单记录',
            ),
            time: pickField(item, 'time', 'createdAt', 'at', 'created_at'),
            desc: firstValue(pickField(item, 'desc', 'description', 'detail', 'note', 'message')),
            state: pickField(item, 'state') ?? 'done',
          };
        }),
        { emptyText: '暂无节点记录' },
      ),
    );
  }
  return cardNode.node;
}

function nextStepCard(order, status, pickup) {
  const isSelf = pickup === 'SELF_PICKUP';
  let title = '下一步';
  let text = '';
  if (status === 'PENDING_ACCEPT') {
    const deadline = pickField(order, 'acceptDeadlineAt', 'accept_deadline_at');
    text =
      '等待卖家接单。' +
      (deadline
        ? `接单截止时间 ${formatDateTime(deadline)}，超时未接单订单将自动关闭并解冻预计货款。`
        : '超时未接单订单将自动关闭并解冻预计货款。');
  } else if (status === 'ACCEPTED') {
    text = isSelf ? '卖家已接单，等待卖家开始备货。' : '卖家已接单，等待卖家开始配送。';
  } else if (status === 'IN_DELIVERY') {
    text = isSelf
      ? '请核对或报备提货车次并等待卖家核验；卖家核验通过后登记装货与铅封，并提交交割资料。提交后你需核对并确认收货，或退回一次。'
      : '卖家正在履约：登记车次、装货、铅封、在途、验封与卸货后提交交割资料；提交后你需核对并确认收货，或退回一次。';
  } else if (status === 'PENDING_SELLER_CONFIRM') {
    text =
      '你已确认收货，等待卖家最终确认。卖家最终确认后按交割版本结算金额扣款并完成订单，冻结金额与结算金额的差额自动退回可用余额。';
  } else if (status === 'COMPLETED') {
    text = '订单已完成，已按交割版本结算，车次与版本记录只读留存。';
  } else if (status === 'CLOSED') {
    text = '订单已关闭，无需后续操作；预计货款已解冻（如已冻结），报价占用已释放。';
  } else {
    title = '订单状态';
    text = '订单当前状态待核对，请点击右上角「刷新」查看最新进度。';
  }
  const cardNode = card({ title, icon: 'info', className: 'buyer-next-step' });
  cardNode.body.append(notice('info', text));
  return cardNode.node;
}

function summaryCard(order, account, pickup) {
  const isSelf = pickup === 'SELF_PICKUP';
  const cardNode = card({ title: '价格与交易摘要', icon: 'receipt', className: 'buyer-summary' });
  const unitPrice = unitPriceOf(order);
  const exFactory = exFactoryOf(order);
  const freight = freightOf(order);
  const arrival = arrivalOf(order);
  let priceNode;
  if (isSelf) {
    priceNode = priceBreakdown([
      { label: '出厂价（自提免运费）', value: rateText(exFactory), highlight: true },
    ]);
    priceNode.classList.add('single');
  } else {
    priceNode = priceBreakdown([
      { label: '出厂价', value: rateText(exFactory) },
      { label: '每吨运费', value: rateText(freight) },
      { label: '到站价', value: rateText(firstValue(arrival, unitPrice)), highlight: true },
    ]);
  }
  cardNode.body.append(priceNode);

  const rows = [
    ['订单单价', rateText(unitPrice), 'strong'],
    ['采购吨数', tonsUnit(purchaseKgOf(order))],
    ['预计货款', yuanUnit(estimatedFenOf(order)), 'num strong'],
    [isSelf ? '要求提货时间' : '要求到站时间', formatDateTime(requiredTimeOf(order))],
    ['结算方式', basisText(pickField(order, 'settlementBasis', 'settlement_basis'))],
  ];
  const source = sourceSiteOf(order);
  rows.push(['货源地', joinParts(source.name, source.address)]);
  const sellerName = sellerNameOf(order);
  if (sellerName) rows.push(['卖家', sellerName]);
  if (isSelf) {
    rows.push(['提货方式', '自提：到货源地提货，免运费']);
  } else {
    const delivery = deliveryOf(order);
    rows.push(['配送收货地', joinParts(delivery.name, delivery.region, delivery.address)]);
  }
  const version = latestVersionOf(order);
  rows.push(['最新交割版本', version !== null ? 'v' + version : '尚未提交']);
  const confirmed = pickField(order, 'buyerConfirmedVersion', 'buyer_confirmed_version');
  rows.push([
    '买家确认版本',
    confirmed !== undefined && Number(confirmed) > 0 ? 'v' + confirmed : '尚未确认',
  ]);
  if (account) {
    rows.push(['当前可用余额', yuanUnit(account.availableFen), 'strong']);
    rows.push(['冻结金额', yuanUnit(account.reservedFen)]);
    rows.push(['总余额', yuanUnit(account.totalFen)]);
  }
  const returnUsed = Boolean(pickField(order, 'returnUsed', 'return_used'));
  rows.push(['退回机会', returnUsed ? '已使用（每张订单仅可退回一次）' : '未使用']);
  cardNode.body.append(kv(rows));
  return cardNode.node;
}

function orderVersionCard(order, detail) {
  const versionLabel =
    detail.version !== null && detail.version !== undefined ? 'v' + detail.version : '最新版本';
  const isDelivery = orderPickup(order) !== 'SELF_PICKUP';
  const cardNode = card({
    title: '交割版本',
    subtitle: '提交后固化，不可修改',
    icon: 'receipt',
    className: 'buyer-version',
    actions: [badge(versionLabel, 'info')],
  });
  const estimatedFen = estimatedFenOf(order);
  const rows = [['汇总装货量', tonsUnit(detail.loadedTotalKg)]];
  if (isDelivery) rows.push(['汇总卸货量', tonsUnit(detail.unloadedTotalKg)]);
  rows.push(
    ['结算量', tonsUnit(detail.settlementKg), 'num'],
    ['结算金额', yuanUnit(detail.settlementFen), 'num strong'],
  );
  if (isDelivery) {
    rows.push(['整单差异率', formatDiffRate(detail.orderDiffRate)]);
    rows.push([
      '是否超差',
      detail.overTolerance ? badge('超差', 'danger') : badge('未超差', 'success'),
    ]);
    rows.push(['差异说明', detail.diffNote ? detail.diffNote : '无']);
    rows.push([
      '铅封异常',
      detail.hasSealIssue ? badge('存在铅封异常', 'danger') : badge('无铅封异常', 'success'),
    ]);
  }
  rows.push(['提交时间', formatDateTime(detail.submittedAt)]);
  if (Number.isSafeInteger(estimatedFen) && Number.isSafeInteger(detail.settlementFen)) {
    const refund = estimatedFen - detail.settlementFen;
    if (refund >= 0) {
      rows.push(['预计退回差额（预计货款 − 结算金额）', yuanUnit(refund), 'strong']);
    }
  }
  cardNode.body.append(kv(rows));

  const warnings = [];
  if (detail.overTolerance) {
    warnings.push(
      `本版本整单差异率 ${formatDiffRate(detail.orderDiffRate)}，超过 0.5% 容差` +
        (detail.diffNote ? `；卖家差异说明：${detail.diffNote}` : ''),
    );
  }
  if (detail.hasSealIssue) {
    warnings.push('本版本存在铅封异常记录，请对照下方车次的验封结果、异常说明与照片核对');
  }
  if (warnings.length) {
    cardNode.body.append(notice('warn', warnings.join('；') + '。确认收货前需勾选「我已阅知」。'));
  }
  return cardNode.node;
}

function orderReturnCard(record) {
  const cardNode = card({
    title: '退回记录',
    icon: 'receipt',
    className: 'buyer-return-record',
    actions: [badge('退回机会已使用', 'muted', { plain: true })],
  });
  const rows = [
    ['退回原因', textOr(record.reason)],
    ['退回时间', formatDateTime(record.createdAt)],
    ['被退回版本', record.versionNumber !== undefined ? 'v' + record.versionNumber : '—'],
  ];
  const snap = record.snapshot;
  if (snap) {
    rows.push([
      '快照 · 汇总装货量',
      tonsUnit(pickField(snap, 'loadedTotalKg', 'totalLoadedKg', 'loaded_total_kg')),
    ]);
    rows.push([
      '快照 · 汇总卸货量',
      tonsUnit(pickField(snap, 'unloadedTotalKg', 'totalUnloadedKg', 'unloaded_total_kg')),
    ]);
    rows.push(['快照 · 结算量', tonsUnit(pickField(snap, 'settlementKg', 'settlement_kg'))]);
    rows.push([
      '快照 · 结算金额',
      yuanUnit(pickField(snap, 'settlementFen', 'settlementAmountFen', 'settlement_fen')),
    ]);
    rows.push([
      '快照 · 整单差异率',
      formatDiffRate(pickField(snap, 'orderDiffRate', 'diffRate', 'order_diff_rate')),
    ]);
    rows.push([
      '快照 · 是否超差',
      pickField(snap, 'overTolerance', 'over_tolerance') ? '超差' : '未超差',
    ]);
    rows.push(['快照 · 差异说明', textOr(pickField(snap, 'diffNote', 'diff_note'), '无')]);
  }
  cardNode.body.append(kv(rows));
  return cardNode.node;
}

function confirmCard(order, { orderNo, signal, reload }) {
  const version = latestVersionOf(order);
  const detail = versionDetailOf(order);
  const versionValue = detail?.version ?? version;
  const returnUsed = Boolean(pickField(order, 'returnUsed', 'return_used'));
  const overTolerance = Boolean(detail?.overTolerance);
  const sealIssue = Boolean(detail?.hasSealIssue);
  const needAck = overTolerance || sealIssue;

  const cardNode = card({
    title: '确认收货',
    icon: 'check',
    className: 'buyer-confirm-card',
    subtitle:
      versionValue !== null && versionValue !== undefined
        ? `当前交割版本 v${versionValue}，确认收货与退回均按此版本校验`
        : '请核对下方交割版本与车次明细',
  });
  const actionNotice = notice('error', '');
  actionNotice.hidden = true;

  let ackBox = null;
  if (needAck) {
    const ackLabel = element('label', undefined, 'trade-ack');
    ackBox = element('input');
    ackBox.type = 'checkbox';
    ackBox.name = 'acknowledged';
    const parts = [];
    if (overTolerance) {
      parts.push(
        `存在超差（整单差异率 ${formatDiffRate(detail?.orderDiffRate)}${
          detail?.diffNote ? '，差异说明：' + detail.diffNote : ''
        }）`,
      );
    }
    if (sealIssue) parts.push('存在铅封异常记录（请核对验封结果、异常说明与照片）');
    const textWrap = element('span', '我已阅知：' + parts.join('；') + '。');
    ackLabel.append(ackBox, textWrap);
    cardNode.body.append(ackLabel);
  }
  cardNode.body.append(actionNotice);

  const confirmButton = button('确认收货', 'button', 'button primary');
  confirmButton.addEventListener('click', async () => {
    if (signal.aborted) return;
    if (needAck && ackBox && !ackBox.checked) {
      setNotice(
        actionNotice,
        'error',
        '本单存在超差或铅封异常，请先勾选「我已阅知…」后再确认收货。',
      );
      ackBox.focus();
      return;
    }
    if (versionValue === null || versionValue === undefined) {
      setNotice(actionNotice, 'error', '缺少交割版本号，请点击右上角「刷新」重新核对后再操作。');
      return;
    }
    setNotice(actionNotice, 'error', '');
    await withBusy(
      confirmButton,
      async () => {
        try {
          await tradeApi('buyer', `/api/orders/${encodeURIComponent(orderNo)}/buyer-confirm`, {
            method: 'POST',
            body: { version: versionValue, acknowledged: Boolean(needAck && ackBox?.checked) },
            signal,
          });
        } catch (error) {
          if (error?.name === 'AbortError' || signal.aborted) return;
          if (error?.code === 'STALE_VERSION') {
            setFlash(
              'error',
              '订单已更新，请刷新后重新核对。已加载最新交割版本，请重新核对后再确认或退回。',
            );
            await reload();
            return;
          }
          if (error?.code === 'ACK_REQUIRED') {
            setNotice(
              actionNotice,
              'error',
              errorMessage(error) || '请先勾选已阅知差异说明 / 铅封异常记录。',
            );
            return;
          }
          setNotice(actionNotice, 'error', errorMessage(error));
          return;
        }
        if (signal.aborted) return;
        setFlash('success', `已确认收货（版本 v${versionValue}），等待卖家最终确认。`);
        await reload();
      },
      '正在确认…',
    );
  });

  const actions = element('div', undefined, 'trade-actions');
  actions.append(confirmButton);

  if (!returnUsed) {
    const returnButton = button('退回一次', 'button');
    returnButton.addEventListener('click', async () => {
      if (signal.aborted) return;
      if (versionValue === null || versionValue === undefined) {
        setNotice(actionNotice, 'error', '缺少交割版本号，请点击右上角「刷新」重新核对后再操作。');
        return;
      }
      const values = await confirmDialog({
        title: '退回本次交割',
        description: `将退回交割版本 v${versionValue}，订单回到「履约中」，等待卖家核对修改后重新提交。每张订单仅可退回一次。`,
        confirmLabel: '确认退回',
        cancelLabel: '取消',
        danger: true,
        fields: [
          {
            name: 'reason',
            type: 'textarea',
            label: '退回原因（1–300 字）',
            placeholder: '请说明需要卖家核对或更正的内容',
            rows: 3,
            maxlength: 300,
          },
        ],
        validate: (formValues) => {
          const length = String(formValues.reason ?? '').trim().length;
          return length >= 1 && length <= 300 ? null : '请填写 1–300 字的退回原因。';
        },
      });
      if (!values || signal.aborted) return;
      const reason = String(values.reason ?? '').trim();
      setNotice(actionNotice, 'error', '');
      await withBusy(
        returnButton,
        async () => {
          try {
            await tradeApi('buyer', `/api/orders/${encodeURIComponent(orderNo)}/buyer-return`, {
              method: 'POST',
              body: { version: versionValue, reason },
              signal,
            });
          } catch (error) {
            if (error?.name === 'AbortError' || signal.aborted) return;
            if (error?.code === 'STALE_VERSION') {
              setFlash(
                'error',
                '订单已更新，请刷新后重新核对。已加载最新交割版本，请重新核对后再确认或退回。',
              );
              await reload();
              return;
            }
            if (error?.code === 'RETURN_USED') {
              setFlash('warn', errorMessage(error) || '每张订单仅可退回一次，退回机会已使用。');
              await reload();
              return;
            }
            setNotice(actionNotice, 'error', errorMessage(error));
            return;
          }
          if (signal.aborted) return;
          setFlash('success', `已退回交割版本 v${versionValue}，等待卖家核对修改后重新提交。`);
          await reload();
        },
        '正在退回…',
      );
    });
    actions.append(returnButton);
  }
  cardNode.body.append(actions);
  cardNode.body.append(
    element(
      'p',
      returnUsed
        ? '每张订单仅可退回一次，退回机会已使用；如仍有异议请联系运营协调处理。'
        : '尚未使用退回机会：如对重量、差异或铅封有异议，可填写原因退回一次，退回后订单回到「履约中」由卖家重新提交（退回机会不重置）。',
      'trade-small',
    ),
  );
  return cardNode.node;
}

// ---- Order list page ----
function orderCard(order) {
  const orderNo = orderNoOf(order) ?? '';
  const status = orderStatus(order);
  const pickup = orderPickup(order);
  const source = sourceSiteOf(order);
  const delivery = deliveryOf(order);
  const destination =
    pickup === 'SELF_PICKUP' ? '到货源地自提' : textOr(delivery.name, '收货地待核对');
  const node = element('article', undefined, 'trade-row-card buyer-order-card');
  const head = element('div', undefined, 'trade-row-head');
  const titleWrap = element('div', undefined, 'trade-row-title');
  const link = element('a', textOr(orderNo, '订单号待核对'), 'buyer-order-link');
  link.href = detailHref(orderNo);
  titleWrap.append(link);
  const chips = element('div', undefined, 'trade-chip-list');
  chips.append(orderBadge(order), pickupBadge(pickup));
  head.append(titleWrap, chips);
  node.append(head);

  const route = element('p', undefined, 'buyer-order-route');
  route.append(
    element('strong', textOr(source.name, '货源地待核对')),
    element('span', ' → ', 'trade-muted'),
    element('strong', destination),
  );
  if (pickup !== 'SELF_PICKUP' && delivery.region) {
    route.append(element('span', `（${delivery.region}）`, 'trade-muted'));
  }
  node.append(route);

  const grid = element('div', undefined, 'trade-row-grid');
  const item = (label, value) => {
    const wrap = element('div');
    wrap.append(element('span', label), element('b', value));
    return wrap;
  };
  grid.append(
    item('采购吨数', tonsUnit(purchaseKgOf(order))),
    item('预计货款', yuanUnit(estimatedFenOf(order))),
    item(
      pickup === 'SELF_PICKUP' ? '要求提货时间' : '要求到站时间',
      formatDateTime(requiredTimeOf(order)),
    ),
    item('创建时间', formatDateTime(createdAtOf(order))),
  );
  node.append(grid);
  if (status === 'CLOSED') {
    const close = closeSummary(order);
    node.append(
      element(
        'p',
        `关闭原因：${close.label}${close.text ? '（' + close.text + '）' : ''}`,
        'trade-small',
      ),
    );
  }

  const foot = element('div', undefined, 'trade-actions');
  const viewLink = element('a', '查看订单详情', 'button');
  viewLink.href = detailHref(orderNo);
  foot.append(viewLink);
  node.append(foot);
  node.addEventListener('click', (event) => {
    if (event.target.closest('a, button, input, select, textarea')) return;
    location.href = detailHref(orderNo);
  });
  return node;
}

export async function renderOrders({ view, content, signal }) {
  const host = element('div', undefined, 'trade-stack buyer-stack');
  content.replaceChildren(host);
  const rawAccount = normalizeAccount(view.account);
  const strip = element('div', undefined, 'buyer-balance-strip');
  if (rawAccount) {
    for (const [label, fen] of [
      ['可用余额', rawAccount.availableFen],
      ['冻结金额', rawAccount.reservedFen],
      ['总余额', rawAccount.totalFen],
    ]) {
      const item = element('span');
      item.append(label + ' ', element('b', formatYuan(fen) + ' 元'));
      strip.append(item);
    }
  } else {
    strip.append(element('span', '暂无资金账户，请联系运营核对到账登记。'));
  }

  let filter = 'ALL';
  let orders = [];
  let state = 'loading';
  let seq = 0;

  const filterSelect = select({ options: STATUS_FILTERS, value: filter, name: 'status' });
  filterSelect.addEventListener('change', () => {
    filter = filterSelect.value;
    if (state === 'ready') renderList();
  });
  const filterBar = element('div', undefined, 'trade-filters buyer-order-filter');
  filterBar.append(field('按状态筛选', filterSelect));
  const listHost = element('div', undefined, 'trade-list buyer-order-list');
  host.append(strip, filterBar, listHost);

  function renderList() {
    if (!orders.length) {
      const go = element('a', '前往采购报价', 'button primary');
      go.href = '/buyer/?page=quotes';
      listHost.replaceChildren(
        emptyWithActions(
          '还没有订单',
          '先去「采购报价」选择报价并下单，创建成功的订单会显示在这里。',
          [go],
        ),
      );
      return;
    }
    const visible =
      filter === 'ALL' ? orders : orders.filter((order) => orderStatus(order) === filter);
    if (!visible.length) {
      const reset = button('查看全部订单', 'button');
      reset.addEventListener('click', () => {
        filter = 'ALL';
        filterSelect.value = 'ALL';
        renderList();
      });
      listHost.replaceChildren(
        emptyWithActions('当前筛选下暂无订单', '请调整状态筛选查看其他订单。', [reset]),
      );
      return;
    }
    const fragment = document.createDocumentFragment();
    for (const order of visible) fragment.append(orderCard(order));
    listHost.replaceChildren(fragment);
  }

  async function loadOrders() {
    seq += 1;
    const ticket = seq;
    state = 'loading';
    filterSelect.disabled = true;
    listHost.replaceChildren(loadingBlock('正在读取订单…'));
    try {
      const data = await tradeApi('buyer', '/api/orders', { signal });
      if (signal.aborted || ticket !== seq) return;
      orders = Array.isArray(data?.orders) ? data.orders : [];
      state = 'ready';
      filterSelect.disabled = false;
      renderList();
    } catch (error) {
      if (error?.name === 'AbortError' || signal.aborted || ticket !== seq) return;
      orders = [];
      state = 'error';
      filterSelect.disabled = true;
      listHost.replaceChildren(
        errorBlock(error, () => {
          if (!signal.aborted) loadOrders();
        }),
      );
    }
  }

  await loadOrders();
}

// ---- Order detail page ----
export async function renderOrderDetail({ view, content, signal, reload, orderNo }) {
  const host = element('div', undefined, 'trade-stack buyer-stack');
  content.replaceChildren(host);
  const trimmedNo = typeof orderNo === 'string' ? orderNo.trim() : '';
  const backLink = (className) => {
    const link = element('a', '返回我的订单', className);
    link.href = '/buyer/?page=orders';
    return link;
  };
  if (!trimmedNo) {
    host.replaceChildren(
      emptyWithActions('缺少订单号', '无法读取订单详情，请返回订单列表重新选择订单。', [
        backLink('button primary'),
      ]),
    );
    return;
  }

  async function fetchOrder() {
    disposeImages(host);
    host.replaceChildren(loadingBlock('正在读取订单详情…'));
    let payload;
    try {
      payload = await tradeApi('buyer', '/api/orders/' + encodeURIComponent(trimmedNo), { signal });
    } catch (error) {
      if (error?.name === 'AbortError' || signal.aborted) return;
      const wrap = element('div', undefined, 'trade-stack-sm');
      wrap.append(
        errorBlock(error, () => {
          if (!signal.aborted) fetchOrder();
        }),
      );
      const bar = element('div', undefined, 'buyer-empty-actions');
      bar.append(backLink('button'));
      wrap.append(bar);
      host.replaceChildren(wrap);
      return;
    }
    if (signal.aborted) return;
    const order = payload?.order ?? payload;
    if (
      !order ||
      typeof order !== 'object' ||
      Array.isArray(order) ||
      (!orderNoOf(order) && !order.status)
    ) {
      const wrap = element('div', undefined, 'trade-stack-sm');
      wrap.append(
        errorBlock(new Error('课堂服务未返回有效的订单详情，请稍后重试。'), () => {
          if (!signal.aborted) fetchOrder();
        }),
      );
      const bar = element('div', undefined, 'buyer-empty-actions');
      bar.append(backLink('button'));
      wrap.append(bar);
      host.replaceChildren(wrap);
      return;
    }
    const account = normalizeAccount(payload?.account) ?? normalizeAccount(view.account);
    renderDetail(order, account);
  }

  function renderDetail(order, account) {
    const nodes = [];
    if (flash) {
      nodes.push(notice(flash.kind, flash.message));
      flash = null;
    }
    const currentNo = orderNoOf(order) ?? trimmedNo;
    const status = orderStatus(order);
    const pickup = orderPickup(order);
    nodes.push(orderHeadCard(order, currentNo));
    nodes.push(progressCard(order, status));
    if (status === 'PENDING_BUYER_CONFIRM') {
      nodes.push(confirmCard(order, { orderNo: currentNo, signal, reload }));
    } else {
      nodes.push(nextStepCard(order, status, pickup));
    }
    nodes.push(summaryCard(order, account, pickup));
    const detail = versionDetailOf(order);
    if (detail) nodes.push(orderVersionCard(order, detail));
    const record = returnRecordOf(order);
    if (record) nodes.push(orderReturnCard(record));
    const trips = Array.isArray(order.trips) ? order.trips : [];
    const closedWithHistory =
      status === 'CLOSED' && (trips.length > 0 || Boolean(versionDetailOf(order)));
    if (
      trips.length > 0 ||
      closedWithHistory ||
      ['IN_DELIVERY', 'PENDING_BUYER_CONFIRM', 'PENDING_SELLER_CONFIRM', 'COMPLETED'].includes(
        status,
      )
    ) {
      nodes.push(orderTripsCard(order, { orderNo: currentNo, pickup, status, signal, reload }));
    }
    host.replaceChildren(...nodes);
  }

  await fetchOrder();
}
