// 任务 1.3 / 2.1 / 2.2 / 2.3：订单列表与详情。
// 待接单可撤单（接单后入口消失）；时间线 + 自提派车报备 + 配送卸货与验封登记；
// 确认收货页口径对照与预计扣款授权文案、超差二次确认弹窗；一次异议与争议展示；
// 净重、封号比对与四类派生标记全部只读展示服务端结果。
import { element, button, formField } from '../ui.js';
import { infoCard } from '../features/location-display.js';
import { entrance, pulseDot, toast, withLoading } from '../features/living.js';
import { tradingRequest } from './trading-api.js';
import { photoField, photoRefValue } from './uploads.js';

// 磅单/封号文本 + 照片引用（真实上传渲染缩略图，旧引用保持文本）。
function ticketValue(text, ref) {
  if (typeof ref === 'string' && ref.startsWith('/uploads/')) {
    const wrap = element('span', undefined, 'ticket-value');
    wrap.append(document.createTextNode(text), photoRefValue('', ref));
    return wrap;
  }
  return text + ref + '）';
}
import {
  bpLabel,
  confirmDialog,
  dateLabel,
  eventLabels,
  flagBadges,
  instantFeedback,
  kgFromTons,
  moneyFen,
  phoneError,
  plateError,
  noticePanel,
  orderStatusBadge,
  orderStatusLabel,
  pickupLabel,
  settlementBasisLabel,
  tonsLabel,
  unitPriceLabel,
  yuanLabel,
} from './trading-ui.js';

const roleLabels = { buyer: '买家', seller: '卖家', ops: '运营' };
const ledgerLabels = { FREEZE: '下单冻结', RELEASE: '冻结释放', DEDUCT: '结算扣款' };
const categoryLabels = {
  WEIGHT: '重量计量',
  TICKET_AUTHENTICITY: '装货凭证真实性',
  SEAL_ABNORMAL: '铅封异常',
};
const reasonCategoryLabels = {
  TICKET_ERROR: '磅单差错',
  SEAL_ABNORMAL: '封签异常',
  THEFT_EVIDENCE: '偷液证据',
};

function fieldRows(pairs) {
  const list = element('dl', undefined, 'detail-fields');
  for (const [label, value] of pairs) {
    const row = element('div', undefined, 'detail-field');
    const dd = element('dd');
    if (value instanceof Node) dd.append(value);
    else dd.textContent = value ?? '—';
    row.append(element('dt', label), dd);
    list.append(row);
  }
  return list;
}

function formResult() {
  const result = element('p', undefined, 'form-result');
  result.setAttribute('role', 'status');
  return result;
}

function bindSubmit(form, submit, busyLabel, result, action, successMessage) {
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    result.removeAttribute('data-kind');
    result.textContent = '';
    try {
      await withLoading(submit, action, { label: busyLabel, event });
      if (successMessage) toast(successMessage);
    } catch (error) {
      result.dataset.kind = 'error';
      result.textContent = error.message;
      toast(error.message, 'err');
    }
  });
}

async function cancelOrder(order, reload) {
  const ok = await confirmDialog({
    title: '撤单确认',
    lines: [
      '撤回订单 ' + order.orderNo + '？',
      '撤单后本单冻结 ' + yuanLabel(order.frozenFen) + ' 将全额恢复可用，报价可供量同步回补。',
    ],
    confirmLabel: '确认撤单',
    cancelLabel: '再想想',
  });
  if (!ok) return;
  await tradingRequest('/api/orders/' + encodeURIComponent(order.id) + '/cancel', {
    method: 'POST',
  });
  toast('已撤单，冻结金额已全额恢复可用');
  reload();
}

// ---------- 列表 ----------

async function renderList({ content, reload }) {
  const { orders } = await tradingRequest('/api/orders');
  const panel = element('section', undefined, 'panel order-list');
  const heading = element('h2', '我的订单');
  heading.append(element('small', '共 ' + orders.length + ' 单'));
  panel.append(heading);
  if (!orders.length) {
    const empty = element('div', undefined, 'trade-empty empty-mascot');
    const link = element('a', '去报价页选价下单 →', 'button primary');
    link.href = '/buyer/?page=quotes';
    empty.append(
      element('span', '🛢️', 'lv-bob'),
      element('p', '暂无订单。先到报价页选站比价，提交后订单会出现在这里。'),
      link,
    );
    panel.append(empty);
    content.replaceChildren(panel);
    entrance([panel], { delay: 60 });
    return;
  }
  const rows = [];
  for (const order of orders) {
    const row = element('article', undefined, 'order-row');
    const top = element('div', undefined, 'order-row-top');
    top.append(
      element('strong', order.orderNo),
      orderStatusBadge(order.status),
      ...flagBadges(order.flags),
    );
    const meta = element(
      'p',
      order.sourceSiteName +
        ' → ' +
        order.deliveryAddressName +
        ' · ' +
        pickupLabel(order.pickupMode) +
        ' ' +
        tonsLabel(order.quantityKg) +
        ' · 冻结 ' +
        yuanLabel(order.frozenFen),
      'order-row-meta',
    );
    const actions = element('div', undefined, 'order-row-actions');
    const detailLink = element('a', '查看详情', 'button compact');
    detailLink.href = '/buyer/?page=orders&id=' + encodeURIComponent(order.id);
    actions.append(detailLink);
    if (order.status === 'PENDING_ACCEPT') {
      const cancel = button('撤单', 'button', 'button compact');
      cancel.addEventListener('click', async (event) => {
        try {
          await withLoading(cancel, () => cancelOrder(order, reload), {
            label: '撤单中…',
            event,
          });
        } catch (error) {
          row.append(noticePanel(error.message, 'danger'));
          toast(error.message, 'err');
        }
      });
      actions.append(cancel);
    }
    row.append(
      top,
      meta,
      element('p', '下单时间：' + dateLabel(order.createdAt), 'order-row-meta'),
      actions,
    );
    panel.append(row);
    rows.push(row);
  }
  content.replaceChildren(panel);
  entrance(rows, { stagger: 70, delay: 80 });
}

// ---------- 详情：时间线与履约 ----------

function timelinePanel({ order, events, fulfillments }) {
  const fulfillment = fulfillments.at(-1) ?? null;
  const selfPickup = order.pickupMode === 'SELF_PICKUP';
  const submitted = events.some((event) => event.action === 'FULFILLMENT_SUBMIT');
  const eventTime = (action) => events.find((event) => event.action === action)?.createdAt ?? null;
  const steps = [
    {
      label: '接单',
      done: events.some((event) => event.action === 'ACCEPT'),
      at: eventTime('ACCEPT'),
    },
    {
      label: '报备',
      done: fulfillment?.vehiclePlate != null,
      at: eventTime('VEHICLE_CHANGED') ?? eventTime('VEHICLE_REGISTERED'),
    },
    { label: '装货', done: fulfillment?.loadedKg != null, at: eventTime('LOAD') },
    ...(selfPickup
      ? []
      : [{ label: '卸货', done: fulfillment?.unloadedKg != null, at: eventTime('UNLOAD') }]),
    {
      label: '待确认',
      done: submitted,
      at: eventTime('FULFILLMENT_RESUBMIT') ?? eventTime('FULFILLMENT_SUBMIT'),
    },
  ];
  const panel = element('section', undefined, 'panel timeline-panel');
  panel.append(element('h2', '履约进度'));
  const stopped = ['CANCELLED', 'REJECTED'].includes(order.status);
  const list = element('ol', undefined, 'timeline');
  let currentMarked = false;
  for (const step of steps) {
    const item = element('li', undefined, step.done ? 'done' : '');
    if (!step.done && !currentMarked && !stopped) {
      item.classList.add('current');
      currentMarked = true;
    }
    const dot = element('span', undefined, 'timeline-dot');
    if (item.classList.contains('current')) dot.append(pulseDot());
    item.append(dot, element('span', step.label));
    if (step.done && step.at) item.append(element('small', dateLabel(step.at), 'timeline-time'));
    list.append(item);
  }
  panel.append(list);
  if (stopped)
    panel.append(noticePanel('订单' + orderStatusLabel(order.status) + '，流程已终止。'));
  else if (order.status === 'COMPLETED') panel.append(noticePanel('订单已完成结算。'));
  return panel;
}

function sealMatchBadge(value) {
  if (value === true) return element('span', '一致', 'badge positive');
  if (value === false) return element('span', '不一致', 'badge danger');
  return element('span', '待登记', 'badge');
}

function fulfillmentPanel({ fulfillments, order }) {
  const current = fulfillments.at(-1) ?? null;
  const panel = element('section', undefined, 'panel detail-card');
  panel.append(element('h2', '履约记录（服务端只读）'));
  if (!current) {
    panel.append(noticePanel('尚无任何报备或装卸登记。'));
    return panel;
  }
  panel.append(
    element(
      'p',
      '当前版本：v' + current.version + '（共 ' + fulfillments.length + ' 个版本）',
      'quote-seller',
    ),
  );
  const pairs = [
    ['车牌号', current.vehiclePlate ?? '未报备'],
    ['司机', current.driverName ? current.driverName + ' · ' + current.driverPhone : '未报备'],
  ];
  if (current.loadedKg != null) {
    pairs.push(
      ['装前 / 装后车重', tonsLabel(current.loadBeforeKg) + ' / ' + tonsLabel(current.loadAfterKg)],
      ['实装净重', tonsLabel(current.loadedKg)],
      ['装货磅单', ticketValue(current.loadTicketNo + '（照片：', current.loadTicketPhotoRef)],
      ['装货时间', dateLabel(current.loadedAt)],
      ['装货封号', ticketValue(current.sealNo + '（照片：', current.sealPhotoRef)],
    );
  }
  if (order.pickupMode === 'DELIVERY') {
    if (current.unloadedKg != null) {
      pairs.push(
        [
          '卸前 / 卸后车重',
          tonsLabel(current.unloadBeforeKg) + ' / ' + tonsLabel(current.unloadAfterKg),
        ],
        ['实收净重', tonsLabel(current.unloadedKg)],
        [
          '卸货磅单',
          ticketValue(current.unloadTicketNo + '（照片：', current.unloadTicketPhotoRef),
        ],
        ['卸货时间', dateLabel(current.unloadedAt)],
        ['卸货现场封号', current.unloadSealNo],
        // 服务端 sealNoMatch 优先（写接口响应携带）；详情读回时按服务端记录的两个封号
        // 只读呈现比对结果，不做任何业务派生。
        [
          '封号比对（只读）',
          sealMatchBadge(
            current.sealNoMatch ??
              (current.sealNo != null && current.unloadSealNo != null
                ? current.unloadSealNo === current.sealNo
                : null),
          ),
        ],
        [
          '验封结果',
          current.sealCheck === 'OK'
            ? element('span', '完好', 'badge positive')
            : element('span', '异常', 'badge danger'),
        ],
      );
      if (current.sealCheck === 'ABNORMAL') {
        pairs.push(
          ['验封异常照片', photoRefValue('', current.sealCheckPhotoRef)],
          ['验封异常说明', current.sealCheckNote],
        );
      }
    } else {
      pairs.push(['卸货登记', '待买家登记']);
    }
  }
  panel.append(fieldRows(pairs));
  if (current.sealCheck === 'ABNORMAL') {
    panel.append(
      noticePanel('验封异常已留证并同步卖家，流程不阻断；如有异议可在确认阶段发起。', 'danger'),
    );
  }
  return panel;
}

// ---------- 详情：表单 ----------

function vehicleForm(order, fulfillment, reload) {
  const registered = fulfillment?.vehiclePlate != null;
  const form = element('form', undefined, 'panel trade-form');
  form.append(element('h2', registered ? '修改派车报备' : '自提派车报备'));
  const plate = element('input');
  plate.required = true;
  plate.maxLength = 20;
  plate.value = fulfillment?.vehiclePlate ?? '';
  const driver = element('input');
  driver.required = true;
  driver.maxLength = 40;
  driver.value = fulfillment?.driverName ?? '';
  const phone = element('input');
  phone.required = true;
  phone.maxLength = 30;
  phone.value = fulfillment?.driverPhone ?? '';
  phone.inputMode = 'numeric';
  const grid = element('div', undefined, 'form-grid');
  grid.append(
    formField('车牌号', plate),
    formField('司机姓名', driver),
    formField('司机手机号', phone),
  );
  // 即时提示与服务端校验同式；服务端 VALIDATION_FAILED 错误仍原样展示。
  instantFeedback(plate, plateError);
  instantFeedback(phone, phoneError);
  const submit = button(registered ? '保存修改' : '提交报备', 'submit', 'button primary');
  const result = formResult();
  const actions = element('div', undefined, 'form-actions');
  actions.append(submit);
  form.append(grid, actions, result);
  bindSubmit(
    form,
    submit,
    '提交中…',
    result,
    async () => {
      await tradingRequest('/api/orders/' + encodeURIComponent(order.id) + '/vehicle', {
        method: registered ? 'PUT' : 'POST',
        body: {
          vehiclePlate: plate.value.trim(),
          driverName: driver.value.trim(),
          driverPhone: phone.value.trim(),
        },
      });
      reload();
    },
    registered ? '报备已更新' : '派车报备已提交',
  );
  return form;
}

function unloadForm(order, fulfillment, reload) {
  const form = element('form', undefined, 'panel trade-form');
  form.append(element('h2', '卸货与验封登记'));
  form.append(noticePanel('实收净重 = 卸前车重 − 卸后车重，由服务端计算；封号比对结果只读。'));
  const before = element('input');
  before.type = 'number';
  before.step = '0.001';
  before.min = '0';
  before.required = true;
  const after = element('input');
  after.type = 'number';
  after.step = '0.001';
  after.min = '0';
  after.required = true;
  const ticketNo = element('input');
  ticketNo.required = true;
  ticketNo.maxLength = 60;
  const ticketPhoto = photoField('卸货磅单照片', { required: true });
  const unloadedAt = element('input');
  unloadedAt.type = 'datetime-local';
  unloadedAt.required = true;
  const pad = (value) => String(value).padStart(2, '0');
  const now = new Date();
  unloadedAt.value =
    now.getFullYear() +
    '-' +
    pad(now.getMonth() + 1) +
    '-' +
    pad(now.getDate()) +
    'T' +
    pad(now.getHours()) +
    ':' +
    pad(now.getMinutes());
  const sealNo = element('input');
  sealNo.required = true;
  sealNo.maxLength = 60;
  sealNo.placeholder = '现场看到的封号（装货封号：' + (fulfillment?.sealNo ?? '—') + '）';
  const sealCheck = element('select');
  sealCheck.add(new Option('完好（OK）', 'OK'));
  sealCheck.add(new Option('异常（ABNORMAL）', 'ABNORMAL'));
  const sealPhoto = photoField('验封照片', { hint: 'JPG / PNG / WebP ≤5MB；验封异常时必传' });
  const sealNote = element('textarea');
  sealNote.maxLength = 500;
  sealNote.rows = 2;
  sealNote.placeholder = '验封说明（异常时必填）';
  const abnormalNotice = noticePanel(
    '验封异常须上传照片并填写说明；提交后强提示卖家，但不阻断流程。',
    'danger',
  );
  abnormalNotice.hidden = true;
  const syncAbnormal = () => {
    const abnormal = sealCheck.value === 'ABNORMAL';
    abnormalNotice.hidden = !abnormal;
    sealPhoto.field.classList.toggle('required', abnormal);
    sealPhoto.field.querySelector('.field-label').textContent = abnormal
      ? '验封照片（异常必传）'
      : '验封照片（可选）';
    sealNote.required = abnormal;
  };
  sealCheck.addEventListener('change', syncAbnormal);
  syncAbnormal();
  const grid = element('div', undefined, 'form-grid');
  grid.append(
    formField('卸前车重（吨）', before),
    formField('卸后车重（吨）', after),
    formField('卸货磅单号', ticketNo),
    ticketPhoto.field,
    formField('卸货时间', unloadedAt),
    formField('卸货现场封号', sealNo),
    formField('验封结果', sealCheck),
    sealPhoto.field,
  );
  const noteField = formField('验封说明', sealNote);
  noteField.classList.add('full-field');
  grid.append(noteField);
  const submit = button('提交卸货登记', 'submit', 'button primary');
  const result = formResult();
  const actions = element('div', undefined, 'form-actions');
  actions.append(submit);
  form.append(grid, abnormalNotice, actions, result);
  bindSubmit(
    form,
    submit,
    '提交中…',
    result,
    async () => {
      const beforeKg = kgFromTons(before.value);
      const afterKg = kgFromTons(after.value);
      if (beforeKg == null || afterKg == null || beforeKg <= afterKg)
        throw new Error('请填写有效的卸前/卸后车重（吨，最多 3 位小数），卸前车重须大于卸后车重。');
      if (!unloadedAt.value) throw new Error('请填写卸货时间。');
      if (ticketPhoto.isBusy() || sealPhoto.isBusy())
        throw new Error('照片正在上传，请稍候再提交。');
      const ticketRef = ticketPhoto.getRef();
      if (!ticketRef) throw new Error('请先上传卸货磅单照片（点击或拖入图片）。');
      const sealRef = sealPhoto.getRef();
      if (sealCheck.value === 'ABNORMAL' && !sealRef)
        throw new Error('验封异常须上传验封照片留证。');
      if (sealCheck.value === 'ABNORMAL' && !sealNote.value.trim())
        throw new Error('验封异常须填写验封说明。');
      await tradingRequest('/api/orders/' + encodeURIComponent(order.id) + '/unload', {
        method: 'POST',
        body: {
          unloadBeforeKg: beforeKg,
          unloadAfterKg: afterKg,
          unloadTicketNo: ticketNo.value.trim(),
          unloadTicketPhotoRef: ticketRef,
          unloadedAt: new Date(unloadedAt.value).toISOString(),
          unloadSealNo: sealNo.value.trim(),
          sealCheck: sealCheck.value,
          ...(sealRef ? { sealCheckPhotoRef: sealRef } : {}),
          ...(sealNote.value.trim() ? { sealCheckNote: sealNote.value.trim() } : {}),
        },
      });
      reload();
    },
    '卸货与验封登记已提交',
  );
  return form;
}

// ---------- 详情：确认收货与异议 ----------

function confirmSection(data, reload) {
  const { order, settlement, flags, fulfillments } = data;
  const current = fulfillments.at(-1) ?? null;
  const section = element('section', undefined, 'panel trade-form confirm-panel');
  section.append(element('h2', '确认收货'));
  const loadedKg = current?.loadedKg ?? null;
  const unloadedKg = current?.unloadedKg ?? null;
  const price = order.unitPriceFenPerTon;
  const pairs = [
    [
      '结算口径',
      settlementBasisLabel(settlement.settlementBasis) +
        (settlement.settlementSource === 'ADJUDICATED' ? '（按裁决复核量）' : '（合同口径）') +
        ' · 允差 ' +
        bpLabel(settlement.toleranceBp),
    ],
    ['实装净重', tonsLabel(loadedKg)],
  ];
  if (order.pickupMode === 'DELIVERY') pairs.push(['实收净重', tonsLabel(unloadedKg)]);
  if (loadedKg != null && unloadedKg != null) {
    const differenceKg = Math.abs(loadedKg - unloadedKg);
    const basisKg = settlement.settlementBasis === 'LOADED_WEIGHT' ? loadedKg : unloadedKg;
    const basisPoints = Math.round((differenceKg * 10000) / basisKg);
    pairs.push([
      '装卸差异（只读）',
      tonsLabel(differenceKg) +
        ' · ' +
        bpLabel(basisPoints) +
        '（允差 ' +
        bpLabel(settlement.toleranceBp) +
        '）',
    ]);
    pairs.push([
      '超差判定（只读）',
      flags.over_tolerance
        ? element('span', '超差', 'badge danger')
        : element('span', '偏差内', 'badge positive'),
    ]);
    const loadedFen = moneyFen(price, loadedKg);
    const unloadedFen = moneyFen(price, unloadedKg);
    pairs.push(
      ['按装结算金额', yuanLabel(loadedFen)],
      ['按卸结算金额', yuanLabel(unloadedFen)],
      ['两种口径差额', yuanLabel(Math.abs(loadedFen - unloadedFen))],
    );
  }
  pairs.push(
    ['结算量', tonsLabel(settlement.settlementKg)],
    ['到站单价', unitPriceLabel(price)],
    ['本单冻结', yuanLabel(order.frozenFen)],
    ['预计扣款', yuanLabel(flags.settlementAmountFen)],
  );
  if (flags.topUpPendingFen > 0) pairs.push(['含补差', yuanLabel(flags.topUpPendingFen)]);
  section.append(fieldRows(pairs));
  if (flags.topUpPendingFen > 0) {
    section.append(
      noticePanel(
        '预计扣款含补差 ' + yuanLabel(flags.topUpPendingFen) + ' 元，确认即授权从可用余额补扣。',
        'warning',
      ),
    );
  }
  if (settlement.settlementSource === 'ADJUDICATED') {
    section.append(noticePanel('运营已裁决，本页金额按复核结算量重算；确认将重新记录补差授权。'));
  }
  const submit = button('确认收货', 'button', 'button primary');
  const result = formResult();
  const actions = element('div', undefined, 'form-actions');
  actions.append(submit);
  section.append(actions, result);
  submit.addEventListener('click', async () => {
    result.removeAttribute('data-kind');
    result.textContent = '';
    try {
      if (flags.over_tolerance) {
        const ok = await confirmDialog({
          title: '超差二次确认',
          lines: [
            '该订单装卸差异已超过合同允差 ' + bpLabel(settlement.toleranceBp) + '，标记为超差。',
            '预计扣款 ' +
              yuanLabel(flags.settlementAmountFen) +
              (flags.topUpPendingFen > 0
                ? '（含补差 ' + yuanLabel(flags.topUpPendingFen) + '，确认即授权从可用余额补扣）'
                : '') +
              '。',
            '确认后进入待卖家确认；如不认可计量，可改为发起一次异议。',
          ],
          confirmLabel: '仍要确认收货',
          cancelLabel: '返回核对',
        });
        if (!ok) return;
      }
      await withLoading(
        submit,
        async () => {
          await tradingRequest('/api/orders/' + encodeURIComponent(order.id) + '/confirm-receipt', {
            method: 'POST',
            body: {},
          });
          toast('已确认收货，等待卖家确认结算');
          reload();
        },
        { label: '提交中…' },
      );
    } catch (error) {
      result.dataset.kind = 'error';
      result.textContent = error.message;
    }
  });
  return section;
}

function disputeForm(order, reload) {
  const form = element('form', undefined, 'panel trade-form');
  form.append(element('h2', '发起异议（仅一次）'));
  form.append(
    noticePanel('异议提交后货款继续冻结，进入争议流程，由运营终局裁决；请附理由与证据。'),
  );
  const category = element('select');
  if (order.pickupMode !== 'SELF_PICKUP') category.add(new Option(categoryLabels.WEIGHT, 'WEIGHT'));
  category.add(new Option(categoryLabels.TICKET_AUTHENTICITY, 'TICKET_AUTHENTICITY'));
  category.add(new Option(categoryLabels.SEAL_ABNORMAL, 'SEAL_ABNORMAL'));
  const reason = element('textarea');
  reason.required = true;
  reason.rows = 2;
  reason.maxLength = 200;
  const kind = element('select');
  kind.add(new Option('照片', 'PHOTO'));
  kind.add(new Option('磅单', 'TICKET'));
  kind.add(new Option('其他', 'OTHER'));
  const ref = element('input');
  ref.required = true;
  ref.maxLength = 120;
  ref.placeholder = '证据引用，如 PHOTO-DISPUTE-001';
  const note = element('input');
  note.maxLength = 200;
  const grid = element('div', undefined, 'form-grid');
  grid.append(
    formField('异议类别', category),
    formField('证据类型', kind),
    formField('证据引用（必填）', ref),
    formField('证据说明（可选）', note),
  );
  const reasonField = formField('异议理由（必填）', reason);
  reasonField.classList.add('full-field');
  grid.append(reasonField);
  const submit = button('提交异议', 'submit', 'button primary');
  const result = formResult();
  const actions = element('div', undefined, 'form-actions');
  actions.append(submit);
  form.append(grid, actions, result);
  bindSubmit(
    form,
    submit,
    '提交中…',
    result,
    async () => {
      await tradingRequest('/api/orders/' + encodeURIComponent(order.id) + '/dispute', {
        method: 'POST',
        body: {
          category: category.value,
          reason: reason.value.trim(),
          evidenceKind: kind.value,
          evidenceRef: ref.value.trim(),
          ...(note.value.trim() ? { evidenceNote: note.value.trim() } : {}),
        },
      });
      reload();
    },
    '异议已提交，货款继续冻结，等待运营裁决',
  );
  return form;
}

function evidenceForm(order, reload, { opinion = false } = {}) {
  const form = element('form', undefined, 'trade-form inline-form');
  form.append(element('h3', opinion ? '记录二次不服意见（不阻断流程）' : '补充证据'));
  const kind = element('select');
  kind.add(new Option('照片', 'PHOTO'));
  kind.add(new Option('磅单', 'TICKET'));
  kind.add(new Option('其他', 'OTHER'));
  const ref = element('input');
  ref.maxLength = 120;
  ref.placeholder = '凭证引用';
  const note = element('input');
  note.maxLength = 200;
  note.placeholder = opinion ? '意见说明（必填）' : '证据说明';
  if (opinion) note.required = true;
  const grid = element('div', undefined, 'form-grid');
  if (!opinion) grid.append(formField('证据类型', kind));
  grid.append(formField('凭证引用', ref), formField('说明', note));
  const submit = button(opinion ? '记录意见' : '追加证据', 'submit', 'button compact');
  const result = formResult();
  const actions = element('div', undefined, 'form-actions');
  actions.append(submit);
  form.append(grid, actions, result);
  bindSubmit(form, submit, '提交中…', result, async () => {
    await tradingRequest('/api/orders/' + encodeURIComponent(order.id) + '/dispute-evidence', {
      method: 'POST',
      body: {
        ...(opinion ? {} : { kind: kind.value }),
        ...(ref.value.trim() ? { ref: ref.value.trim() } : {}),
        ...(note.value.trim() ? { note: note.value.trim() } : {}),
      },
    });
    reload();
  });
  return form;
}

function disputePanel(detail, reload) {
  const { order, dispute, evidence } = detail;
  const panel = element('section', undefined, 'panel trade-form');
  const heading = element('div', undefined, 'quote-card-heading');
  heading.append(
    element('h2', '争议详情'),
    dispute.status === 'OPEN'
      ? element('span', '待运营裁决', 'badge warning')
      : element('span', '已终局裁决', 'badge positive'),
  );
  panel.append(heading);
  const pairs = [
    ['异议类别', categoryLabels[dispute.category] ?? '待核对'],
    ['异议理由', dispute.reason],
    ['发起时间', dateLabel(dispute.createdAt)],
  ];
  if (dispute.status === 'RESOLVED') {
    pairs.push(
      ['裁决结果', dispute.resolution === 'ADJUST' ? '调整结算量' : '维持合同口径量'],
      ['复核结算量', tonsLabel(dispute.resolvedSettlementKg)],
      ['裁决理由类别', reasonCategoryLabels[dispute.reasonCategory] ?? '默认口径（无需类别）'],
      ['裁决说明', dispute.resolutionNote ?? '—'],
      ['引用履约版本', 'v' + dispute.fulfillmentVersion],
      ['裁决时间', dateLabel(dispute.resolvedAt)],
    );
  }
  panel.append(fieldRows(pairs));
  panel.append(element('h3', '双方证据（互见）'));
  if (!evidence.length) panel.append(noticePanel('暂无证据记录。'));
  const list = element('ul', undefined, 'evidence-list');
  for (const item of evidence) {
    const row = element('li');
    row.append(
      element('strong', (roleLabels[item.partyRole] ?? item.partyRole) + ' · ' + item.kind),
      element('p', [item.ref, item.note].filter(Boolean).join(' · ') || '—'),
      element('small', dateLabel(item.createdAt)),
    );
    list.append(row);
  }
  panel.append(list);
  if (order.status === 'DISPUTED') panel.append(evidenceForm(order, reload));
  else if (dispute.status === 'RESOLVED')
    panel.append(evidenceForm(order, reload, { opinion: true }));
  return panel;
}

// ---------- 详情组装 ----------

async function renderDetail({ content, signal, reload }, orderId) {
  const data = await tradingRequest('/api/orders/' + encodeURIComponent(orderId), { signal });
  const { order, quote, flags, events, ledger } = data;
  let disputeDetail = null;
  if (order.disputeId) {
    disputeDetail = await tradingRequest(
      '/api/orders/' + encodeURIComponent(orderId) + '/dispute',
      { signal },
    );
  }
  const sections = [];

  const header = element('section', undefined, 'panel order-detail-heading');
  const top = element('div', undefined, 'order-row-top');
  top.append(element('h2', order.orderNo), orderStatusBadge(order.status), ...flagBadges(flags));
  header.append(
    top,
    element(
      'p',
      '下单 ' + dateLabel(order.createdAt) + ' · 最近更新 ' + dateLabel(order.updatedAt),
      'order-row-meta',
    ),
  );
  if (order.status === 'CANCELLED')
    header.append(noticePanel('已撤单，本单冻结金额已全额恢复可用。'));
  if (order.status === 'REJECTED')
    header.append(noticePanel('卖家已拒单，冻结金额已全额释放，可供量已回补。'));
  if (order.status === 'PENDING_ACCEPT') {
    const cancel = button('撤单（释放冻结）', 'button', 'button');
    const result = formResult();
    cancel.addEventListener('click', async (event) => {
      result.removeAttribute('data-kind');
      try {
        await withLoading(cancel, () => cancelOrder(order, reload), { label: '撤单中…', event });
      } catch (error) {
        result.dataset.kind = 'error';
        result.textContent = error.message;
        toast(error.message, 'err');
      }
    });
    header.append(noticePanel('卖家尚未接单，可撤单；接单后撤单入口关闭。'), cancel, result);
  }
  sections.push(header);

  sections.push(
    infoCard(
      '订单信息',
      [
        ['货源地', order.sourceSiteName],
        ['收货站', order.deliveryAddressName],
        ['提货方式', pickupLabel(order.pickupMode)],
        ['采购量', tonsLabel(order.quantityKg)],
        ['出厂价', unitPriceLabel(order.exWorksFenPerTon)],
        ['运费', unitPriceLabel(order.freightFenPerTon)],
        ['到站单价', unitPriceLabel(order.unitPriceFenPerTon)],
        ['预计货款', yuanLabel(order.estimatedFen)],
        ['冻结金额', yuanLabel(order.frozenFen)],
        [
          '结算口径',
          settlementBasisLabel(order.settlementBasis) +
            ' · 允差 ' +
            bpLabel(order.toleranceBp) +
            (order.pickupMode === 'SELF_PICKUP' ? '（自提强制按装）' : ''),
        ],
        ['要求到站时间', dateLabel(order.requiredArrivalAt)],
        ['报价最晚送达', quote.deliverBy ? dateLabel(quote.deliverBy) : '未约定'],
      ],
      'order',
    ),
  );

  sections.push(timelinePanel(data));
  sections.push(fulfillmentPanel(data));

  const fulfillment = data.fulfillments.at(-1) ?? null;
  if (order.status === 'ACCEPTED' && order.pickupMode === 'SELF_PICKUP') {
    sections.push(vehicleForm(order, fulfillment, reload));
  }
  if (
    order.status === 'FULFILLING' &&
    order.pickupMode === 'DELIVERY' &&
    fulfillment?.loadedKg != null &&
    fulfillment.unloadedKg == null
  ) {
    sections.push(unloadForm(order, fulfillment, reload));
  }
  if (
    order.status === 'FULFILLING' &&
    order.pickupMode === 'DELIVERY' &&
    fulfillment?.loadedKg == null
  ) {
    sections.push(noticePanel('卖家尚未登记装货，装货后即可在此登记卸货与验封。'));
  }
  if (order.status === 'PENDING_BUYER_CONFIRM') {
    sections.push(confirmSection(data, reload));
    if (!order.disputeId) sections.push(disputeForm(order, reload));
  }
  if (disputeDetail) sections.push(disputePanel(disputeDetail, reload));
  if (flags.top_up_pending) {
    sections.push(
      noticePanel(
        '待补款 ' +
          yuanLabel(flags.topUpPendingFen) +
          '：预计扣款超出本单冻结。请联系运营登记补款，补足可用余额后由卖家完成结算；也可由卖家选择封顶结算。',
        'warning',
      ),
    );
  }
  if (order.status === 'PENDING_SELLER_CONFIRM') {
    sections.push(
      noticePanel(
        '已确认收货，等待卖家确认结算。' +
          (order.topUpAuthorizedFen != null
            ? '本单补差授权额：' + yuanLabel(order.topUpAuthorizedFen) + '。'
            : ''),
      ),
    );
  }
  if (order.status === 'COMPLETED') {
    sections.push(
      infoCard(
        '结算结果',
        [
          ['结算量', tonsLabel(order.settlementKg)],
          ['实际扣款', yuanLabel(order.settledFen)],
          ['封顶放弃金额', yuanLabel(order.waivedFen)],
          ['冻结释放', yuanLabel(order.frozenFen)],
        ],
        'receipt',
      ),
    );
    if (flags.arrival_overdue) {
      sections.push(
        noticePanel(
          '到站超时：实际到站时间晚于要求到站时间，仅作复盘标记，不产生违约处理。',
          'warning',
        ),
      );
    }
  }

  if (ledger.length) {
    const panel = element('section', undefined, 'panel detail-card');
    panel.append(element('h2', '订单资金流水'));
    const list = element('ul', undefined, 'ledger-list');
    for (const entry of ledger) {
      list.append(
        element(
          'li',
          (ledgerLabels[entry.type] ?? entry.type) +
            ' ' +
            yuanLabel(entry.amountFen) +
            ' · ' +
            dateLabel(entry.createdAt),
        ),
      );
    }
    panel.append(list);
    sections.push(panel);
  }

  const eventsPanel = element('section', undefined, 'panel detail-card');
  eventsPanel.append(element('h2', '操作留痕'));
  const eventList = element('ul', undefined, 'event-list');
  for (const event of events) {
    eventList.append(
      element(
        'li',
        dateLabel(event.createdAt) +
          ' · ' +
          (roleLabels[event.actorRole] ?? event.actorRole) +
          ' · ' +
          (eventLabels[event.action] ?? event.action),
      ),
    );
  }
  eventsPanel.append(eventList);
  sections.push(eventsPanel);

  content.replaceChildren(...sections);
  entrance(sections, { stagger: 70, delay: 60 });
}

export async function renderOrders(context) {
  const orderId = context.params.get('id');
  if (orderId) await renderDetail(context, orderId);
  else await renderList(context);
}
