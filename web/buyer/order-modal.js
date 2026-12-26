import { button, canAutofocus, element, formField, formatYuan, setFieldError } from '../ui.js';
import { icon } from '../icons.js';

const MIN_PLANNED_TONS_HUNDREDTHS = 10;
const MAX_PLANNED_TONS_HUNDREDTHS = 50_000;

export function parseFormattedYuanToFen(raw) {
  if (Number.isSafeInteger(raw)) return raw;
  const text = String(raw ?? '')
    .trim()
    .replaceAll(',', '')
    .replace(/^\u2212/, '-');
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) return null;
  const sign = match[1] === '-' ? -1n : 1n;
  const fen = sign * (BigInt(match[2]) * 100n + BigInt((match[3] ?? '').padEnd(2, '0')));
  const value = Number(fen);
  return Number.isSafeInteger(value) ? value : null;
}

function parsePlannedTonsHundredths(raw) {
  const text = String(raw ?? '').trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(text)) return null;
  const [whole, fraction = ''] = text.split('.');
  const hundredths = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
  if (
    hundredths < BigInt(MIN_PLANNED_TONS_HUNDREDTHS) ||
    hundredths > BigInt(MAX_PLANNED_TONS_HUNDREDTHS)
  ) {
    return null;
  }
  return Number(hundredths);
}

function estimateFen(deliveredFenPerTon, hundredths) {
  const value = Number((BigInt(deliveredFenPerTon) * BigInt(hundredths) + 50n) / 100n);
  return Number.isSafeInteger(value) ? value : null;
}

function nextIdempotencyKey() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return 'ord-' + Date.now() + '-' + Math.random().toString(16).slice(2);
}

function defaultRequiredArrivalInput() {
  const target = new Date();
  target.setDate(target.getDate() + 1);
  target.setHours(16, 0, 0, 0);
  const pad = (value) => String(value).padStart(2, '0');
  return (
    target.getFullYear() +
    '-' +
    pad(target.getMonth() + 1) +
    '-' +
    pad(target.getDate()) +
    'T' +
    pad(target.getHours()) +
    ':' +
    pad(target.getMinutes())
  );
}

function resolveAvailableFen(account) {
  if (!account) return null;
  if (Number.isSafeInteger(account.availableFen)) return account.availableFen;
  if (typeof account.available === 'string') return parseFormattedYuanToFen(account.available);
  return null;
}

export function openOrderModal({
  quote,
  deliveryAddress,
  account,
  plannedTons = 20,
  signal,
  onOrderCreated,
}) {
  const availableFen = resolveAvailableFen(account);

  const modal = element('dialog', undefined, 'catalog-dialog order-dialog');
  modal.setAttribute('aria-labelledby', 'order-dialog-title');

  const header = element('header');
  const title = element('h2', '选价下单');
  title.id = 'order-dialog-title';
  title.prepend(icon('order', 21));
  const close = button('', 'button', 'catalog-close');
  close.setAttribute('aria-label', '关闭');
  close.append(icon('close'));
  header.append(title, close);

  const onSignalAbort = () => {
    if (modal.open) modal.close();
  };
  signal?.addEventListener('abort', onSignalAbort, { once: true });
  modal.addEventListener(
    'close',
    () => {
      signal?.removeEventListener('abort', onSignalAbort);
      modal.remove();
    },
    { once: true },
  );

  const summary = element('dl', undefined, 'order-summary-grid full-field');
  for (const [label, value] of [
    ['货源地', quote.sourceSiteName + '（' + quote.code + '）'],
    ['收货站', deliveryAddress.name],
    ['锁定到站价', formatYuan(quote.deliveredFenPerTon) + ' 元/吨'],
    ['当前可用余额', availableFen !== null ? formatYuan(availableFen) + ' 元' : '暂无账户'],
  ]) {
    const item = element('div');
    item.append(element('dt', label), element('dd', value));
    summary.append(item);
  }

  const form = element('form');
  form.noValidate = true;

  const tonsInput = element('input');
  tonsInput.type = 'text';
  tonsInput.inputMode = 'decimal';
  tonsInput.name = 'plannedTons';
  tonsInput.value = String(plannedTons || 20);
  tonsInput.placeholder = '0.1 ~ 500，最多两位小数';
  tonsInput.required = true;
  tonsInput.autocomplete = 'off';

  const arrivalInput = element('input');
  arrivalInput.type = 'datetime-local';
  arrivalInput.name = 'requiredArrivalAt';
  arrivalInput.value = defaultRequiredArrivalInput();
  arrivalInput.required = true;

  const estimateBox = element('dl', undefined, 'order-estimate-box full-field');
  const estimateRow = element('div', undefined, 'order-estimate-row order-estimate-primary');
  const estimateValue = element('dd', '');
  estimateRow.append(element('dt', '预计货款（将冻结）'), estimateValue);

  const balanceRow = element('div', undefined, 'order-estimate-row');
  const balanceValue = element('dd', '', 'order-estimate-balance');
  balanceRow.append(element('dt', '下单后预计可用余额'), balanceValue);
  estimateBox.append(estimateRow, balanceRow);

  function updateEstimate() {
    const hundredths = parsePlannedTonsHundredths(tonsInput.value);
    estimateBox.classList.remove('order-estimate-danger');
    balanceValue.classList.remove('order-estimate-danger');

    if (hundredths === null) {
      estimateValue.textContent = '请输入 0.1 ~ 500 吨';
      balanceValue.textContent =
        availableFen !== null ? formatYuan(availableFen) + ' 元' : '暂无账户';
      return;
    }

    const totalFen = estimateFen(quote.deliveredFenPerTon, hundredths);
    if (totalFen === null) {
      estimateValue.textContent = '金额超出范围';
      balanceValue.textContent = '—';
      estimateBox.classList.add('order-estimate-danger');
      balanceValue.classList.add('order-estimate-danger');
      return;
    }

    estimateValue.textContent = formatYuan(totalFen) + ' 元';
    if (availableFen === null) {
      balanceValue.textContent = '暂无可用资金账户';
      estimateBox.classList.add('order-estimate-danger');
      balanceValue.classList.add('order-estimate-danger');
    } else if (availableFen >= totalFen) {
      balanceValue.textContent = formatYuan(availableFen - totalFen) + ' 元';
    } else {
      balanceValue.textContent = '余额不足，还差 ' + formatYuan(totalFen - availableFen) + ' 元';
      estimateBox.classList.add('order-estimate-danger');
      balanceValue.classList.add('order-estimate-danger');
    }
  }
  updateEstimate();

  const panel = element('div', undefined, 'form-grid');
  panel.append(
    summary,
    formField('采购吨数（吨）', tonsInput),
    formField('要求到站时间', arrivalInput),
    estimateBox,
    element(
      'p',
      '提交后将按当前到站价锁定单价并原子冻结预计货款，生成待接单采购订单。',
      'form-hint full-field',
    ),
  );

  const result = element('p', undefined, 'form-result');
  result.setAttribute('role', 'status');

  const actions = element('footer');
  const cancelButton = button('取消');
  const submitButton = button('确认下单', 'submit', 'button primary');
  actions.append(cancelButton, submitButton);

  form.append(panel, result, actions);
  modal.append(header, form);

  let submitting = false;
  let draftKey = nextIdempotencyKey();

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

  tonsInput.addEventListener('input', () => {
    draftKey = nextIdempotencyKey();
    setFieldError(tonsInput);
    updateEstimate();
  });
  tonsInput.addEventListener('change', () => {
    draftKey = nextIdempotencyKey();
    setFieldError(tonsInput);
    updateEstimate();
  });
  arrivalInput.addEventListener('input', () => {
    draftKey = nextIdempotencyKey();
    setFieldError(arrivalInput);
  });
  arrivalInput.addEventListener('change', () => {
    draftKey = nextIdempotencyKey();
    setFieldError(arrivalInput);
  });

  function setResult(kind, message) {
    result.dataset.kind = kind;
    result.textContent = message;
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submitting) return;

    for (const field of [tonsInput, arrivalInput]) {
      setFieldError(field);
    }

    const hundredths = parsePlannedTonsHundredths(tonsInput.value);
    if (hundredths === null) {
      setFieldError(tonsInput, '采购吨数请填写 0.1 至 500 之间且最多两位小数的数值。');
      setResult('error', '采购吨数请填写 0.1 至 500 之间且最多两位小数的数值。');
      tonsInput.focus();
      return;
    }

    const arrivalMs = Date.parse(arrivalInput.value);
    if (!arrivalInput.value || !Number.isFinite(arrivalMs) || arrivalMs <= Date.now()) {
      setFieldError(arrivalInput, '要求到站时间必须晚于当前时间。');
      setResult('error', '要求到站时间必须晚于当前时间。');
      arrivalInput.focus();
      return;
    }

    submitting = true;
    submitButton.disabled = true;
    cancelButton.disabled = true;
    close.disabled = true;
    submitButton.textContent = '正在提交…';
    delete result.dataset.kind;
    result.textContent = '';

    try {
      const response = await fetch('/api/orders', {
        method: 'POST',
        mode: 'same-origin',
        redirect: 'error',
        headers: {
          Authorization: 'Bearer classroom-buyer',
          'Content-Type': 'application/json',
          'Idempotency-Key': draftKey,
        },
        body: JSON.stringify({
          quoteId: quote.id,
          deliveryAddressId: deliveryAddress.id,
          plannedTons: hundredths / 100,
          requiredArrivalAt: new Date(arrivalMs).toISOString(),
        }),
        signal,
      });
      const payload = await response.json().catch(() => null);
      if (signal?.aborted) return;
      if (!response.ok) {
        throw new Error(payload?.error?.message || '提交订单失败，请核对输入后重试。');
      }

      draftKey = nextIdempotencyKey();
      modal.close();
      await onOrderCreated?.(payload);
    } catch (error) {
      if (signal?.aborted) return;
      const message =
        error instanceof TypeError ? '无法连接课堂服务，请确认服务正在运行后重试。' : error.message;
      setResult('error', message);
    } finally {
      submitting = false;
      submitButton.disabled = false;
      cancelButton.disabled = false;
      close.disabled = false;
      submitButton.textContent = '确认下单';
    }
  });

  document.body.append(modal);
  modal.showModal();
  if (canAutofocus()) tonsInput.focus();
}
