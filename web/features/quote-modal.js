import { button, choice, element, formField, setFieldError } from '../ui.js';
import { icon } from '../icons.js';

const MAX_EX_FACTORY_FEN_PER_TON = 100_000_000;

function parseYuanToFen(raw) {
  const text = String(raw ?? '').trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(text)) return null;
  const [yuanPart, fenPart = ''] = text.split('.');
  const fen = BigInt(yuanPart) * 100n + BigInt(fenPart.padEnd(2, '0'));
  if (fen <= 0n || fen > BigInt(MAX_EX_FACTORY_FEN_PER_TON)) return null;
  return Number(fen);
}

function nextIdempotencyKey() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return 'q-' + Date.now() + '-' + Math.random().toString(16).slice(2);
}

function defaultValidUntilInput() {
  const target = new Date(Date.now() + 24 * 60 * 60 * 1000);
  target.setSeconds(0, 0);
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

function openQuoteModal(sourceSites, requestOptions, { onPublished } = {}) {
  const enabledSites = Array.isArray(sourceSites)
    ? sourceSites.filter((site) => site.status !== 'DISABLED')
    : [];

  const modal = element('dialog', undefined, 'catalog-dialog quote-dialog');
  modal.setAttribute('aria-labelledby', 'quote-dialog-title');

  const header = element('header');
  const title = element('h2', '发布报价');
  title.id = 'quote-dialog-title';
  title.prepend(icon('tag', 21));
  const close = button('', 'button', 'catalog-close');
  close.setAttribute('aria-label', '关闭');
  close.append(icon('close'));
  header.append(title, close);

  modal.addEventListener('close', () => modal.remove(), { once: true });

  if (!enabledSites.length) {
    const body = element('div', undefined, 'form-grid');
    body.append(
      element(
        'p',
        '当前没有已启用的货源地，请先前往「货源地」启用或新增货源地后再发布报价。',
        'catalog-notice full-field',
      ),
    );
    const footer = element('footer');
    const done = button('关闭');
    footer.append(done);
    for (const control of [close, done]) control.addEventListener('click', () => modal.close());
    modal.addEventListener('click', (event) => {
      if (event.target === modal) modal.close();
    });
    modal.append(header, body, footer);
    document.body.append(modal);
    modal.showModal();
    done.focus();
    return;
  }

  const form = element('form');
  form.noValidate = true;

  const siteSelect = choice(
    enabledSites.map((site) => ({
      value: site.id,
      label: site.name + '（' + site.code + '）',
    })),
    '请选择已启用货源地',
    'sourceSiteId',
  );
  siteSelect.value = enabledSites[0].id;

  const priceInput = element('input');
  priceInput.type = 'text';
  priceInput.inputMode = 'decimal';
  priceInput.name = 'exFactoryYuan';
  priceInput.placeholder = '例如 4800 或 4800.50';
  priceInput.required = true;
  priceInput.autocomplete = 'off';

  const expiryInput = element('input');
  expiryInput.type = 'datetime-local';
  expiryInput.name = 'validUntil';
  expiryInput.value = defaultValidUntilInput();
  expiryInput.required = true;

  const siteField = formField('货源地（仅已启用）', siteSelect);
  siteField.classList.add('full-field');

  const panel = element('div', undefined, 'form-grid');
  panel.append(
    siteField,
    formField('出厂价（元/吨）', priceInput),
    formField('有效期至', expiryInput),
    element(
      'p',
      '同货源重发将自动替代原有有效报价，有效期不能晚于生效合同到期日。',
      'form-hint full-field',
    ),
  );

  const result = element('p', undefined, 'form-result');
  result.setAttribute('role', 'status');

  const actions = element('footer');
  const cancelButton = button('取消');
  const submitButton = button('发布报价', 'submit', 'button primary');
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

  for (const control of [siteSelect, priceInput, expiryInput]) {
    control.addEventListener('input', () => {
      draftKey = nextIdempotencyKey();
      setFieldError(control);
    });
    control.addEventListener('change', () => {
      draftKey = nextIdempotencyKey();
      setFieldError(control);
    });
  }

  function setResult(kind, message) {
    result.dataset.kind = kind;
    result.textContent = message;
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submitting) return;

    for (const field of [siteSelect, priceInput, expiryInput]) {
      setFieldError(field);
    }

    const sourceSiteId = siteSelect.value.trim();
    if (!sourceSiteId || !enabledSites.some((site) => site.id === sourceSiteId)) {
      setFieldError(siteSelect, '请选择一个已启用货源地。');
      setResult('error', '请选择一个已启用货源地。');
      siteSelect.focus();
      return;
    }

    const exFactoryFenPerTon = parseYuanToFen(priceInput.value);
    if (exFactoryFenPerTon === null) {
      setFieldError(priceInput, '出厂价请填写大于 0 且最多两位小数的金额（元/吨）。');
      setResult('error', '出厂价请填写大于 0 且最多两位小数的金额（元/吨）。');
      priceInput.focus();
      return;
    }

    const expiryTime = Date.parse(expiryInput.value);
    if (!expiryInput.value || !Number.isFinite(expiryTime) || expiryTime <= Date.now()) {
      setFieldError(expiryInput, '有效期截止时间必须晚于当前时间。');
      setResult('error', '有效期截止时间必须晚于当前时间。');
      expiryInput.focus();
      return;
    }

    submitting = true;
    submitButton.disabled = true;
    cancelButton.disabled = true;
    close.disabled = true;
    submitButton.textContent = '正在发布…';
    delete result.dataset.kind;
    result.textContent = '';

    try {
      const response = await fetch('/api/quotes', {
        method: 'POST',
        headers: {
          ...requestOptions?.headers,
          'Content-Type': 'application/json',
          'Idempotency-Key': draftKey,
        },
        body: JSON.stringify({
          sourceSiteId,
          exFactoryFenPerTon,
          validUntil: new Date(expiryTime).toISOString(),
        }),
        signal: requestOptions?.signal,
      });
      const payload = await response.json().catch(() => null);
      if (requestOptions?.signal?.aborted) return;
      if (!response.ok) {
        throw new Error(payload?.error?.message || '发布报价失败，请核对输入后重试。');
      }

      draftKey = nextIdempotencyKey();
      modal.close();
      await onPublished?.(payload);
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
      submitButton.textContent = '发布报价';
    }
  });

  document.body.append(modal);
  modal.showModal();
  priceInput.focus();
}

export function quoteEditorButton(sourceSites, requestOptions, { onPublished } = {}) {
  const control = button('发布报价', 'button', 'button primary compact catalog-action');
  control.prepend(icon('plus', 17));
  control.addEventListener('click', () =>
    openQuoteModal(sourceSites, requestOptions, { onPublished }),
  );
  return control;
}
