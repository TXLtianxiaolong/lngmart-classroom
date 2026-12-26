// 任务 06/07 运营资金流水页（add-ops-console-trading 3.1–3.3）：
// 五类型徽标流水查询（付款单号/订单/企业过滤）+ CSV 同源导出；
// 争议裁决工作台（双方证据并列、默认口径量只读、KEEP/ADJUST 区间提示、
// 偏离默认必选类别+凭证引用+履约版本、自提仅 KEEP）；
// 停滞订单列表（服务端派生停滞时长）+ 代确认/强制结算（二次确认、事件留痕可回查）。
// UX 重做（获批 A 版）：裁决凭证真实上传（attachDropzone → /api/uploads → ref）、
// ambient 淡背景 + entrance 级联 + 卡片悬浮 + 成功 toast。
import { button, choice, dataTable, element, formField, settlementBasisLabel } from '../ui.js';
import { dateLabel } from './location-display.js';
import {
  bindAction,
  bpLabel,
  confirmAction,
  disputeCategoryLabels,
  fieldPairs,
  flagBadges,
  flagsCell,
  formResult,
  kgFromTons,
  notice,
  orderBadge,
  pickupLabel,
  reasonCategoryLabels,
  requestJson,
  sectionCard,
  sellerForm,
  showFormError,
  timelineList,
  tonsLabel,
  yuanLabel,
} from './seller-shared.js';
import { ambient, attachDropzone, entrance, toast } from './living.js';
import {
  accountTrio,
  downloadLedgerCsv,
  evidencePair,
  ledgerTable,
  opsStyles,
  stalledLabel,
} from './ops-shared.js';

function fieldError(field, message) {
  return Object.assign(new Error(message), { field });
}

// 合同口径默认结算量：与卖家页同式只读展示，服务端裁决时重新派生校验。
function defaultSettlementKg(detail) {
  const { order } = detail;
  if (order.settlementSource === 'ADJUDICATED') return order.settlementKg;
  const current = detail.fulfillments.at(-1) ?? null;
  return order.settlementBasis === 'LOADED_WEIGHT' ? current?.loadedKg : current?.unloadedKg;
}

export async function showOpsLedger(data, options) {
  opsStyles();
  ambient();
  const root = element('div', undefined, 'seller-stack ops-stack');
  const buyersById = new Map(data.buyers.map((buyer) => [buyer.id, buyer]));
  const accountBuyers = data.buyers.filter((buyer) => buyer.accountId);
  let orders = [];

  // ---------- 3.1 流水查询 + CSV 导出 ----------

  const queryCard = sectionCard('流水查询（五类型徽标）', 'receipt');
  const dimensionSelect = element('select');
  dimensionSelect.name = 'dimension';
  for (const [value, label] of [
    ['buyerId', '按买家企业'],
    ['paymentRef', '按付款单号'],
    ['orderId', '按订单'],
  ])
    dimensionSelect.add(new Option(label, value));
  const paymentInput = element('input');
  Object.assign(paymentInput, {
    name: 'paymentRef',
    placeholder: '如 PAY-20261226-001',
    maxLength: 60,
  });
  const orderSelect = element('select');
  orderSelect.name = 'orderId';
  const buyerSelect = choice(
    accountBuyers.map((buyer) => ({ value: buyer.id, label: buyer.name })),
    '请选择买家企业',
    'buyerId',
  );
  if (accountBuyers.length) buyerSelect.value = accountBuyers[0].id;
  const paymentField = formField('付款单号', paymentInput);
  const orderField = formField('订单（订单号）', orderSelect);
  const buyerField = formField('买家企业', buyerSelect);
  const queryGrid = element('div', undefined, 'ops-filter-grid');
  queryGrid.append(formField('过滤维度', dimensionSelect), paymentField, orderField, buyerField);
  const queryError = formResult();
  const queryActions = element('div', undefined, 'ops-filter-actions');
  const querySubmit = button('查询流水', 'button', 'button primary');
  const exportButton = button('导出 CSV（与页面同源）', 'button');
  exportButton.disabled = true;
  queryActions.append(querySubmit, exportButton);
  const queryHost = element('div');
  queryHost.append(notice('选择过滤维度后查询流水；导出 CSV 与页面查询同一数据源。', 'info'));
  queryCard.append(queryGrid, queryActions, queryError, queryHost);

  function syncDimension() {
    paymentField.hidden = dimensionSelect.value !== 'paymentRef';
    orderField.hidden = dimensionSelect.value !== 'orderId';
    buyerField.hidden = dimensionSelect.value !== 'buyerId';
  }
  dimensionSelect.addEventListener('change', syncDimension);
  syncDimension();

  function refreshOrderOptions() {
    const previous = orderSelect.value;
    orderSelect.replaceChildren(new Option('请选择订单', ''));
    for (const order of orders)
      orderSelect.add(new Option(order.orderNo + ' · ' + order.buyerName, order.id));
    if (previous && orders.some((order) => order.id === previous)) orderSelect.value = previous;
  }

  let exportBuyerId = null;

  async function runQuery() {
    const dimension = dimensionSelect.value;
    const value =
      dimension === 'paymentRef'
        ? paymentInput.value.trim()
        : dimension === 'orderId'
          ? orderSelect.value
          : buyerSelect.value;
    if (!value)
      throw fieldError(
        dimension,
        dimension === 'paymentRef'
          ? '请填写付款单号。'
          : '请选择' + (dimension === 'orderId' ? '订单' : '买家企业') + '。',
      );
    queryHost.replaceChildren(notice('正在查询流水…', 'info'));
    try {
      const reply = await requestJson(
        '/api/ledger?' + dimension + '=' + encodeURIComponent(value),
        options,
      );
      renderLedgerResult(dimension, reply);
    } catch (problem) {
      const retry = button('重试', 'button');
      retry.addEventListener('click', () =>
        runQuery().catch((again) => showFormError(queryError, again)),
      );
      queryHost.replaceChildren(notice(problem.message, 'error'), retry);
      exportButton.disabled = true;
      exportBuyerId = null;
    }
  }

  function renderLedgerResult(dimension, reply) {
    const wrap = element('div', undefined, 'ops-stack');
    if (dimension === 'orderId' && reply.order) {
      const order = reply.order;
      wrap.append(
        fieldPairs([
          ['订单号', order.orderNo],
          ['买家企业', buyersById.get(order.buyerId)?.name ?? order.buyerId],
          ['订单状态', orderBadge(order.status)],
          ['提货方式', pickupLabel(order.pickupMode)],
          ['冻结金额（元）', yuanLabel(order.frozenFen)],
          ['结算量（吨）', order.settlementKg != null ? tonsLabel(order.settlementKg) : '—'],
        ]),
      );
      exportBuyerId = order.buyerId;
    } else if (dimension === 'paymentRef' && reply.deposit) {
      const deposit = reply.deposit;
      wrap.append(
        fieldPairs([
          ['付款单号', deposit.paymentRef],
          ['买家企业', buyersById.get(deposit.buyerId)?.name ?? deposit.buyerId],
          ['到账金额（元）', yuanLabel(deposit.amountFen)],
          ['回单引用', deposit.receiptRef ?? '—'],
          ['登记时间', dateLabel(deposit.createdAt)],
          ['冲正状态', deposit.reversedById ? '已冲正（原记录保留）' : '已入账'],
        ]),
      );
      exportBuyerId = deposit.buyerId;
    } else {
      wrap.append(
        element('h3', '买家企业：' + (reply.buyerName ?? reply.filter.buyerId), 'ops-subheading'),
      );
      exportBuyerId = reply.filter.buyerId;
    }
    wrap.append(
      element('h3', '账户三值（元）', 'ops-subheading'),
      accountTrio(reply.account),
      ledgerTable(reply.entries, {
        title: '流水明细（金额恒正，方向由类型表达）',
        emptyMessage: '该条件下暂无流水。',
      }),
    );
    exportButton.disabled = !exportBuyerId;
    queryHost.replaceChildren(wrap);
  }

  bindAction(querySubmit, '查询中…', runQuery, queryError);
  bindAction(
    exportButton,
    '导出中…',
    async () => {
      if (!exportBuyerId) throw new Error('请先查询流水再导出 CSV。');
      await downloadLedgerCsv(exportBuyerId, options);
      queryError.textContent = '';
      queryHost.prepend(notice('CSV 已导出：与页面流水同一数据源。', 'success'));
    },
    queryError,
  );

  // ---------- 3.2 裁决工作台 ----------

  const disputeCard = sectionCard('争议裁决工作台', 'info');
  const disputeTable = dataTable({
    label: '争议中的订单',
    className: 'related-table',
    columns: [
      { key: 'no', label: '订单号' },
      { key: 'buyer', label: '买家企业' },
      { key: 'seller', label: '卖家企业' },
      { key: 'frozen', label: '冻结金额（元）', amount: true },
      { key: 'flags', label: '标记' },
      { key: 'action', label: '操作', className: 'action-column' },
    ],
    rows: [],
    emptyMessage: '当前没有争议中的订单。买家发起异议后在此终局裁决。',
  });
  const workbenchHost = element('div');
  disputeCard.append(
    notice('DISPUTED 唯一出口为运营终局裁决；裁决后订单回待买家确认，理由买卖双方可见。', 'info'),
    disputeTable.panel,
    workbenchHost,
  );

  function reloadDisputeRows() {
    const disputed = orders.filter((order) => order.status === 'DISPUTED');
    disputeTable.update(
      disputed.map((order) => {
        const open = button('进入裁决', 'button', 'button compact');
        open.setAttribute('aria-label', '裁决订单 ' + order.orderNo);
        open.addEventListener('click', () => openWorkbench(order.id));
        return {
          no: order.orderNo,
          buyer: order.buyerName,
          seller: order.sellerName,
          frozen: yuanLabel(order.frozenFen),
          flags: flagsCell(order.flags),
          action: open,
        };
      }),
    );
  }

  function resolutionResultCard(dispute, orderNo, submittedEvidenceRef = null) {
    const card = sectionCard('裁决结果（买卖双方可见） · ' + orderNo, 'check');
    card.append(
      fieldPairs([
        ['裁决', dispute.resolution === 'KEEP' ? 'KEEP 维持合同口径量' : 'ADJUST 调整复核结算量'],
        ['复核结算量（吨）', tonsLabel(dispute.resolvedSettlementKg)],
        ['理由类别', reasonCategoryLabels[dispute.reasonCategory] ?? '—'],
        ['凭证引用', dispute.evidenceRef ?? submittedEvidenceRef ?? '—'],
        ['裁决说明', dispute.resolutionNote ?? '—'],
        ['引用履约版本', 'v' + dispute.fulfillmentVersion],
        ['裁决时间', dateLabel(dispute.resolvedAt)],
      ]),
    );
    return card;
  }

  async function openWorkbench(orderId) {
    workbenchHost.replaceChildren(notice('正在读取争议详情与履约版本…', 'info'));
    let detail;
    let disputeReply;
    try {
      detail = await requestJson('/api/orders/' + encodeURIComponent(orderId), options);
      disputeReply = await requestJson(
        '/api/orders/' + encodeURIComponent(orderId) + '/dispute',
        options,
      );
    } catch (problem) {
      const retry = button('重试', 'button');
      retry.addEventListener('click', () => openWorkbench(orderId));
      workbenchHost.replaceChildren(notice(problem.message, 'error'), retry);
      return;
    }
    const { order } = detail;
    const dispute = disputeReply.dispute;
    const selfPickup = order.pickupMode === 'SELF_PICKUP';
    const current = detail.fulfillments.at(-1) ?? null;
    const defaultKg = defaultSettlementKg(detail);
    const loadedKg = current?.loadedKg ?? null;
    const unloadedKg = current?.unloadedKg ?? null;
    const minKg = loadedKg != null && unloadedKg != null ? Math.min(loadedKg, unloadedKg) : null;
    const maxKg = loadedKg != null && unloadedKg != null ? Math.max(loadedKg, unloadedKg) : null;

    const wrap = element('div', undefined, 'ops-stack');
    const meta = element('div', undefined, 'seller-detail-meta');
    meta.append(
      element('code', order.orderNo),
      orderBadge(order.status),
      ...flagBadges(detail.flags),
    );
    wrap.append(meta);

    const evidenceCard = sectionCard('争议详情与双方证据（并列互见）', 'info');
    evidenceCard.append(
      fieldPairs([
        ['异议类别', disputeCategoryLabels[dispute.category] ?? dispute.category ?? '—'],
        ['异议理由', dispute.reason],
        ['发起时间', dateLabel(dispute.createdAt)],
        ['买家企业', order.buyerName],
        ['卖家企业', order.sellerName],
      ]),
      evidencePair(disputeReply.evidence),
    );
    wrap.append(evidenceCard);

    const formCard = sectionCard('终局裁决', 'check');
    formCard.append(
      fieldPairs([
        ['结算口径', settlementBasisLabel(order.settlementBasis)],
        ['允许偏差', bpLabel(order.toleranceBp)],
        ['实装量（吨）', loadedKg != null ? tonsLabel(loadedKg) : '—'],
        ['实收量（吨）', unloadedKg != null ? tonsLabel(unloadedKg) : '—'],
        ['冻结金额（元）', yuanLabel(order.frozenFen)],
        ['提货方式', pickupLabel(order.pickupMode)],
      ]),
    );
    if (selfPickup)
      formCard.append(
        notice('自提订单仅可 KEEP（维持装货净重），不支持 ADJUST 调整结算量。', 'warning'),
      );

    const { form, grid } = sellerForm({
      submitLabel: '提交裁决',
      busyLabel: '裁决中…',
      onSubmit: async (values) => {
        const resolution = values.resolution;
        let resolvedKg = null;
        if (resolution === 'ADJUST') {
          resolvedKg = kgFromTons(values.adjustTons, 'adjustTons', '复核结算量');
          if (minKg != null && (resolvedKg < minKg || resolvedKg > maxKg))
            throw fieldError(
              'adjustTons',
              '复核结算量须落在 [' + tonsLabel(minKg) + ', ' + tonsLabel(maxKg) + '] 吨区间内。',
            );
        }
        const deviates = resolution === 'ADJUST' && resolvedKg !== defaultKg;
        if (deviates && !values.reasonCategory)
          throw fieldError('reasonCategory', '偏离合同口径量必须选择理由类别。');
        if (deviates && !values.evidenceRef)
          throw fieldError('evidenceRef', '偏离合同口径量必须附凭证引用。');
        const body = {
          resolution,
          fulfillmentVersion: Number(values.fulfillmentVersion),
          reasonCategory: values.reasonCategory || null,
          evidenceRef: values.evidenceRef || null,
          resolutionNote: values.resolutionNote || null,
        };
        if (resolvedKg != null) body.resolvedSettlementKg = resolvedKg;
        const result = await requestJson(
          '/api/orders/' + encodeURIComponent(order.id) + '/resolve',
          options,
          { method: 'POST', body },
        );
        workbenchHost.replaceChildren(
          notice('裁决完成：订单回待买家确认，裁决理由买卖双方可见。', 'success'),
          resolutionResultCard(result.dispute, order.orderNo, values.evidenceRef || null),
        );
        toast('裁决完成，订单回待买家确认。');
        await reloadOrders();
      },
    });

    const resolutionSelect = element('select');
    resolutionSelect.name = 'resolution';
    resolutionSelect.required = true;
    resolutionSelect.add(new Option('KEEP · 维持合同口径量', 'KEEP', true, true));
    if (!selfPickup) resolutionSelect.add(new Option('ADJUST · 调整复核结算量', 'ADJUST'));

    const adjustInput = element('input');
    Object.assign(adjustInput, {
      name: 'adjustTons',
      placeholder: minKg != null ? tonsLabel(minKg) + ' ~ ' + tonsLabel(maxKg) : '待装卸登记',
      inputMode: 'decimal',
      maxLength: 12,
    });
    const adjustField = formField('复核结算量（吨）', adjustInput);
    adjustField.append(
      element(
        'small',
        minKg != null
          ? '合法区间 [' +
              tonsLabel(minKg) +
              ', ' +
              tonsLabel(maxKg) +
              '] 吨（[' +
              minKg +
              ', ' +
              maxKg +
              '] kg），越界将被拒绝。'
          : '缺少装卸净重数据，无法调整。',
        'ops-range-hint',
      ),
    );
    adjustField.hidden = true;
    resolutionSelect.addEventListener('change', () => {
      const adjust = resolutionSelect.value === 'ADJUST';
      adjustField.hidden = !adjust;
      adjustInput.required = adjust;
    });

    const categorySelect = choice(
      Object.entries(reasonCategoryLabels).map(([value, label]) => ({ value, label })),
      '偏离默认量时必选',
      'reasonCategory',
    );
    categorySelect.required = false;
    const evidenceInput = element('input');
    Object.assign(evidenceInput, {
      name: 'evidenceRef',
      placeholder: '上传图片自动填入，或手填如 photos/arbitration-01.jpg',
      maxLength: 120,
    });

    // 真实凭证上传：attachDropzone → POST /api/uploads → ref 自动填入凭证引用。
    const uploadField = element('div', undefined, 'form-field ops-upload');
    uploadField.append(element('span', '上传凭证图片（真实上传，自动填入引用）', 'field-label'));
    const drop = element('div', undefined, 'lv-drop');
    drop.append(
      element('div', '⬆', 'ic'),
      element('div', '点击或拖拽上传裁决凭证', 't'),
      element('div', '支持 JPG / PNG / WebP，单张 ≤ 5MB', 's'),
    );
    const fileInput = element('input');
    fileInput.type = 'file';
    fileInput.accept = 'image/jpeg,image/png,image/webp';
    fileInput.hidden = true;
    fileInput.setAttribute('aria-label', '上传裁决凭证图片');
    const thumbs = element('div', undefined, 'lv-thumbs');
    const dropTitle = drop.querySelector('.t');
    async function uploadEvidence(files) {
      const file = files[0];
      if (!file) return;
      if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
        toast('仅支持 JPG / PNG / WebP 图片。', 'err');
        return;
      }
      if (file.size > 5 * 1024 * 1024) {
        toast('图片不能超过 5MB。', 'err');
        return;
      }
      dropTitle.textContent = '上传中…';
      try {
        const dataUrl = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = () => reject(new Error('读取图片失败，请重试。'));
          reader.readAsDataURL(file);
        });
        const reply = await requestJson('/api/uploads', options, {
          method: 'POST',
          body: { name: file.name, type: file.type, dataBase64: String(dataUrl).split(',')[1] },
        });
        evidenceInput.value = reply.ref;
        const thumb = element('div', undefined, 'lv-thumb');
        const img = element('img');
        img.src = reply.url;
        img.alt = file.name;
        const remove = element('span', '×', 'x');
        remove.setAttribute('role', 'button');
        remove.setAttribute('aria-label', '移除已上传凭证');
        remove.addEventListener('click', () => {
          evidenceInput.value = '';
          thumbs.replaceChildren();
        });
        thumb.append(img, remove);
        thumbs.replaceChildren(thumb);
        toast('凭证已上传，引用已自动填入。');
      } catch (problem) {
        toast(problem.message, 'err');
      } finally {
        dropTitle.textContent = '点击或拖拽上传裁决凭证';
        fileInput.value = '';
      }
    }
    attachDropzone(drop, { input: fileInput, onFiles: uploadEvidence });
    fileInput.addEventListener('change', () => uploadEvidence([...fileInput.files]));
    uploadField.append(drop, fileInput, thumbs);
    const versionSelect = element('select');
    versionSelect.name = 'fulfillmentVersion';
    versionSelect.required = true;
    for (const version of detail.fulfillments)
      versionSelect.add(
        new Option(
          'v' +
            version.version +
            ' · 装 ' +
            (version.loadedKg != null ? tonsLabel(version.loadedKg) : '—') +
            ' / 收 ' +
            (version.unloadedKg != null ? tonsLabel(version.unloadedKg) : '—') +
            ' 吨',
          String(version.version),
        ),
      );
    if (detail.fulfillments.length)
      versionSelect.value = String(detail.fulfillments.at(-1).version);
    const noteInput = element('textarea');
    grid.append(
      formField('裁决结果', resolutionSelect),
      adjustField,
      formField('理由类别（偏离默认必选）', categorySelect),
      formField('凭证引用（偏离默认必填）', evidenceInput),
      uploadField,
      formField('引用履约版本', versionSelect),
      formField('裁决说明（选填，买卖双方可见）', noteInput, {
        name: 'resolutionNote',
        rows: 2,
        maxLength: 200,
        placeholder: '裁决依据与说明',
      }),
    );
    grid.lastChild.classList.add('full-field');
    const defaultField = element('div', undefined, 'form-grid');
    defaultField.append(
      (() => {
        const field = element('label', undefined, 'form-field');
        field.append(
          element('span', '默认结算量（吨，合同口径，只读）', 'field-label'),
          element(
            'output',
            defaultKg != null ? tonsLabel(defaultKg) : '待装卸登记',
            'readonly-value',
          ),
          element(
            'small',
            '服务端派生只读；KEEP 维持该量，ADJUST 偏离时必选类别并附凭证。',
            'readonly-hint',
          ),
        );
        return field;
      })(),
    );
    formCard.append(defaultField, form);
    wrap.append(formCard);
    workbenchHost.replaceChildren(wrap);
    entrance([evidenceCard, formCard], { stagger: 80, delay: 40 });
  }

  // ---------- 3.3 停滞订单列表 + 代确认 / 强制结算 ----------

  const stalledCard = sectionCard('停滞订单处置', 'clock');
  const stalledTable = dataTable({
    label: '停滞订单',
    className: 'related-table',
    columns: [
      { key: 'no', label: '订单号' },
      { key: 'buyer', label: '买家企业' },
      { key: 'seller', label: '卖家企业' },
      { key: 'state', label: '当前状态' },
      { key: 'since', label: '进入当前状态' },
      { key: 'stalled', label: '停滞时长' },
      { key: 'flags', label: '标记' },
      { key: 'action', label: '操作', className: 'action-column' },
    ],
    rows: [],
    emptyMessage: '当前没有停滞订单。待买家/待卖家确认的订单会在此露出。',
  });
  const stalledError = formResult();
  const traceHost = element('div');
  stalledCard.append(
    notice('停滞时长由服务端派生只读；处置操作二次确认，事件留痕可回查。', 'info'),
    stalledTable.panel,
    stalledError,
    traceHost,
  );

  async function showOrderTrace(orderId, message) {
    traceHost.replaceChildren(notice('正在读取订单事件与流水…', 'info'));
    try {
      const detail = await requestJson('/api/orders/' + encodeURIComponent(orderId), options);
      const ledgerReply = await requestJson(
        '/api/ledger?orderId=' + encodeURIComponent(orderId),
        options,
      );
      const card = sectionCard('处置留痕 · ' + detail.order.orderNo, 'clock');
      if (message) card.append(notice(message, 'success'));
      card.append(
        fieldPairs([
          ['订单状态', orderBadge(detail.order.status)],
          [
            '结算量（吨）',
            detail.order.settlementKg != null ? tonsLabel(detail.order.settlementKg) : '—',
          ],
          ['冻结金额（元）', yuanLabel(detail.order.frozenFen)],
          [
            '实扣金额（元）',
            detail.order.settledFen != null ? yuanLabel(detail.order.settledFen) : '—',
          ],
          ['放弃超额（元）', yuanLabel(detail.order.waivedFen)],
        ]),
        timelineList(detail.events),
        ledgerTable(ledgerReply.entries, { title: '本单流水', emptyMessage: '本单暂无流水。' }),
      );
      traceHost.replaceChildren(card);
    } catch (problem) {
      const retry = button('重试', 'button');
      retry.addEventListener('click', () => showOrderTrace(orderId, message));
      traceHost.replaceChildren(notice(problem.message, 'error'), retry);
    }
  }

  function stalledSummary(order) {
    return fieldPairs([
      ['订单号', order.orderNo],
      ['买家 / 卖家', order.buyerName + ' / ' + order.sellerName],
      ['当前状态', orderBadge(order.status)],
      ['停滞时长', stalledLabel(order.stalledMs)],
      ['结算量（吨）', order.settlementKg != null ? tonsLabel(order.settlementKg) : '—'],
      ['冻结金额（元）', yuanLabel(order.frozenFen)],
      [
        '结算金额（元）',
        order.flags?.settlementAmountFen != null ? yuanLabel(order.flags.settlementAmountFen) : '—',
      ],
    ]);
  }

  function openProxyConfirm(order) {
    const body = element('div', undefined, 'ops-dialog-body');
    body.append(
      notice('凭装卸磅单凭证代买家确认收货；代确认不产生补差授权，资金与冻结不变。', 'info'),
      stalledSummary(order),
    );
    confirmAction({
      title: '代确认收货 · ' + order.orderNo,
      message: body,
      confirmLabel: '确认代确认',
      action: async () => {
        await requestJson(
          '/api/orders/' + encodeURIComponent(order.id) + '/proxy-confirm',
          options,
          {
            method: 'POST',
          },
        );
        await reloadOrders();
        toast('代确认完成，事件已留痕。');
        await showOrderTrace(
          order.id,
          '代确认完成：PROXY_CONFIRM 事件已留痕，订单进入待卖家确认。',
        );
      },
    });
  }

  function openForceSettle(order) {
    const topUpFen = order.flags?.topUpPendingFen ?? 0;
    const body = element('div', undefined, 'ops-dialog-body');
    body.append(
      notice('按买家已确认的结算量强制结算，账务与卖家最终确认完全一致，只扣一次款。', 'info'),
      stalledSummary(order),
    );
    const capToggle = element('input');
    capToggle.type = 'checkbox';
    capToggle.name = 'cap';
    const capLabel = element('label', undefined, 'ops-cap-option');
    capLabel.append(
      capToggle,
      element(
        'span',
        '封顶结算（mode=CAP）：按冻结额扣款，放弃超额 ' + yuanLabel(topUpFen) + ' 元并留痕。',
      ),
    );
    if (topUpFen > 0) {
      body.append(
        notice(
          '本单结算金额超出冻结 ' +
            yuanLabel(topUpFen) +
            ' 元；代确认单无补差授权，常规强制结算将被拒绝，可勾选封顶。',
          'warning',
        ),
        capLabel,
      );
    }
    confirmAction({
      title: '强制结算 · ' + order.orderNo,
      message: body,
      confirmLabel: '确认强制结算',
      danger: true,
      action: async () => {
        await requestJson(
          '/api/orders/' + encodeURIComponent(order.id) + '/force-settle',
          options,
          {
            method: 'POST',
            body: capToggle.checked ? { mode: 'CAP' } : undefined,
          },
        );
        await reloadOrders();
        toast('强制结算完成，事件已留痕。');
        await showOrderTrace(
          order.id,
          capToggle.checked
            ? '封顶强制结算完成：FORCE_SETTLE 事件留痕，放弃超额已记录。'
            : '强制结算完成：FORCE_SETTLE 事件留痕，账务与正常路径一致。',
        );
      },
    });
  }

  async function reloadStalled() {
    const { orders: stalled } = await requestJson('/api/stalled-orders', options);
    stalledTable.update(
      stalled.map((order) => {
        const actions = element('span', undefined, 'seller-actions');
        if (order.actions.proxyConfirm) {
          const proxy = button('代确认', 'button', 'button compact');
          proxy.setAttribute('aria-label', '代确认订单 ' + order.orderNo);
          proxy.addEventListener('click', () => openProxyConfirm(order));
          actions.append(proxy);
        }
        if (order.actions.forceSettle) {
          const force = button('强制结算', 'button', 'button compact danger');
          force.setAttribute('aria-label', '强制结算订单 ' + order.orderNo);
          force.addEventListener('click', () => openForceSettle(order));
          actions.append(force);
        }
        const trace = button('详情', 'button', 'button compact');
        trace.setAttribute('aria-label', '查看订单 ' + order.orderNo + ' 事件留痕');
        bindAction(trace, '读取中…', () => showOrderTrace(order.id), stalledError);
        actions.append(trace);
        return {
          no: order.orderNo,
          buyer: order.buyerName,
          seller: order.sellerName,
          state: orderBadge(order.status),
          since: dateLabel(order.stalledSince),
          stalled: stalledLabel(order.stalledMs),
          flags: flagsCell(order.flags),
          action: actions,
        };
      }),
    );
  }

  async function reloadOrders() {
    orders = (await requestJson('/api/orders', options)).orders;
    refreshOrderOptions();
    reloadDisputeRows();
    await reloadStalled();
  }

  for (const card of [queryCard, disputeCard, stalledCard]) card.classList.add('lv-lift');
  root.append(queryCard, disputeCard, stalledCard);
  entrance([queryCard, disputeCard, stalledCard], { stagger: 80, delay: 60 });
  try {
    await reloadOrders();
  } catch (problem) {
    const retry = button('重试读取订单', 'button');
    retry.addEventListener('click', () => {
      stalledError.textContent = '';
      reloadOrders().catch((again) => showFormError(stalledError, again));
    });
    root.append(notice(problem.message, 'error'), retry);
  }
  return [root];
}
