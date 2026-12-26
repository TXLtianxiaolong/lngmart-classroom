import { icon } from './icons.js';

const wholeYuan = new Intl.NumberFormat('zh-CN');

export function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

export function formatYuan(fen) {
  if (!Number.isSafeInteger(fen)) throw new Error('课堂金额应为整数分。');
  const cents = BigInt(fen);
  const absolute = cents < 0n ? -cents : cents;
  const fraction = String(absolute % 100n).padStart(2, '0');
  return (cents < 0n ? '−' : '') + wholeYuan.format(absolute / 100n) + '.' + fraction;
}

export function settlementBasisLabel(basis) {
  if (basis === 'LOADED_WEIGHT') return '按装结算';
  if (basis === 'UNLOADED_WEIGHT') return '按卸结算';
  return basis == null || basis === '' ? '未约定' : '待核对';
}

export function stateBadge(state, successState, successLabel) {
  if (state === successState) return element('span', successLabel, 'badge positive');
  const alternatives = {
    DISABLED: '已停用',
    EXPIRED: '已到期',
    PENDING: '待审核',
    REJECTED: '已退回',
    SUSPENDED: '已暂停',
  };
  return element('span', alternatives[state] ?? '待核对', 'badge');
}

export function button(label, type = 'button', className = 'button') {
  const control = element('button', label, className);
  control.type = type;
  return control;
}

function renderRows(body, columns, rows, emptyMessage) {
  body.replaceChildren();
  if (!rows.length) {
    const empty = body.insertRow().insertCell();
    empty.colSpan = columns.length;
    empty.className = 'empty-cell';
    empty.append(element('span', undefined, 'empty-art'), element('p', emptyMessage));
    return;
  }
  for (const row of rows) {
    const record = body.insertRow();
    for (const column of columns) {
      const cell = record.insertCell();
      cell.dataset.label = column.label;
      cell.className = columnClass(column);
      const value = row[column.key];
      if (value instanceof Node) cell.append(value);
      else cell.textContent = value ?? '—';
    }
  }
}

function columnClass({ amount, className }) {
  return [amount ? 'amount' : '', className].filter(Boolean).join(' ');
}

export function dataTable({ label, columns, rows, emptyMessage, className = '', onResults }) {
  const panel = element('section', undefined, 'panel list-panel ' + className);
  const scroll = element('div', undefined, 'table-scroll');
  scroll.tabIndex = 0;
  scroll.setAttribute('role', 'region');
  scroll.setAttribute('aria-label', label);
  const table = element('table');
  table.setAttribute('aria-label', label);
  const heading = table.createTHead().insertRow();
  for (const column of columns) {
    const header = element('th', column.label, columnClass(column));
    header.scope = 'col';
    heading.append(header);
  }
  const tableBody = table.createTBody();
  const count = element('p', undefined, 'list-count');
  count.setAttribute('role', 'status');
  scroll.append(table);
  panel.append(scroll, count);

  function update(records, message = emptyMessage) {
    renderRows(tableBody, columns, records, message);
    count.textContent = '共 ' + records.length + ' 条';
    onResults?.(records);
  }

  update(rows);
  return { panel, update };
}

export function searchControls(placeholder) {
  const filter = element('form', undefined, 'filters');
  filter.setAttribute('role', 'search');
  const searchField = element('label', undefined, 'search-field');
  searchField.append(element('span', placeholder, 'sr-only'));
  const input = element('input');
  input.type = 'search';
  input.name = 'keyword';
  input.placeholder = placeholder;
  searchField.append(icon('search', 18), input);
  filter.append(searchField, button('查询', 'submit', 'button primary'), button('重置', 'reset'));
  return { filter, input };
}

export function listToolbar(title, filter) {
  const bar = element('div', undefined, 'list-toolbar');
  bar.append(element('h2', title), filter);
  return bar;
}

function directorySelector({ key, label, options, all }) {
  const wrapper = element('label', undefined, 'directory-select');
  const select = element('select');
  select.name = key;
  select.add(new Option(all, ''));
  for (const [value, title] of Object.entries(options)) select.add(new Option(title, value));
  wrapper.append(element('span', label, 'sr-only'), select);
  return { wrapper, select };
}

export function searchableList({
  placeholder,
  searchValue,
  rows,
  filters = [],
  persistFilters = false,
  title,
  ...settings
}) {
  const { filter, input } = searchControls(placeholder);
  const selectors = filters.map((config) => directorySelector(config));
  if (selectors.length) filter.classList.add('directory-filters');
  const firstAction = filter.querySelector('button');
  for (const { wrapper } of selectors) filter.insertBefore(wrapper, firstAction);

  const { panel, update } = dataTable({ ...settings, rows });
  panel.prepend(listToolbar(title ?? settings.label, filter));
  const url = new URL(location.href);
  if (persistFilters) {
    input.value = url.searchParams.get('q') ?? '';
    for (const { select } of selectors) {
      select.value = url.searchParams.get(select.name) ?? '';
      if (select.selectedIndex < 0) select.value = '';
    }
  }

  function applyFilters() {
    const query = input.value.trim().toLocaleLowerCase('zh-CN');
    const active = selectors.map(({ select }) => [select.name, select.value]);
    const matches = rows.filter(
      (row) =>
        searchValue(row).toLocaleLowerCase('zh-CN').includes(query) &&
        active.every(([name, value]) => !value || row[name] === value),
    );
    const hasFilters = query || active.some(([, value]) => value);
    update(matches, hasFilters ? '未找到匹配记录，请调整搜索条件。' : settings.emptyMessage);
    if (persistFilters) {
      for (const [name, value] of [['q', input.value.trim()], ...active]) {
        if (value) url.searchParams.set(name, value);
        else url.searchParams.delete(name);
      }
      history.replaceState(history.state, '', url);
    }
  }

  filter.addEventListener('submit', (event) => {
    event.preventDefault();
    applyFilters();
  });
  filter.addEventListener('reset', (event) => {
    event.preventDefault();
    input.value = '';
    for (const { select } of selectors) select.value = '';
    applyFilters();
  });
  if (persistFilters) applyFilters();
  return [panel];
}
let fieldErrorSequence = 0;

export function formField(label, control, attributes = {}) {
  const field = element('label', undefined, 'form-field');
  const labelText = element('span', label, 'field-label');
  Object.assign(control, attributes);
  const error = element('p', undefined, 'field-error');
  fieldErrorSequence += 1;
  error.id = 'field-error-' + fieldErrorSequence;
  error.hidden = true;
  field.append(labelText, control, error);
  return field;
}

export function setFieldError(control, message) {
  const error = control.closest('.form-field')?.querySelector('.field-error');
  if (!error) return;
  if (message) {
    error.textContent = message;
    error.hidden = false;
    control.setAttribute('aria-invalid', 'true');
    control.setAttribute('aria-describedby', error.id);
  } else {
    error.textContent = '';
    error.hidden = true;
    control.removeAttribute('aria-invalid');
    control.removeAttribute('aria-describedby');
  }
}

export function canAutofocus() {
  return globalThis.matchMedia?.('(pointer: fine)').matches === true;
}

export function choice(options, placeholder, name) {
  const select = element('select');
  select.name = name;
  select.required = true;
  const prompt = new Option(placeholder, '', true, true);
  prompt.disabled = true;
  select.add(prompt);
  for (const option of options) select.add(new Option(option.label, option.value));
  select.disabled = !options.length;
  return select;
}

export function formActions({ checkLabel, submitLabel, disabled = false }) {
  const actions = element('div', undefined, 'form-actions');
  // Enter only runs local validation. Bind a separate action when a write API is ready.
  const check = button(checkLabel, 'submit', 'button primary');
  check.disabled = disabled;
  const submit = button(submitLabel);
  submit.disabled = true;
  submit.title = '当前仅可检查，正式提交待接入';
  const result = element('p', undefined, 'form-result');
  result.setAttribute('role', 'status');
  actions.append(check, submit);
  return { actions, result };
}

export function showBalance(summary, name, status, account) {
  summary.replaceChildren();
  summary.classList.toggle('large-values', account.total.length > 7);

  const title = element('div', undefined, 'balance-heading');
  title.append(element('h2', name), status);
  const fields = element('dl', undefined, 'balances');
  for (const [label, value] of [
    ['可用余额（元）', account.available],
    ['总余额（元）', account.total],
    ['冻结金额（元）', account.reserved],
  ]) {
    const item = element('div');
    item.append(element('dt', label), element('dd', value));
    fields.append(item);
  }
  summary.append(title, fields);
}
