// Product UI building blocks shared by the seller and ops console trading pages.
import { element } from '../ui.js';
import { icon } from '../icons.js';
import {
  formatDateTime,
  orderStatusLabel,
  orderStatusTone,
  PICKUP_LABELS,
  QUOTE_STATUS_META,
  REPORT_STATUS_META,
  LEDGER_TYPE_META,
  DEPOSIT_STATUS_META,
  tradeBlob,
  errorMessage,
} from '../trading-common.js';

export function badge(label, tone = 'muted', { plain = false } = {}) {
  return element('span', label, 'trade-badge tone-' + tone + (plain ? ' plain' : ''));
}

export function metaBadge(meta) {
  return badge(meta?.label ?? '状态待核对', meta?.tone ?? 'muted');
}

export function orderBadge(order) {
  return badge(orderStatusLabel(order?.status, order?.closeReason), orderStatusTone(order?.status));
}

export function pickupBadge(pickupType) {
  return badge(
    PICKUP_LABELS[pickupType] ?? '提货方式待核对',
    pickupType === 'SELF_PICKUP' ? 'info' : 'muted',
    { plain: true },
  );
}

export function quoteBadge(status) {
  return metaBadge(QUOTE_STATUS_META[status]);
}

export function reportBadge(status) {
  return metaBadge(REPORT_STATUS_META[status]);
}

export function ledgerBadge(type) {
  return metaBadge(LEDGER_TYPE_META[type]);
}

export function depositBadge(status) {
  return metaBadge(DEPOSIT_STATUS_META[status]);
}

export function notice(kind = 'info', message = '') {
  const node = element('div', message, 'trade-message');
  node.dataset.kind = kind;
  node.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  return node;
}

export function setNotice(node, kind, message) {
  if (!node) return;
  node.dataset.kind = kind;
  node.textContent = message ?? '';
  node.hidden = !message;
}

export function card({ title, subtitle, icon: iconName, actions = [], className = '' } = {}) {
  const section = element('section', undefined, 'trade-card ' + className);
  if (title || actions.length) {
    const head = element('header', undefined, 'trade-card-head');
    const headingWrap = element('div');
    const heading = element('div', undefined, 'trade-card-heading');
    if (iconName) heading.append(icon(iconName, 20));
    heading.append(element('h2', title ?? ''));
    headingWrap.append(heading);
    if (subtitle) headingWrap.append(element('p', subtitle, 'trade-card-sub'));
    head.append(headingWrap);
    const actionBar = element('div', undefined, 'trade-card-actions');
    for (const action of actions) if (action) actionBar.append(action);
    if (actions.length) head.append(actionBar);
    section.append(head);
  }
  const body = element('div');
  body.style.display = 'grid';
  body.style.gap = '14px';
  section.append(body);
  return { node: section, body };
}

export function stat({ label, value, hint, accent = false }) {
  const node = element('div', undefined, 'trade-stat' + (accent ? ' accent' : ''));
  node.append(element('span', label, 'trade-stat-label'));
  const valueNode = element('strong', value ?? '—', 'trade-stat-value');
  node.append(valueNode);
  if (hint) node.append(element('span', hint, 'trade-stat-hint'));
  return node;
}

export function kv(rows) {
  const list = element('dl', undefined, 'trade-kv');
  for (const [label, value, className] of rows) {
    const item = element('div');
    item.append(element('dt', label));
    const dd = element('dd', undefined, className);
    if (value instanceof Node) dd.append(value);
    else dd.textContent = value ?? '—';
    item.append(dd);
    list.append(item);
  }
  return list;
}

export function priceBreakdown(items) {
  const list = element('dl', undefined, 'trade-price');
  for (const { label, value, highlight = false } of items) {
    const item = element('div', undefined, highlight ? 'highlight' : '');
    item.append(element('dt', label));
    const dd = element('dd');
    if (value instanceof Node) dd.append(value);
    else dd.textContent = value ?? '—';
    item.append(dd);
    list.append(item);
  }
  return list;
}

export function timeline(items, { emptyText = '暂无进度记录' } = {}) {
  if (!items.length) return element('p', emptyText, 'trade-small');
  const list = element('ol', undefined, 'trade-timeline');
  for (const item of items) {
    const li = element('li', undefined, item.state ?? '');
    const body = element('div');
    body.append(element('div', item.label, 'trade-timeline-title'));
    if (item.time) body.append(element('div', formatDateTime(item.time), 'trade-timeline-time'));
    if (item.desc) body.append(element('div', item.desc, 'trade-timeline-desc'));
    li.append(body);
    list.append(li);
  }
  return list;
}

export function stepper(steps) {
  const list = element('ol', undefined, 'trade-stepper');
  for (const step of steps) {
    const li = element('li', undefined, step.state ?? '');
    li.append(element('strong', step.label), element('span', step.detail ?? ''));
    list.append(li);
  }
  return list;
}

export function field(label, control, { hint, full = false } = {}) {
  const wrapper = element('label', undefined, 'trade-field' + (full ? ' full' : ''));
  wrapper.append(element('span', label, 'trade-field-label'), control);
  if (hint) wrapper.append(element('small', hint));
  return wrapper;
}

export function input({
  type = 'text',
  value = '',
  placeholder = '',
  name,
  required,
  min,
  max,
  step,
  maxlength,
}) {
  const control = element('input');
  control.type = type;
  if (name) control.name = name;
  if (value !== undefined && value !== null) control.value = String(value);
  if (placeholder) control.placeholder = placeholder;
  if (required) control.required = true;
  if (min !== undefined) control.min = String(min);
  if (max !== undefined) control.max = String(max);
  if (step !== undefined) control.step = String(step);
  if (maxlength) control.maxLength = maxlength;
  return control;
}

export function textarea({ value = '', placeholder = '', name, rows = 3, maxlength }) {
  const control = element('textarea');
  if (name) control.name = name;
  control.rows = rows;
  if (placeholder) control.placeholder = placeholder;
  control.value = value ?? '';
  if (maxlength) control.maxLength = maxlength;
  return control;
}

export function select({ options = [], value = '', name, placeholder, disabled = false }) {
  const control = element('select');
  if (name) control.name = name;
  if (placeholder) {
    const option = new Option(placeholder, '', true, true);
    option.disabled = true;
    control.add(option);
  }
  for (const option of options) {
    const { label, value: optionValue } = Array.isArray(option)
      ? { label: option[0], value: option[1] }
      : option;
    control.add(new Option(label, optionValue));
  }
  if (value !== undefined && value !== null && value !== '') control.value = String(value);
  control.disabled = disabled;
  return control;
}

export function actionButton(
  label,
  { kind = '', type = 'button', iconName, onClick, disabled = false, title } = {},
) {
  const control = element('button', label, 'button' + (kind ? ' ' + kind : ''));
  control.type = type;
  if (iconName) control.prepend(icon(iconName, 16));
  if (disabled) control.disabled = true;
  if (title) control.title = title;
  if (onClick) control.addEventListener('click', onClick);
  return control;
}

export async function withBusy(control, task, busyLabel = '处理中…') {
  const original = control.textContent;
  control.disabled = true;
  control.dataset.busy = 'true';
  if (busyLabel) control.textContent = busyLabel;
  try {
    return await task();
  } finally {
    control.disabled = false;
    delete control.dataset.busy;
    control.textContent = original;
  }
}

export function loadingBlock(text = '正在读取交易数据…') {
  return element('div', text, 'trade-loading');
}

export function emptyBlock(title, description) {
  const node = element('div', undefined, 'trade-empty');
  node.append(element('strong', title));
  if (description) node.append(element('span', description));
  return node;
}

export function errorBlock(error, onRetry) {
  const node = element('div', undefined, 'trade-empty');
  node.setAttribute('role', 'alert');
  node.append(
    element('strong', '暂时无法读取'),
    element('span', errorMessage(error) || '请稍后重试。'),
  );
  if (onRetry)
    node.append(
      actionButton('重新加载', { kind: 'primary', iconName: 'refresh', onClick: onRetry }),
    );
  return node;
}

export function imagePlaceholder(text = '图片不可用') {
  const node = element('div', undefined, 'trade-photo-fallback');
  node.append(element('span', text));
  return node;
}

export function authorizedImage(role, attachment, { alt = '凭证照片', signal } = {}) {
  const figure = element('figure', undefined, 'trade-photo');
  figure.style.margin = '0';
  if (!attachment?.url) {
    figure.append(imagePlaceholder('无照片'));
    return figure;
  }
  let objectUrl;
  let disposed = false;
  const cleanup = () => {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = undefined;
  };
  const load = async () => {
    figure.replaceChildren(loadingBlock('读取图片…'));
    try {
      const blob = await tradeBlob(role, attachment.url, signal);
      if (disposed) return;
      cleanup();
      objectUrl = URL.createObjectURL(blob);
      const img = element('img');
      img.src = objectUrl;
      img.alt = alt;
      img.loading = 'lazy';
      img.addEventListener('error', () => showFailure('图片加载失败，点此重试'));
      figure.replaceChildren(img);
    } catch (error) {
      if (error?.name === 'AbortError' || disposed) return;
      showFailure('图片读取失败，点此重试');
    }
  };
  const showFailure = (message) => {
    cleanup();
    const fallback = imagePlaceholder(message);
    const retry = element('button', '重试');
    retry.type = 'button';
    retry.addEventListener('click', load);
    fallback.append(retry);
    figure.replaceChildren(fallback);
  };
  load();
  // Provide callers a way to release object URLs when a page re-renders.
  figure.dispose = () => {
    disposed = true;
    cleanup();
  };
  return figure;
}

// Opens a modal form and resolves with field values, or null when cancelled.
export function confirmDialog({
  title,
  description = '',
  confirmLabel = '确认',
  cancelLabel = '取消',
  danger = false,
  fields = [],
  validate,
}) {
  return new Promise((resolve) => {
    const dialog = element('dialog', undefined, 'trade-dialog');
    const form = element('form');
    form.method = 'dialog';
    const header = element('header');
    header.append(element('h2', title));
    const body = element('div', undefined, 'trade-dialog-body');
    if (description) body.append(element('p', description, 'trade-small'));
    const controls = new Map();
    for (const config of fields) {
      const control =
        config.type === 'textarea'
          ? textarea({
              name: config.name,
              rows: config.rows ?? 3,
              placeholder: config.placeholder,
              maxlength: config.maxlength,
              value: config.value ?? '',
            })
          : config.type === 'select'
            ? select({
                name: config.name,
                options: config.options ?? [],
                placeholder: config.placeholder,
                value: config.value ?? '',
              })
            : input({
                name: config.name,
                type: config.type ?? 'text',
                placeholder: config.placeholder,
                value: config.value ?? '',
                min: config.min,
                step: config.step,
                maxlength: config.maxlength,
              });
      controls.set(config.name, { control, config });
      body.append(field(config.label, control, { hint: config.hint, full: true }));
    }
    const message = notice('error', '');
    message.hidden = true;
    body.append(message);
    const footer = element('footer');
    const cancel = actionButton(cancelLabel);
    const confirm = actionButton(confirmLabel, {
      kind: danger ? 'primary danger-button' : 'primary',
      type: 'submit',
      iconName: 'check',
    });
    if (danger) {
      confirm.style.background = 'var(--color-danger)';
      confirm.style.borderColor = 'var(--color-danger)';
    }
    footer.append(cancel, confirm);
    form.append(header, body, footer);
    dialog.append(form);
    document.body.append(dialog);

    let result = null;
    const close = (value) => {
      result = value;
      dialog.close();
    };
    cancel.addEventListener('click', () => close(null));
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      close(null);
    });
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const values = {};
      for (const [name, { control }] of controls) values[name] = control.value;
      try {
        const messageText = validate?.(values);
        if (messageText) throw new Error(messageText);
      } catch (error) {
        message.textContent = error.message;
        message.dataset.kind = 'error';
        message.hidden = false;
        return;
      }
      close(values);
    });
    dialog.addEventListener('close', () => {
      dialog.remove();
      resolve(result);
    });
    dialog.showModal();
    const first = [...controls.values()][0]?.control;
    first?.focus();
  });
}

export function confirmAction({ title, description, confirmLabel, fields = [], validate }) {
  return confirmDialog({ title, description, confirmLabel, fields, validate, danger: true });
}
