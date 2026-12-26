// 任务 03–05 卖家订单履约（add-seller-console-trading 2.1–3.3）：
// UX 重做对齐获批预览：待办聚焦横幅 + 顶部摘要带 + 左信息右吸顶操作的双列平衡布局；
// 接单简化为「✓ 接单并承诺时效」一键（withLoading 防重复）；装货磅单/封签照片真实上传；
// 车牌/手机号即时格式提示 + 服务端 422 文案展示；实装量/建议结算量/超差一律服务端派生只读。
// 金额元展示/分传输、重量吨展示/kg 传输；重要信息稳定不滚走，数字滚动后停住。
import { button, dataTable, element, formField, settlementBasisLabel } from '../ui.js';
import { dateLabel } from './location-display.js';
import {
  ambient,
  countUp,
  entrance,
  livingStyles,
  pulseDot,
  toast,
  withLoading,
} from './living.js';
import {
  bindAction,
  bpLabel,
  chipsRow,
  confirmAction,
  disputeCategoryLabels,
  fieldPairs,
  flagBadges,
  flagsCell,
  formResult,
  formatHint,
  inputFromIso,
  isoFromInput,
  kgFromTons,
  kvGroups,
  ledgerTypeLabels,
  notice,
  orderBadge,
  orderStatusLabels,
  photoRefNode,
  photoUploadField,
  pickupLabel,
  readonlyField,
  reasonCategoryLabels,
  requestJson,
  roleLabels,
  sectionCard,
  sellerForm,
  sellerStyles,
  showFormError,
  stallLabel,
  summaryStrip,
  timelineList,
  tonsLabel,
  yuanLabel,
} from './seller-shared.js';

function textField(name, label, value, placeholder, options = {}) {
  const control = element('input');
  return formField(label, control, {
    name,
    required: true,
    value: value ?? '',
    placeholder,
    maxLength: 60,
    ...options,
  });
}

// ---------- 详情：顶部摘要带 + 左列分组订单信息 ----------

// 摘要带：状态/采购量/到站价/冻结/要求到站/停留，数字滚动后停住（countUp）。
function summaryBand(order) {
  const quantity = element('span', '0');
  const price = element('span', '0');
  const frozen = element('span', '0');
  const stall = stallLabel(order);
  const strip = summaryStrip([
    { label: '状态', value: orderBadge(order.status, { live: true }) },
    { label: '采购量（吨）', value: quantity },
    { label: '到站价（元/吨）', value: price },
    { label: '冻结金额（元）', value: frozen },
    { label: '要求到站', value: dateLabel(order.requiredArrivalAt), small: true },
    { label: '停留', value: stall ? stall.replace('已停留 ', '') : '—', small: true },
  ]);
  countUp(quantity, order.quantityKg, { duration: 900, format: (n) => tonsLabel(n) });
  countUp(price, order.unitPriceFenPerTon, { duration: 900, format: (n) => yuanLabel(n) });
  countUp(frozen, order.frozenFen, { duration: 900, format: (n) => yuanLabel(n) });
  return strip;
}

function orderInfoCard(order, quote) {
  const card = sectionCard('订单信息', 'order');
  card.classList.add('lv-lift');
  card.append(
    kvGroups([
      {
        label: '基本',
        pairs: [
          ['订单号', order.orderNo],
          ['买家企业', order.buyerName],
          ['收货站', order.deliveryAddressName],
          ['货源地', order.sourceSiteName],
          ['收货地址', order.deliveryAddressText, true],
          ['提货方式', pickupLabel(order.pickupMode)],
          ['要求到站时间', dateLabel(order.requiredArrivalAt)],
          ['创建时间', dateLabel(order.createdAt)],
        ],
      },
      {
        label: '价格与口径',
        pairs: [
          ['出厂价（元/吨）', yuanLabel(order.exWorksFenPerTon)],
          ['运费（元/吨）', yuanLabel(order.freightFenPerTon)],
          ['到站单价（元/吨）', yuanLabel(order.unitPriceFenPerTon)],
          ['冻结金额（元）', yuanLabel(order.frozenFen)],
          ['结算口径', settlementBasisLabel(order.settlementBasis)],
          ['允许偏差', bpLabel(order.toleranceBp)],
          ['结算量来源', order.settlementSource === 'ADJUDICATED' ? '争议复核量' : '合同口径'],
          ['报价有效期', dateLabel(quote.expiresAt)],
          ['报价最晚送达 deliverBy', quote.deliverBy ? dateLabel(quote.deliverBy) : '未约定', true],
        ],
      },
    ]),
  );
  return card;
}

function vehicleFields(current) {
  return [
    ['车牌号', current.vehiclePlate],
    ['司机姓名', current.driverName],
    ['司机手机号', current.driverPhone],
    ['报备时间', dateLabel(current.registeredAt)],
  ];
}

function vehicleSummaryCard(detail) {
  const card = sectionCard('车辆报备（只读）', 'truck');
  const current = detail.fulfillments.at(-1);
  card.append(
    notice(
      detail.order.pickupMode === 'SELF_PICKUP'
        ? '自提单由买家报备车辆，卖家只读核对。'
        : '已开始履约，报备以最新记录为准。',
      'info',
    ),
    fieldPairs(vehicleFields(current)),
  );
  return card;
}

// ---------- 2.1 待接单：chips 核对 + 「✓ 接单并承诺时效」一键 ----------

function acceptCard(ctx, detail) {
  const { order, quote } = detail;
  const card = sectionCard('接单确认', 'check');
  card.append(
    notice(
      '接单即承诺在要求到站时间（' +
        dateLabel(order.requiredArrivalAt) +
        '）前送达。核对关键信息后一键接单。',
      'info',
    ),
    chipsRow([
      ['收货站', order.deliveryAddressName],
      ['采购量', tonsLabel(order.quantityKg) + ' 吨'],
      ['提货', pickupLabel(order.pickupMode)],
      ['报价时效', quote.deliverBy ? dateLabel(quote.deliverBy) : dateLabel(quote.expiresAt)],
    ]),
  );
  const error = formResult();
  const actions = element('div', undefined, 'seller-actions');
  const accept = button('✓ 接单并承诺时效', 'button', 'button primary block lg');
  accept.addEventListener('click', (event) =>
    withLoading(
      accept,
      async () => {
        try {
          await requestJson('/api/orders/' + order.id + '/accept', ctx.options, { method: 'POST' });
          await ctx.refresh('已接单，双方状态更新为「已接单」。');
        } catch (problem) {
          showFormError(error, problem);
        }
      },
      { label: '接单中…', event },
    ),
  );
  const reject = button('拒单', 'button', 'button danger block');
  reject.addEventListener('click', () =>
    confirmAction({
      title: '拒单确认',
      message:
        '拒单后本单冻结 ' +
        yuanLabel(order.frozenFen) +
        ' 元将释放回买家可用余额，报价可供量回补。确认拒单？',
      confirmLabel: '确认拒单',
      busyLabel: '拒单中…',
      danger: true,
      action: async () => {
        await requestJson('/api/orders/' + order.id + '/reject', ctx.options, { method: 'POST' });
        await ctx.refresh(
          '已拒单：冻结 ' + yuanLabel(order.frozenFen) + ' 元已释放，买家端余额可核对。',
        );
      },
    }),
  );
  actions.append(accept, reject);
  card.append(actions, error);
  return card;
}

// ---------- 2.2 报备（可改，车牌/手机号即时提示）与开始配送 ----------

function vehicleCard(ctx, detail) {
  const { order } = detail;
  const current = detail.fulfillments.at(-1) ?? null;
  const registered = current?.vehiclePlate != null;
  const selfPickup = order.pickupMode === 'SELF_PICKUP';
  const card = sectionCard(selfPickup ? '车辆报备（买家自提）' : '派车报备', 'truck');
  const error = formResult();
  if (selfPickup) {
    card.append(notice('自提单由买家报备车辆，卖家只读核对；未报备不能开始提货。', 'info'));
    card.append(
      registered ? fieldPairs(vehicleFields(current)) : notice('买家尚未报备车辆。', 'warning'),
    );
  } else {
    const { form, grid } = sellerForm({
      submitLabel: registered ? '修改报备' : '报备车辆',
      busyLabel: '保存中…',
      onSubmit: async (values) => {
        await requestJson('/api/orders/' + order.id + '/vehicle', ctx.options, {
          method: registered ? 'PUT' : 'POST',
          body: {
            vehiclePlate: values.vehiclePlate,
            driverName: values.driverName,
            driverPhone: values.driverPhone,
          },
        });
        await ctx.refresh(registered ? '报备已修改，变更已留痕。' : '派车报备成功，可开始配送。');
      },
    });
    const plateField = textField('vehiclePlate', '车牌号', current?.vehiclePlate, '如 苏E12345');
    formatHint(plateField.querySelector('input'), {
      kind: 'plate',
      hint: '格式：省份简称 + 字母 + 5~6 位，如 苏E12345',
    });
    const phoneField = textField(
      'driverPhone',
      '司机手机号',
      current?.driverPhone,
      '如 13800000000',
      {
        inputMode: 'tel',
        maxLength: 30,
      },
    );
    formatHint(phoneField.querySelector('input'), {
      kind: 'phone',
      hint: '11 位手机号，如 13812345678',
    });
    grid.append(
      plateField,
      textField('driverName', '司机姓名', current?.driverName, '如 张师傅'),
      phoneField,
    );
    card.append(notice('开始配送前可修改报备；变更写入事件留痕，以最新报备为准。', 'info'), form);
  }
  const dispatch = button(selfPickup ? '开始提货' : '开始配送', 'button', 'button primary block');
  dispatch.disabled = !registered;
  if (!registered) dispatch.title = '须先完成车辆报备（未报备不能开始履约）';
  bindAction(
    dispatch,
    '提交中…',
    async () => {
      await requestJson('/api/orders/' + order.id + '/dispatch', ctx.options, { method: 'POST' });
      await ctx.refresh(
        selfPickup ? '已开始提货，订单进入履约中。' : '已开始配送，订单进入履约中。',
      );
    },
    error,
  );
  card.append(dispatch, error);
  return card;
}

// ---------- 2.2 装货登记：磅单/封签照片真实上传；实装量服务端算差只读 ----------

function loadCard(ctx, detail) {
  const { order } = detail;
  const current = detail.fulfillments.at(-1) ?? null;
  const card = sectionCard('装货登记', 'edit');
  if (current?.loadedKg != null) {
    card.append(
      fieldPairs([
        ['装前车重（吨）', tonsLabel(current.loadBeforeKg)],
        ['装后车重（吨）', tonsLabel(current.loadAfterKg)],
        ['实装量（吨，服务端算差）', tonsLabel(current.loadedKg)],
        ['装货磅单号', current.loadTicketNo],
        ['磅单照片', photoRefNode(current.loadTicketPhotoRef)],
        ['装货时间', dateLabel(current.loadedAt)],
        ['铅封号', current.sealNo],
        ['封签照片', photoRefNode(current.sealPhotoRef)],
      ]),
    );
    return card;
  }
  const { form, grid } = sellerForm({
    submitLabel: '提交装货登记',
    busyLabel: '提交中…',
    onSubmit: async (values) => {
      const body = {
        loadBeforeKg: kgFromTons(values.loadBeforeTons, 'loadBeforeTons', '装前车重', {
          allowZero: true,
        }),
        loadAfterKg: kgFromTons(values.loadAfterTons, 'loadAfterTons', '装后车重', {
          allowZero: true,
        }),
        loadTicketNo: values.loadTicketNo,
        loadTicketPhotoRef: values.loadTicketPhotoRef,
        loadedAt: isoFromInput(values.loadedAt, 'loadedAt', '装货时间'),
        sealNo: values.sealNo,
        sealPhotoRef: values.sealPhotoRef,
      };
      const result = await requestJson('/api/orders/' + order.id + '/load', ctx.options, {
        method: 'POST',
        body,
      });
      await ctx.refresh(
        '装货登记成功：实装量 ' +
          tonsLabel(result.fulfillment.loadedKg) +
          ' 吨（服务端算差，只读）。',
      );
    },
  });
  const loadedAt = element('input');
  formField('装货时间', loadedAt, {
    name: 'loadedAt',
    type: 'datetime-local',
    required: true,
    value: inputFromIso(new Date().toISOString()),
  });
  const ticketPhoto = photoUploadField({
    name: 'loadTicketPhotoRef',
    label: '磅单照片',
    options: ctx.options,
  });
  const sealPhoto = photoUploadField({
    name: 'sealPhotoRef',
    label: '封签照片',
    options: ctx.options,
  });
  ticketPhoto.classList.add('full-field');
  sealPhoto.classList.add('full-field');
  grid.append(
    textField('loadBeforeTons', '装前车重（吨）', '', '如 15.5', { inputMode: 'decimal' }),
    textField('loadAfterTons', '装后车重（吨）', '', '如 35.5', { inputMode: 'decimal' }),
    textField('loadTicketNo', '装货磅单号', '', '如 BD-20261226-01'),
    loadedAt.closest('.form-field'),
    textField('sealNo', '铅封号', '', '如 QF-0001'),
    ticketPhoto,
    sealPhoto,
  );
  card.append(
    notice(
      '实装量由服务端按装后−装前车重算差，页面只读。装货上限 = 采购量 × (1 + 允差 ' +
        bpLabel(order.toleranceBp) +
        ')，超出将被拒绝（422）。',
      'info',
    ),
    form,
  );
  return card;
}

// ---------- 2.3 卸货登记与验封结果只读展示 ----------

function unloadCard(detail) {
  const { order } = detail;
  const current = detail.fulfillments.at(-1) ?? null;
  const card = sectionCard('卸货登记与验封（只读）', 'receipt');
  if (order.pickupMode === 'SELF_PICKUP') {
    card.append(notice('自提单装货即完成交货，仅装货磅单与铅封凭证，无卸货登记。', 'info'));
    return card;
  }
  if (current?.unloadedKg == null) {
    card.append(
      notice('等待买家在收货站登记卸货与验封；配送模式须有卸货登记才能提交结算量。', 'warning'),
    );
    return card;
  }
  card.append(
    fieldPairs([
      ['卸前车重（吨）', tonsLabel(current.unloadBeforeKg)],
      ['卸后车重（吨）', tonsLabel(current.unloadAfterKg)],
      ['实收量（吨，服务端算差）', tonsLabel(current.unloadedKg)],
      ['卸货磅单号', current.unloadTicketNo],
      ['磅单照片', photoRefNode(current.unloadTicketPhotoRef)],
      ['卸货时间', dateLabel(current.unloadedAt)],
      ['卸货现场封号', current.unloadSealNo],
      ['封号比对（服务端）', sealMatchLabel(current)],
      [
        '验封结果',
        current.sealCheck === 'OK' ? '完好' : current.sealCheck === 'ABNORMAL' ? '异常' : '—',
      ],
      ['验封照片', photoRefNode(current.sealCheckPhotoRef)],
      ['异常说明', current.sealCheckNote ?? '—'],
    ]),
  );
  return card;
}

// 封号比对展示：优先用服务端派生 sealNoMatch（履约动作响应携带）；
// 订单详情的历史版本仅含两个落库封号，按记录原文比对展示，不改任何数据。
function sealMatchLabel(version) {
  if (version.sealNoMatch != null) return version.sealNoMatch ? '一致' : '不一致';
  if (version.sealNo == null || version.unloadSealNo == null) return '—';
  return version.unloadSealNo === version.sealNo ? '一致' : '不一致';
}

function expectedSettlementKg(detail) {
  const { order } = detail;
  const current = detail.fulfillments.at(-1) ?? null;
  if (order.settlementSource === 'ADJUDICATED') return order.settlementKg;
  return order.settlementBasis === 'LOADED_WEIGHT' ? current?.loadedKg : current?.unloadedKg;
}

// ---------- 2.3 提交结算量（建议值只读；配送缺卸货被拒提示） ----------

function settlementSubmitCard(ctx, detail) {
  const { order } = detail;
  const expected = expectedSettlementKg(detail);
  const card = sectionCard('提交结算量', 'check');
  const error = formResult();
  card.append(
    readonlyField(
      '建议结算量（吨，只读）',
      expected != null ? tonsLabel(expected) : '待装卸登记',
      '按' +
        settlementBasisLabel(order.settlementBasis) +
        (order.settlementSource === 'ADJUDICATED' ? '（争议复核量）' : '磅单净重') +
        '由服务端派生，不可修改。',
    ),
    notice(
      order.pickupMode === 'DELIVERY'
        ? '配送模式必须已有买家卸货登记，否则提交将被拒绝（422/409 提示）。'
        : '自提单仅凭装货凭证提交结算量。',
      'info',
    ),
  );
  const submit = button('提交结算量', 'button', 'button primary block');
  submit.disabled = expected == null;
  if (expected == null) submit.title = '须先完成装货（配送还需买家卸货）登记';
  bindAction(
    submit,
    '提交中…',
    async () => {
      await requestJson('/api/orders/' + order.id + '/fulfillment', ctx.options, {
        method: 'POST',
        body: { settlementKg: expected },
      });
      await ctx.refresh('结算量已提交，订单进入待买家确认。');
    },
    error,
  );
  card.append(submit, error);
  return card;
}

// ---------- 2.3 撤回重提（仅一次，使用后入口消失） ----------

function pendingBuyerCard(ctx, detail) {
  const { order, events } = detail;
  const card = sectionCard('结算量已提交', 'clock');
  card.append(
    fieldPairs([
      ['结算量（吨）', tonsLabel(order.settlementKg)],
      ['结算口径', settlementBasisLabel(order.settlementBasis)],
      ['结算量来源', order.settlementSource === 'ADJUDICATED' ? '争议复核量' : '合同口径'],
    ]),
    notice('等待买家确认收货或发起异议；确认前可撤回重提一次。', 'info'),
  );
  const error = formResult();
  const used = events.some((event) => event.action === 'FULFILLMENT_RESUBMIT');
  if (used) {
    card.append(notice('撤回重提已使用一次，入口已关闭；如需再调整请走异议流程。', 'info'));
  } else {
    const resubmit = button('撤回重提（仅一次）', 'button', 'button block');
    resubmit.addEventListener('click', () =>
      confirmAction({
        title: '撤回重提确认',
        message:
          '撤回重提将生成新履约版本，旧版本留痕可回查；仅可操作一次，使用后入口关闭。确认撤回重提？',
        confirmLabel: '确认撤回重提',
        busyLabel: '提交中…',
        action: async () => {
          await requestJson('/api/orders/' + order.id + '/fulfillment?resubmit=1', ctx.options, {
            method: 'POST',
            body: { settlementKg: expectedSettlementKg(detail) },
          });
          await ctx.refresh('已撤回重提：新版本生效，旧版本可回查；重提入口已关闭。');
        },
      }),
    );
    card.append(resubmit, error);
  }
  return card;
}

// ---------- 3.1 争议：右列状态与补证，下方双方证据并列 + 裁决理由 ----------

function evidenceColumn(title, items) {
  const column = element('div', undefined, 'evidence-column');
  column.append(element('h3', title));
  if (!items.length) column.append(element('p', '暂无证据。', 'evidence-empty'));
  for (const item of items) {
    const entry = element('div', undefined, 'evidence-item');
    entry.append(element('strong', item.kind));
    if (item.ref) entry.append(photoRefNode(item.ref));
    if (item.note) entry.append(element('p', item.note));
    entry.append(
      element(
        'span',
        (roleLabels[item.partyRole] ?? item.partyRole) + ' · ' + dateLabel(item.createdAt),
        'meta',
      ),
    );
    column.append(entry);
  }
  return column;
}

function disputeStatusCard(ctx, detail, dispute) {
  const { order } = detail;
  const card = sectionCard('争议处理', 'info');
  if (!dispute) {
    card.append(notice('未读取到争议记录，请刷新重试。', 'warning'));
    return card;
  }
  card.append(
    notice('争议中：货款继续冻结，唯一出口为运营终局裁决。可补充证据，双方互见。', 'warning'),
    fieldPairs([
      ['异议类别', disputeCategoryLabels[dispute.category] ?? dispute.category ?? '—'],
      ['异议理由', dispute.reason],
      ['发起时间', dateLabel(dispute.createdAt)],
      ['争议状态', dispute.status === 'OPEN' ? '待裁决' : '已终局裁决'],
    ]),
  );
  const { form, grid } = sellerForm({
    submitLabel: '补充证据',
    busyLabel: '提交中…',
    onSubmit: async (values) => {
      await requestJson('/api/orders/' + order.id + '/dispute-evidence', ctx.options, {
        method: 'POST',
        body: { kind: values.kind, ref: values.ref || null, note: values.note || null },
      });
      await ctx.refresh('证据已补充，双方可见；争议状态不变。');
    },
  });
  const note = element('textarea');
  grid.append(
    textField('kind', '证据类型', '', '如 磅单照片'),
    textField('ref', '凭证引用（选填）', '', '如 photos/evidence-01.jpg', {
      required: false,
      maxLength: 120,
    }),
    formField('证据说明（选填）', note, {
      name: 'note',
      rows: 3,
      maxLength: 200,
      placeholder: '补充说明，凭证引用与说明至少填写一项',
    }),
  );
  grid.lastChild.classList.add('full-field');
  card.append(element('h3', '卖家补证'), form);
  return card;
}

function disputeEvidenceCard(detail, dispute) {
  const card = sectionCard('双方证据与裁决', 'receipt');
  card.classList.add('lv-lift');
  if (!dispute) {
    card.append(notice('未读取到争议记录，请刷新重试。', 'warning'));
    return card;
  }
  if (dispute.status === 'RESOLVED') {
    card.append(
      element('h3', '裁决结果（买卖双方可见）'),
      fieldPairs([
        ['裁决', dispute.resolution === 'KEEP' ? '维持合同口径量' : '调整复核结算量'],
        ['复核结算量（吨）', tonsLabel(dispute.resolvedSettlementKg)],
        ['理由类别', reasonCategoryLabels[dispute.reasonCategory] ?? '—'],
        ['裁决说明', dispute.resolutionNote ?? '—'],
        ['引用履约版本', 'v' + dispute.fulfillmentVersion],
        ['裁决时间', dateLabel(dispute.resolvedAt)],
      ]),
    );
  }
  const evidence = element('div', undefined, 'seller-evidence');
  evidence.append(
    evidenceColumn(
      '买家证据',
      dispute.evidence.filter((item) => item.partyRole === 'buyer'),
    ),
    evidenceColumn(
      '卖家证据',
      dispute.evidence.filter((item) => item.partyRole === 'seller'),
    ),
  );
  card.append(evidence);
  return card;
}

// ---------- 3.2 最终确认：R5.4 三选项按授权与余额露出 ----------

function finalConfirmCard(ctx, detail) {
  const { order, flags } = detail;
  const card = sectionCard('最终确认', 'check');
  const amountFen = flags.settlementAmountFen;
  const frozenFen = order.frozenFen;
  const topUpFen = flags.topUpPendingFen;
  const authorized = order.topUpAuthorizedFen != null && order.topUpAuthorizedFen >= topUpFen;
  card.append(
    fieldPairs([
      ['结算量（吨）', tonsLabel(order.settlementKg)],
      ['到站单价（元/吨）', yuanLabel(order.unitPriceFenPerTon)],
      ['结算金额（元）', yuanLabel(amountFen)],
      ['冻结金额（元）', yuanLabel(frozenFen)],
    ]),
  );
  const error = formResult();
  const actions = element('div', undefined, 'seller-actions');
  const optionsBox = element('div', undefined, 'seller-stack');
  optionsBox.hidden = true;

  function showTopUpOptions(problem) {
    optionsBox.replaceChildren();
    if (problem) optionsBox.append(notice(problem.message, 'error'));
    const shortfallFen = problem?.details?.shortfallFen ?? topUpFen;
    const capButton = button(
      '封顶结算（放弃超额 ' + yuanLabel(topUpFen) + ' 元）',
      'button',
      'button danger block',
    );
    capButton.addEventListener('click', () =>
      confirmAction({
        title: '封顶结算确认',
        message:
          '确认封顶结算？实际扣款 = 冻结 ' +
          yuanLabel(frozenFen) +
          ' 元，放弃超额 ' +
          yuanLabel(topUpFen) +
          ' 元（waived 留痕），放弃部分不再向买家追收。',
        confirmLabel: '确认封顶结算',
        busyLabel: '结算中…',
        danger: true,
        action: async () => {
          await requestJson('/api/orders/' + order.id + '/confirm-settlement', ctx.options, {
            method: 'POST',
            body: { mode: 'CAP' },
          });
          await ctx.refresh('已封顶结算：放弃超额 ' + yuanLabel(topUpFen) + ' 元，订单完成。');
        },
      }),
    );
    const guidance =
      problem?.details?.guidance ?? '请联系买家补款并由运营登记到账，补足缺口后重试确认。';
    optionsBox.append(
      notice(
        '封顶结算：实际扣款 = 冻结 ' +
          yuanLabel(frozenFen) +
          ' 元，明示放弃超额 ' +
          yuanLabel(topUpFen) +
          ' 元。',
        'warning',
      ),
      capButton,
      notice(
        '等待补款：缺口 ' +
          yuanLabel(shortfallFen) +
          ' 元。' +
          guidance +
          '订单保持待卖家确认，资金与冻结不变。',
        'info',
      ),
    );
    const retry = button('补款后重试确认', 'button', 'button block');
    bindAction(retry, '确认中…', confirmStandard, error);
    optionsBox.append(retry);
    optionsBox.hidden = false;
  }

  async function confirmStandard() {
    try {
      await requestJson('/api/orders/' + order.id + '/confirm-settlement', ctx.options, {
        method: 'POST',
      });
      await ctx.refresh('最终确认成功，订单已完成。');
    } catch (problem) {
      if (problem.code === 'INSUFFICIENT_BALANCE' || problem.code === 'TOP_UP_NOT_AUTHORIZED') {
        showTopUpOptions(problem);
        return;
      }
      throw problem;
    }
  }

  if (topUpFen === 0) {
    card.append(
      notice(
        '结算金额 ≤ 冻结金额：确认后全额释放冻结 ' +
          yuanLabel(frozenFen) +
          ' 元，按结算金额扣款，差额 ' +
          yuanLabel(frozenFen - amountFen) +
          ' 元退回买家可用余额。',
        'info',
      ),
    );
    const confirm = button('确认结算', 'button', 'button primary block lg');
    bindAction(confirm, '确认中…', confirmStandard, error);
    actions.append(confirm);
  } else if (authorized) {
    card.append(
      notice(
        '结算金额超出冻结 ' +
          yuanLabel(topUpFen) +
          ' 元。买家已亲自确认并授权补差：若可用余额充足，确认时自动补扣（自动补差）；余额不足时将露出封顶/等待补款选项。',
        'info',
      ),
    );
    const confirm = button(
      '确认结算（含自动补差 ' + yuanLabel(topUpFen) + ' 元）',
      'button',
      'button primary block lg',
    );
    bindAction(confirm, '确认中…', confirmStandard, error);
    actions.append(confirm);
  } else {
    card.append(
      notice(
        '结算金额超出冻结 ' +
          yuanLabel(topUpFen) +
          ' 元，且本单补差未获买家授权（运营代确认不产生授权），不能自动补差。请选择封顶结算或等待补款。',
        'warning',
      ),
    );
    showTopUpOptions(null);
  }
  card.append(actions, error, optionsBox);
  return card;
}

// ---------- 3.2 完成详情：结算量/单价/金额/补差封顶/扣款流水号 ----------

function completedCard(detail) {
  const { order, flags, ledger } = detail;
  const card = sectionCard('结算结果', 'receipt');
  const deduct = ledger.find((entry) => entry.type === 'DEDUCT');
  const topUpFen = Math.max(0, (order.settledFen ?? 0) - order.frozenFen);
  card.append(
    notice('订单已完成，本单不再占用冻结。', 'success'),
    fieldPairs([
      ['结算量（吨）', tonsLabel(order.settlementKg)],
      ['到站单价（元/吨）', yuanLabel(order.unitPriceFenPerTon)],
      ['结算金额（元）', yuanLabel(flags.settlementAmountFen)],
      ['冻结金额（元）', yuanLabel(order.frozenFen)],
      ['实际扣款（元）', yuanLabel(order.settledFen)],
      ['自动补差（元）', topUpFen > 0 ? yuanLabel(topUpFen) : '无'],
      ['封顶放弃（元）', order.waivedFen > 0 ? yuanLabel(order.waivedFen) : '无'],
      ['扣款流水号', deduct ? element('code', deduct.id) : '—'],
      ['扣款备注', deduct?.note ?? '—'],
      ['扣款后总余额（元）', deduct ? yuanLabel(deduct.balanceAfterFen) : '—'],
    ]),
  );
  if (flags.arrival_overdue)
    card.append(
      notice('实际到站晚于要求到站时间，标记「到站超时」仅复盘展示，无违约处理。', 'info'),
    );
  return card;
}

function closedCard(detail) {
  const { order, ledger } = detail;
  const card = sectionCard('订单已关闭', 'info');
  const release = ledger.find((entry) => entry.type === 'RELEASE');
  card.append(
    notice(
      (order.status === 'REJECTED' ? '卖家已拒单' : '买家已撤单') +
        '：冻结已释放、报价可供量已回补，买家端余额可核对。',
      'info',
    ),
    fieldPairs([
      ['释放金额（元）', release ? yuanLabel(release.amountFen) : yuanLabel(order.frozenFen)],
      ['释放流水号', release ? element('code', release.id) : '—'],
    ]),
  );
  return card;
}

// ---------- 履约版本 / 资金流水 / 时间线 ----------

function versionsCard(detail) {
  const { panel } = dataTable({
    label: '履约记录版本（旧版本可回查）',
    className: 'related-table',
    columns: [
      { key: 'version', label: '版本' },
      { key: 'plate', label: '车牌号' },
      { key: 'loaded', label: '实装量（吨）', amount: true },
      { key: 'unloaded', label: '实收量（吨）', amount: true },
      { key: 'sealNo', label: '铅封号' },
      { key: 'sealCheck', label: '验封结果' },
      { key: 'sealMatch', label: '封号比对' },
      { key: 'created', label: '登记时间' },
    ],
    rows: detail.fulfillments.map((version) => ({
      version: 'v' + version.version,
      plate: version.vehiclePlate ?? '—',
      loaded: version.loadedKg != null ? tonsLabel(version.loadedKg) : '—',
      unloaded: version.unloadedKg != null ? tonsLabel(version.unloadedKg) : '—',
      sealNo: version.sealNo ?? '—',
      sealCheck:
        version.sealCheck === 'OK' ? '完好' : version.sealCheck === 'ABNORMAL' ? '异常' : '—',
      sealMatch: sealMatchLabel(version),
      created: dateLabel(version.createdAt),
    })),
    emptyMessage: '暂无履约记录。',
  });
  return panel;
}

function ledgerCard(detail) {
  const { panel } = dataTable({
    label: '本单资金流水',
    className: 'related-table',
    columns: [
      { key: 'type', label: '类型' },
      { key: 'amount', label: '金额（元）', amount: true },
      { key: 'released', label: '释放（元）', amount: true },
      { key: 'balance', label: '交易后总余额（元）', amount: true },
      { key: 'id', label: '流水号' },
      { key: 'created', label: '时间' },
    ],
    rows: detail.ledger.map((entry) => ({
      type: ledgerTypeLabels[entry.type] ?? entry.type,
      amount: yuanLabel(entry.amountFen),
      released: entry.releasedFen != null ? yuanLabel(entry.releasedFen) : '—',
      balance: yuanLabel(entry.balanceAfterFen),
      id: element('code', entry.id),
      created: dateLabel(entry.createdAt),
    })),
    emptyMessage: '暂无资金流水。',
  });
  return panel;
}

function timelineCard(events, order) {
  const card = sectionCard('进度时间线', 'clock');
  if (!events.length) card.append(notice('暂无进度事件。', 'info'));
  else card.append(timelineList(events, orderStatusLabels[order.status] ?? order.status));
  return card;
}

// 右列吸顶操作面板按状态露出；装货/卸货等大幅表单与证据放下方整行，消除左密右疏。
function detailSections(ctx, detail, dispute) {
  switch (detail.order.status) {
    case 'PENDING_ACCEPT':
      return { side: [acceptCard(ctx, detail)], below: [] };
    case 'ACCEPTED':
      return { side: [vehicleCard(ctx, detail)], below: [] };
    case 'FULFILLING':
      return {
        side: [settlementSubmitCard(ctx, detail), vehicleSummaryCard(detail)],
        below: [loadCard(ctx, detail), unloadCard(detail)],
      };
    case 'PENDING_BUYER_CONFIRM':
      return { side: [pendingBuyerCard(ctx, detail)], below: [] };
    case 'DISPUTED':
      return {
        side: [disputeStatusCard(ctx, detail, dispute)],
        below: [disputeEvidenceCard(detail, dispute)],
      };
    case 'PENDING_SELLER_CONFIRM':
      return { side: [finalConfirmCard(ctx, detail)], below: [] };
    case 'COMPLETED':
      return { side: [completedCard(detail)], below: [] };
    default:
      return { side: [closedCard(detail)], below: [] };
  }
}

// ---------- 待办聚焦横幅：统计需卖家处理的订单，立即处理直达 ----------

function todoBanner(buckets, actionable, onLocate) {
  if (!actionable.length) {
    const banner = element('div', undefined, 'seller-todo ok');
    const body = element('div');
    const title = element('div', undefined, 't');
    title.append(pulseDot('green'), document.createTextNode('待办已清空'));
    body.append(
      title,
      element('div', '所有订单都在等待对方处理或已完成，无需你操作，可放心。', 'd'),
    );
    banner.append(element('div', '✓', 'n'), body);
    return banner;
  }
  const banner = element('div', undefined, 'seller-todo');
  const count = element('div', '0', 'n');
  const onlyAccept = actionable.length === buckets.accept.length;
  const title = element('div', undefined, 't');
  title.append(
    pulseDot('warn'),
    document.createTextNode('单待你' + (onlyAccept ? '接单' : '处理')),
  );
  const first = actionable[0];
  const breakdown = [
    ['待接单', buckets.accept.length],
    ['待装货', buckets.load.length],
    ['待提交结算量', buckets.settle.length],
    ['待最终确认', buckets.confirm.length],
  ]
    .filter(([, total]) => total)
    .map(([label, total]) => label + ' ' + total)
    .join(' · ');
  const description =
    first.orderNo +
    ' · ' +
    first.buyerName +
    ' · ' +
    tonsLabel(first.quantityKg) +
    ' 吨 · 要求 ' +
    dateLabel(first.requiredArrivalAt) +
    ' 前到站' +
    (actionable.length > 1 ? '（' + breakdown + '）' : '');
  const body = element('div');
  body.append(title, element('div', description, 'd'));
  const go = button('立即处理 →', 'button', 'button primary');
  go.addEventListener('click', (event) =>
    withLoading(
      go,
      async () => {
        toast('已定位到待处理订单');
        await onLocate(first.id);
      },
      { label: '定位中…', event },
    ),
  );
  banner.append(count, body, go);
  countUp(count, actionable.length, { duration: 700, format: (n) => String(n) });
  return banner;
}

// ---------- 页面：列表 + 详情（同源请求、刷新读回、返回列表恢复筛选） ----------

export async function showSellerOrders(data, options) {
  livingStyles();
  ambient();
  sellerStyles();
  const root = element('div', undefined, 'seller-stack');
  const listView = element('div', undefined, 'seller-stack');
  const detailView = element('div', undefined, 'seller-stack');
  detailView.hidden = true;
  root.append(listView, detailView);

  const todoBox = element('div');
  const table = dataTable({
    label: '卖家订单列表',
    className: 'directory-panel seller-order-table',
    columns: [
      { key: 'no', label: '订单号' },
      { key: 'buyer', label: '买家企业' },
      { key: 'station', label: '收货站' },
      { key: 'quantity', label: '采购量（吨）', amount: true },
      { key: 'pickup', label: '提货方式' },
      { key: 'frozen', label: '冻结金额（元）', amount: true },
      { key: 'state', label: '状态' },
      { key: 'flags', label: '标记' },
      { key: 'stall', label: '停留时长' },
      { key: 'action', label: '操作', className: 'action-column' },
    ],
    rows: [],
    emptyMessage: '当前暂无订单。发布报价后等待买家下单，接单与履约在此办理。',
  });
  listView.append(todoBox, table.panel);
  let orders = [];

  function refreshList() {
    table.update(
      orders.map((order) => ({
        no: order.orderNo,
        buyer: order.buyerName,
        station: order.deliveryAddressName,
        quantity: tonsLabel(order.quantityKg),
        pickup: pickupLabel(order.pickupMode),
        frozen: yuanLabel(order.frozenFen),
        state: orderBadge(order.status),
        flags: flagsCell(order.flags),
        stall: stallLabel(order) ?? '—',
        action: detailButton(order),
      })),
    );
  }

  function detailButton(order) {
    const control = button('查看详情', 'button', 'button compact');
    control.setAttribute('aria-label', '查看订单 ' + order.orderNo + ' 详情');
    control.addEventListener('click', () => openDetail(order.id));
    return control;
  }

  // 待办口径：待接单 / 待装货（含待派车）/ 待提交结算量 / 待最终确认；
  // FULFILLING 读详情区分「还差装货」与「可提交结算量」，等买家卸货的不算卖家待办。
  async function renderTodo() {
    const buckets = { accept: [], load: [], settle: [], confirm: [] };
    for (const order of orders) {
      if (order.status === 'PENDING_ACCEPT') buckets.accept.push(order);
      else if (order.status === 'ACCEPTED') buckets.load.push(order);
      else if (order.status === 'PENDING_SELLER_CONFIRM') buckets.confirm.push(order);
    }
    await Promise.all(
      orders
        .filter((order) => order.status === 'FULFILLING')
        .map(async (order) => {
          try {
            const detail = await requestJson(
              '/api/orders/' + encodeURIComponent(order.id),
              options,
            );
            const current = detail.fulfillments.at(-1);
            if (current?.loadedKg == null) buckets.load.push(order);
            else if (expectedSettlementKg(detail) != null) buckets.settle.push(order);
          } catch {
            buckets.load.push(order);
          }
        }),
    );
    const actionable = [...buckets.accept, ...buckets.load, ...buckets.settle, ...buckets.confirm];
    todoBox.replaceChildren(todoBanner(buckets, actionable, (id) => openDetail(id)));
  }

  async function reloadList() {
    orders = (await requestJson('/api/orders', options)).orders;
    refreshList();
    await renderTodo();
  }

  function setDetailId(id) {
    const url = new URL(location.href);
    if (id) url.searchParams.set('id', id);
    else url.searchParams.delete('id');
    history.replaceState(history.state, '', url);
  }

  async function renderDetail(detail, message) {
    const { order, quote, flags, events, fulfillments, ledger } = detail;
    const ctx = {
      options,
      refresh: (note) => {
        toast(note);
        return openDetail(order.id, note);
      },
    };
    const disputeReply = order.disputeId
      ? await requestJson('/api/orders/' + order.id + '/dispute', options).catch(() => null)
      : null;
    const dispute = disputeReply
      ? { ...disputeReply.dispute, evidence: disputeReply.evidence }
      : null;
    const wrap = element('div', undefined, 'seller-stack');
    const back = button('返回订单列表', 'button', 'button back-button');
    back.addEventListener('click', closeDetail);
    const meta = element('div', undefined, 'seller-detail-meta');
    meta.append(element('code', order.orderNo), ...flagBadges(flags));
    const stall = stallLabel(order);
    if (stall) meta.append(element('span', stall, 'stall-label'));
    wrap.append(back, meta);
    if (message) wrap.append(notice(message, 'success'));
    const band = summaryBand(order);
    const sections = detailSections(ctx, detail, dispute);
    const layout = element('div', undefined, 'seller-grid2');
    const left = element('div', undefined, 'seller-stack');
    const info = orderInfoCard(order, quote);
    left.append(info);
    const side = element('div', undefined, 'seller-side');
    side.append(...sections.side, timelineCard(events, order));
    layout.append(left, side);
    wrap.append(band, layout);
    const below = [...sections.below];
    if (dispute && order.status !== 'DISPUTED') below.push(disputeEvidenceCard(detail, dispute));
    if (fulfillments.length) below.push(versionsCard(detail));
    if (ledger.length) below.push(ledgerCard(detail));
    wrap.append(...below);
    detailView.replaceChildren(wrap);
    entrance([band, info, ...side.children, ...below], { stagger: 70, delay: 40 });
  }

  async function openDetail(id, message) {
    listView.hidden = true;
    detailView.hidden = false;
    setDetailId(id);
    detailView.replaceChildren(notice('正在读取订单详情…', 'info'));
    try {
      const detail = await requestJson('/api/orders/' + encodeURIComponent(id), options);
      await renderDetail(detail, message);
    } catch (problem) {
      const box = element('div', undefined, 'seller-stack');
      const retry = button('重试', 'button', 'button');
      retry.addEventListener('click', () => openDetail(id));
      const back = button('返回订单列表', 'button', 'button back-button');
      back.addEventListener('click', closeDetail);
      box.append(notice(problem.message, 'error'), retry, back);
      detailView.replaceChildren(box);
    }
  }

  function closeDetail() {
    setDetailId(null);
    detailView.hidden = true;
    detailView.replaceChildren();
    listView.hidden = false;
    reloadList().catch(() => {});
  }

  await reloadList();
  entrance([todoBox, table.panel], { stagger: 110, delay: 60 });
  const initialId = new URLSearchParams(location.search).get('id');
  if (initialId) await openDetail(initialId);
  return [root];
}
