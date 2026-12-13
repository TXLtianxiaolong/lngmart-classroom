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
    empty.textContent = emptyMessage;
    return;
  }
  for (const row of rows) {
    const record = body.insertRow();
    for (const column of columns) {
      const cell = record.insertCell();
      if (column.amount) cell.className = 'amount';
      const value = row[column.key];
      if (value instanceof Node) cell.append(value);
      else cell.textContent = value ?? '—';
    }
  }
}

export function dataTable({ label, columns, rows, emptyMessage }) {
  const panel = element('section', undefined, 'panel list-panel');
  const scroll = element('div', undefined, 'table-scroll');
  scroll.tabIndex = 0;
  scroll.setAttribute('role', 'region');
  scroll.setAttribute('aria-label', label);
  const table = element('table');
  table.setAttribute('aria-label', label);
  const heading = table.createTHead().insertRow();
  for (const column of columns) {
    const header = element('th', column.label, column.amount ? 'amount' : undefined);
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
  searchField.append(input);
  filter.append(searchField, button('查询', 'submit', 'button primary'), button('重置', 'reset'));
  return { filter, input };
}

export function searchableList({ placeholder, searchValue, rows, ...settings }) {
  const { filter, input } = searchControls(placeholder);
  const { panel, update } = dataTable({ ...settings, rows });
  filter.addEventListener('submit', (event) => {
    event.preventDefault();
    const query = input.value.trim().toLocaleLowerCase('zh-CN');
    const matches = rows.filter((row) =>
      searchValue(row).toLocaleLowerCase('zh-CN').includes(query),
    );
    update(matches, query ? '未找到匹配记录，请调整搜索条件。' : settings.emptyMessage);
  });
  filter.addEventListener('reset', () => update(rows));
  return [filter, panel];
}

export function formField(label, control, attributes = {}) {
  const field = element('label', undefined, 'form-field');
  const labelText = element('span', label, 'field-label');
  Object.assign(control, attributes);
  field.append(labelText, control);
  return field;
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
  const check = button(checkLabel, 'submit');
  check.disabled = disabled;
  const submit = button(submitLabel, 'button', 'button primary');
  submit.disabled = true;
  const result = element('p', undefined, 'form-result');
  result.setAttribute('role', 'status');
  actions.append(check, submit);
  return { actions, result };
}

export function exerciseHint(message, sourcePath, handler = '') {
  const note = element('aside', undefined, 'exercise-note');
  const body = element('p', message);
  const file = element('code', sourcePath);
  note.append(body, file);
  if (handler) note.append(element('code', handler));
  return note;
}
