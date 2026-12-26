import {
  button,
  canAutofocus,
  element,
  formField,
  formatYuan,
  setFieldError,
  settlementBasisLabel,
} from '../ui.js';
import { icon } from '../icons.js';
import { dateLabel, moneyLabel } from './location-display.js';
import {
  formatTonsDiff,
  formatTonsHundredths,
  orderStatusBadge,
  parseTonsToHundredths,
} from './order-shared.js';

function hasControlChar(text, allowNewline = false) {
  for (const ch of text) {
    const code = ch.codePointAt(0);
    if (allowNewline && (code === 0x0a || code === 0x0d)) continue;
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function resolveTonsHundredths(tons, hundredths) {
  if (Number.isSafeInteger(hundredths) && hundredths > 0) return hundredths;
  return parseTonsToHundredths(tons);
}

function estimateSettlementFen(deliveredFenPerTon, tonsHundredths) {
  if (
    !Number.isSafeInteger(deliveredFenPerTon) ||
    deliveredFenPerTon <= 0 ||
    !Number.isSafeInteger(tonsHundredths) ||
    tonsHundredths <= 0
  ) {
    return null;
  }
  const fenBigInt = (BigInt(deliveredFenPerTon) * BigInt(tonsHundredths) + 50n) / 100n;
  const fen = Number(fenBigInt);
  if (!Number.isSafeInteger(fen) || BigInt(fen) !== fenBigInt || fen <= 0) return null;
  return fen;
}

function settlementBasisRuleText(basis) {
  if (basis === 'LOADED_WEIGHT') return '按装结算取装货净重';
  if (basis === 'UNLOADED_WEIGHT') return '按卸结算取卸货净重';
  return '合同未约定结算口径';
}

function createSummaryCard(items) {
  const card = element('dl', undefined, 'fulfill-summary-card full-field');

  for (const { label, value, spanFull = false, emphasize = false } of items) {
    const item = element('div', undefined, 'fulfill-metric');
    if (spanFull) item.classList.add('fulfill-metric-wide');
    const dt = element('dt', label);
    const dd = element('dd');
    if (emphasize) dd.classList.add('fulfill-metric-emphasis');
    if (value instanceof Node) dd.append(value);
    else dd.textContent = value ?? '—';
    item.append(dt, dd);
    card.append(item);
  }
  return card;
}

function createPreviewMetric(label, { emphasize = false } = {}) {
  const item = element('div', undefined, 'fulfill-metric');
  const dt = element('dt', label);
  const dd = element('dd', '—');
  if (emphasize) dd.classList.add('fulfill-metric-emphasis');
  item.append(dt, dd);
  return { item, dd };
}

function createDetailSection(headingText, rows) {
  const section = element('section', undefined, 'fulfill-detail-section');
  const heading = element('h3', headingText, 'fulfill-detail-heading');

  const list = element('dl', undefined, 'detail-fields');
  for (const [label, value] of rows) {
    const row = element('div', undefined, 'detail-field');
    const content = element('dd');
    if (value instanceof Node) content.append(value);
    else content.textContent = value ?? '—';
    row.append(element('dt', label), content);
    list.append(row);
  }
  section.append(heading, list);
  return section;
}

export function openFulfillModal(order, requestOptions, { mode = 'create', onSubmitted } = {}) {
  const isEdit = mode === 'edit';
  const submitLabel = isEdit ? '保存修改' : '提交装卸凭证';
  const submittingLabel = isEdit ? '正在保存…' : '正在提交…';

  const modal = element('dialog', undefined, 'catalog-dialog fulfill-dialog');
  modal.setAttribute('aria-labelledby', 'fulfill-dialog-title');

  const header = element('header');
  const title = element('h2', isEdit ? '修改装卸凭证' : '提交装卸凭证');
  title.id = 'fulfill-dialog-title';
  title.prepend(icon('truck', 21));
  const close = button('', 'button', 'catalog-close');
  close.setAttribute('aria-label', '关闭');
  close.append(icon('close'));
  header.append(title, close);

  modal.addEventListener('close', () => modal.remove(), { once: true });

  const form = element('form');
  form.noValidate = true;

  const routeText = `${order.sourceSiteName || '—'} → ${order.deliveryAddressName || '—'}`;
  const basisLabel = settlementBasisLabel(order.settlementBasis);
  const summaryCard = createSummaryCard([
    { label: '订单号', value: order.orderNo || '—' },
    { label: '合同结算口径', value: basisLabel, emphasize: true },
    { label: '配送线路', value: routeText, spanFull: true },
    {
      label: '计划采购吨数',
      value: order.plannedTons == null ? '—' : `${order.plannedTons} 吨`,
    },
    {
      label: '锁定到站价',
      value: `${moneyLabel(order.deliveredFenPerTon)} 元/吨`,
    },
  ]);

  const loadedInput = element('input');
  loadedInput.type = 'text';
  loadedInput.inputMode = 'decimal';
  loadedInput.name = 'loadedTons';
  loadedInput.placeholder = '如 20 或 19.95';
  loadedInput.autocomplete = 'off';
  loadedInput.required = true;
  if (order.loadedTons != null) loadedInput.value = String(order.loadedTons);
  else if (order.plannedTons != null) loadedInput.value = String(order.plannedTons);

  const unloadedInput = element('input');
  unloadedInput.type = 'text';
  unloadedInput.inputMode = 'decimal';
  unloadedInput.name = 'unloadedTons';
  unloadedInput.placeholder = '如 19.90';
  unloadedInput.autocomplete = 'off';
  unloadedInput.required = true;
  if (order.unloadedTons != null) unloadedInput.value = String(order.unloadedTons);

  const loadingVoucherInput = element('input');
  loadingVoucherInput.type = 'text';
  loadingVoucherInput.name = 'loadingVoucherNo';
  loadingVoucherInput.placeholder = '如 LD-20261226-01';
  loadingVoucherInput.maxLength = 64;
  loadingVoucherInput.autocomplete = 'off';
  loadingVoucherInput.required = true;
  loadingVoucherInput.value = order.loadingVoucherNo ?? '';

  const unloadingVoucherInput = element('input');
  unloadingVoucherInput.type = 'text';
  unloadingVoucherInput.name = 'unloadingVoucherNo';
  unloadingVoucherInput.placeholder = '如 UL-20261226-01';
  unloadingVoucherInput.maxLength = 64;
  unloadingVoucherInput.autocomplete = 'off';
  unloadingVoucherInput.required = true;
  unloadingVoucherInput.value = order.unloadingVoucherNo ?? '';

  const vehiclePlateInput = element('input');
  vehiclePlateInput.type = 'text';
  vehiclePlateInput.name = 'vehiclePlate';
  vehiclePlateInput.placeholder = '如 冀A·88888';
  vehiclePlateInput.maxLength = 32;
  vehiclePlateInput.autocomplete = 'off';
  vehiclePlateInput.value = order.vehiclePlate ?? '';

  const sealNoInput = element('input');
  sealNoInput.type = 'text';
  sealNoInput.name = 'sealNo';
  sealNoInput.placeholder = '如 SF-20261226-01';
  sealNoInput.maxLength = 64;
  sealNoInput.autocomplete = 'off';
  sealNoInput.value = order.sealNo ?? '';

  const noteInput = element('textarea');
  noteInput.name = 'fulfillmentNote';
  noteInput.rows = 2;
  noteInput.maxLength = 200;
  noteInput.placeholder = '可补充装卸现场异常或交接说明（最多 200 字）';
  noteInput.value = order.fulfillmentNote ?? '';
  const noteField = formField('履约备注（选填）', noteInput);
  noteField.classList.add('full-field');

  const previewBox = element('section', undefined, 'fulfill-preview-box full-field');
  previewBox.setAttribute('aria-label', '实时结算试算');

  const previewHeading = element('div', undefined, 'fulfill-preview-heading');
  const previewTitle = element('strong', '结算口径实时试算');
  const previewBasisTag = element(
    'span',
    `${basisLabel}（${settlementBasisRuleText(order.settlementBasis)}）`,
    'fulfill-preview-basis',
  );
  previewHeading.append(previewTitle, previewBasisTag);

  const previewGrid = element('dl', undefined, 'fulfill-preview-grid');

  const diffMetric = createPreviewMetric('装卸吨差（卸货 − 装货）');
  const settlementTonsMetric = createPreviewMetric('本单结算量');
  const settlementFenMetric = createPreviewMetric('预计结算货款（元）', { emphasize: true });
  const frozenFenMetric = createPreviewMetric('原冻结预计货款（元）');
  frozenFenMetric.dd.textContent =
    order.frozenFen != null ? `${formatYuan(order.frozenFen)} 元` : '—';

  previewGrid.append(
    diffMetric.item,
    settlementTonsMetric.item,
    settlementFenMetric.item,
    frozenFenMetric.item,
  );
  previewBox.append(previewHeading, previewGrid);

  const freezeNotice = element(
    'p',
    isEdit
      ? '买家尚未确认前可更正装卸净重与凭证，保存后按合同口径重算预计结算货款，资金仍保持冻结。'
      : '提交后订单进入「待买家确认」，当前冻结金额暂不扣款解冻，待买卖双方交割确认后统一结算。',
    'catalog-notice fulfill-note full-field',
  );

  const panel = element('div', undefined, 'form-grid');
  panel.append(
    summaryCard,
    formField('实际装货净重（吨）', loadedInput),
    formField('实际卸货净重（吨）', unloadedInput),
    formField('装货磅单凭证号', loadingVoucherInput),
    formField('卸货磅单凭证号', unloadingVoucherInput),
    formField('车牌号（选填）', vehiclePlateInput),
    formField('铅封号（选填）', sealNoInput),
    noteField,
    previewBox,
    freezeNotice,
  );

  const result = element('p', undefined, 'form-result');
  result.setAttribute('role', 'status');

  const actions = element('footer');
  const cancelButton = button('取消');
  const submitButton = button(submitLabel, 'submit', 'button primary');
  actions.append(cancelButton, submitButton);

  form.append(panel, result, actions);
  modal.append(header, form);

  function updatePreview() {
    const loadedHundredths = parseTonsToHundredths(loadedInput.value);
    const unloadedHundredths = parseTonsToHundredths(unloadedInput.value);

    if (loadedHundredths !== null && unloadedHundredths !== null) {
      diffMetric.dd.textContent = formatTonsDiff(loadedHundredths, unloadedHundredths);
    } else {
      diffMetric.dd.textContent = '待输入装卸净重';
    }

    let settlementHundredths = null;
    if (order.settlementBasis === 'LOADED_WEIGHT') {
      settlementHundredths = loadedHundredths;
      settlementTonsMetric.dd.textContent =
        loadedHundredths !== null
          ? `${formatTonsHundredths(loadedHundredths)}（按装结算）`
          : '待输入装货净重';
    } else if (order.settlementBasis === 'UNLOADED_WEIGHT') {
      settlementHundredths = unloadedHundredths;
      settlementTonsMetric.dd.textContent =
        unloadedHundredths !== null
          ? `${formatTonsHundredths(unloadedHundredths)}（按卸结算）`
          : '待输入卸货净重';
    } else {
      settlementTonsMetric.dd.textContent = '合同未约定结算口径';
    }

    const estimatedFen = estimateSettlementFen(order.deliveredFenPerTon, settlementHundredths);
    settlementFenMetric.dd.textContent =
      estimatedFen !== null ? `${formatYuan(estimatedFen)} 元` : '—';
  }

  updatePreview();

  const inputs = [
    loadedInput,
    unloadedInput,
    loadingVoucherInput,
    unloadingVoucherInput,
    vehiclePlateInput,
    sealNoInput,
    noteInput,
  ];
  for (const field of inputs) {
    field.addEventListener('input', () => {
      setFieldError(field);
      if (field === loadedInput || field === unloadedInput) updatePreview();
    });
  }

  let submitting = false;

  for (const control of [cancelButton, close]) {
    control.addEventListener('click', () => {
      if (!submitting) modal.close();
    });
  }
  modal.addEventListener('click', (event) => {
    if (event.target === modal && !submitting) modal.close();
  });
  modal.addEventListener('cancel', (event) => {
    if (submitting) event.preventDefault();
  });

  function setResult(kind, message) {
    result.dataset.kind = kind;
    result.textContent = message;
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submitting) return;

    for (const field of inputs) setFieldError(field);

    const errors = [];
    const loadedHundredths = parseTonsToHundredths(loadedInput.value);
    if (loadedHundredths === null) {
      errors.push({
        field: loadedInput,
        message: '实际装货净重请填写 0.1 至 500 吨之间、最多两位小数的正数。',
      });
    }

    const unloadedHundredths = parseTonsToHundredths(unloadedInput.value);
    if (unloadedHundredths === null) {
      errors.push({
        field: unloadedInput,
        message: '实际卸货净重请填写 0.1 至 500 吨之间、最多两位小数的正数。',
      });
    }

    const loadingVoucherNo = loadingVoucherInput.value.trim();
    if (!loadingVoucherNo || loadingVoucherNo.length > 64 || hasControlChar(loadingVoucherNo)) {
      errors.push({
        field: loadingVoucherInput,
        message: '请填写有效的装货磅单凭证号（1 至 64 个字符）。',
      });
    }

    const unloadingVoucherNo = unloadingVoucherInput.value.trim();
    if (
      !unloadingVoucherNo ||
      unloadingVoucherNo.length > 64 ||
      hasControlChar(unloadingVoucherNo)
    ) {
      errors.push({
        field: unloadingVoucherInput,
        message: '请填写有效的卸货磅单凭证号（1 至 64 个字符）。',
      });
    }

    const vehiclePlate = vehiclePlateInput.value.trim();
    if (vehiclePlate.length > 32 || hasControlChar(vehiclePlate)) {
      errors.push({
        field: vehiclePlateInput,
        message: '车牌号最多填写 32 个有效字符。',
      });
    }

    const sealNo = sealNoInput.value.trim();
    if (sealNo.length > 64 || hasControlChar(sealNo)) {
      errors.push({
        field: sealNoInput,
        message: '铅封号最多填写 64 个有效字符。',
      });
    }

    const fulfillmentNote = noteInput.value.trim();
    if (fulfillmentNote.length > 200 || hasControlChar(fulfillmentNote, true)) {
      errors.push({
        field: noteInput,
        message: '履约备注最多填写 200 个有效字符。',
      });
    }

    if (errors.length) {
      for (const item of errors) setFieldError(item.field, item.message);
      setResult('error', errors[0].message);
      errors[0].field.focus();
      return;
    }

    submitting = true;
    submitButton.disabled = true;
    cancelButton.disabled = true;
    close.disabled = true;
    submitButton.textContent = submittingLabel;
    delete result.dataset.kind;
    result.textContent = '';

    try {
      const requestBody = {
        loadedTons: loadedHundredths / 100,
        unloadedTons: unloadedHundredths / 100,
        loadingVoucherNo,
        unloadingVoucherNo,
      };
      if (isEdit || vehiclePlate) requestBody.vehiclePlate = vehiclePlate;
      if (isEdit || sealNo) requestBody.sealNo = sealNo;
      if (isEdit || fulfillmentNote) requestBody.fulfillmentNote = fulfillmentNote;

      const response = await fetch(`/api/orders/${encodeURIComponent(order.id)}/fulfill`, {
        method: isEdit ? 'PUT' : 'POST',
        headers: {
          ...requestOptions?.headers,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(requestBody),
        signal: requestOptions?.signal,
      });
      const payload = await response.json().catch(() => null);
      if (requestOptions?.signal?.aborted) return;
      if (!response.ok) {
        throw new Error(
          payload?.error?.message ||
            (isEdit
              ? '保存装卸凭证修改失败，请核对输入后重试。'
              : '提交装卸凭证失败，请核对输入后重试。'),
        );
      }

      modal.close();
      await onSubmitted?.(payload?.order ?? payload);
    } catch (error) {
      if (requestOptions?.signal?.aborted) return;
      const message =
        error instanceof TypeError ? '无法连接课堂服务，请确认服务正在运行后重试。' : error.message;
      setResult('error', message);
    } finally {
      submitting = false;
      submitButton.disabled = false;
      cancelButton.disabled = false;
      close.disabled = false;
      submitButton.textContent = submitLabel;
    }
  });

  document.body.append(modal);
  modal.showModal();
  if (canAutofocus()) (isEdit ? loadedInput : unloadedInput).focus();
}

export function openDeliveryRecordModal(order, requestOptions, onConfirmed) {
  const completed = order.status === 'COMPLETED';
  const modal = element('dialog', undefined, 'catalog-dialog delivery-record-dialog');
  modal.setAttribute('aria-labelledby', 'delivery-record-title');

  const header = element('header');
  const title = element('h2', onConfirmed ? '确认交割与结算' : '交货记录核对');
  title.id = 'delivery-record-title';
  title.prepend(icon('receipt', 21));
  const close = button('', 'button', 'catalog-close');
  close.setAttribute('aria-label', '关闭');
  close.append(icon('close'));
  header.append(title, close);

  modal.addEventListener('close', () => modal.remove(), { once: true });

  const body = element('div', undefined, 'delivery-record-body');

  const statusBadge = orderStatusBadge(order.status);

  const loadedHundredths = resolveTonsHundredths(order.loadedTons, order.loadedTonsHundredths);
  const unloadedHundredths = resolveTonsHundredths(
    order.unloadedTons,
    order.unloadedTonsHundredths,
  );
  const settlementHundredths = resolveTonsHundredths(
    order.settlementTons,
    order.settlementTonsHundredths,
  );

  const routeLine = `${order.sourceSiteName || '—'} → ${order.deliveryAddressName || '—'}`;
  const orderSection = createDetailSection('订单与履约时间线', [
    ['订单号', order.orderNo || '—'],
    ['当前状态', statusBadge],
    ['配送路线', routeLine],
    ['下单时间', dateLabel(order.createdAt)],
    ['接单时间', dateLabel(order.acceptedAt)],
    ['开始配送时间', dateLabel(order.startedAt)],
    ['提交凭证时间', dateLabel(order.fulfilledAt)],
    ...(order.buyerConfirmedAt ? [['买家确认时间', dateLabel(order.buyerConfirmedAt)]] : []),
    ...(completed ? [['卖家确认时间', dateLabel(order.sellerConfirmedAt)]] : []),
  ]);

  const deliverySection = createDetailSection('装卸重量与凭证信息', [
    ['实际装货净重', loadedHundredths !== null ? formatTonsHundredths(loadedHundredths) : '—'],
    ['实际卸货净重', unloadedHundredths !== null ? formatTonsHundredths(unloadedHundredths) : '—'],
    ['装卸吨差（卸货 − 装货）', formatTonsDiff(loadedHundredths, unloadedHundredths)],
    ['装货磅单凭证号', order.loadingVoucherNo || '—'],
    ['卸货磅单凭证号', order.unloadingVoucherNo || '—'],
    ['车牌号', order.vehiclePlate || '—'],
    ['铅封号', order.sealNo || '—'],
    ['履约备注', order.fulfillmentNote || '—'],
  ]);

  const settlementSection = createDetailSection('结算口径与金额核对', [
    [
      '合同结算口径',
      `${settlementBasisLabel(order.settlementBasis)}（${settlementBasisRuleText(order.settlementBasis)}）`,
    ],
    [
      '本单结算量',
      settlementHundredths !== null ? formatTonsHundredths(settlementHundredths) : '—',
    ],
    ['锁定到站价', moneyLabel(order.deliveredFenPerTon) + ' 元/吨'],
    [
      completed ? '已解除冻结' : onConfirmed ? '本次解除冻结' : '本单冻结金额',
      moneyLabel(completed ? order.estimatedFen : order.frozenFen) + ' 元',
    ],
    [
      completed ? '实际扣款' : onConfirmed ? '本次实扣' : '预计结算货款',
      moneyLabel(order.settlementFen) + ' 元',
    ],
  ]);

  if (onConfirmed) body.append(settlementSection, orderSection, deliverySection);
  else body.append(orderSection, deliverySection, settlementSection);

  const footer = element('footer');
  const doneButton = button(
    onConfirmed ? '取消' : '关闭',
    'button',
    onConfirmed ? 'button' : 'button primary',
  );
  footer.append(doneButton);
  modal.append(header, body);
  if (onConfirmed) {
    const key = crypto.getRandomValues(new Uint32Array(4)).join('-');
    const submit = button('确认扣款并解冻', 'button', 'button primary');
    footer.append(submit);
    const error = element('p', undefined, 'form-result');
    error.dataset.kind = 'error';
    error.setAttribute('role', 'alert');
    modal.append(error);
    modal.addEventListener('cancel', (event) => {
      if (submit.disabled) event.preventDefault();
    });
    submit.addEventListener('click', async () => {
      submit.disabled = doneButton.disabled = close.disabled = true;
      submit.textContent = '结算中…';
      error.textContent = '';
      try {
        const response = await fetch(`/api/orders/${encodeURIComponent(order.id)}/confirm`, {
          method: 'POST',
          headers: { ...requestOptions.headers, 'Idempotency-Key': key },
          signal: AbortSignal.any([requestOptions.signal, AbortSignal.timeout(10000)]),
        });
        const payload = await response.json();
        if (requestOptions.signal.aborted) return;
        if (!response.ok) {
          error.textContent = payload.error.message;
          return;
        }
        modal.close();
        await onConfirmed(payload.order);
      } catch {
        if (!requestOptions.signal.aborted)
          error.textContent = '未能读取结算结果，请重试或刷新订单核对。';
      } finally {
        submit.disabled = doneButton.disabled = close.disabled = false;
        submit.textContent = '确认扣款并解冻';
      }
    });
  } else if (!completed) {
    body.append(
      element('p', '本单货款仍冻结，双方确认后按结算量扣款。', 'catalog-notice fulfill-note'),
    );
  }

  for (const control of [close, doneButton]) {
    control.addEventListener('click', () => modal.close());
  }
  modal.addEventListener('click', (event) => {
    if (event.target === modal && !doneButton.disabled) modal.close();
  });
  const dismiss = () => modal.close();
  requestOptions.signal.addEventListener('abort', dismiss, { once: true });
  modal.addEventListener(
    'close',
    () => requestOptions.signal.removeEventListener('abort', dismiss),
    { once: true },
  );
  modal.append(footer);
  document.body.append(modal);
  modal.showModal();
  if (canAutofocus()) doneButton.focus();
}
