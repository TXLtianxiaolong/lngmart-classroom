import { button, element, formField, formatYuan } from '../ui.js';
import { orderStates, timeText } from './trade-values.js';

export function section(title, text) {
  const panel = element('section', undefined, 'panel trade-panel');
  panel.append(element('h2', title));
  if (text) panel.append(element('p', text, 'trade-note'));
  return panel;
}

export function field(
  name,
  label,
  { type = 'text', value = '', required = true, ...attributes } = {},
) {
  const input = element('input');
  const node = formField(label, input, { name, type, value, required, ...attributes });
  return { input, node };
}

export function selectField(
  name,
  label,
  rows,
  { value = '', prompt = '请选择', required = true } = {},
) {
  const input = element('select');
  input.setAttribute('aria-label', label);
  input.add(new Option(prompt, ''));
  for (const [id, title] of rows) input.add(new Option(title, id));
  input.value = value;
  const node = formField(label, input, { name, required });
  return { input, node };
}

export function resultLine() {
  const result = element('p', undefined, 'form-result');
  result.setAttribute('role', 'status');
  result.setAttribute('aria-live', 'polite');
  return result;
}

export function message(result, text, error = false) {
  result.dataset.kind = error ? 'error' : 'success';
  result.textContent = text;
}

export async function runAction(control, result, action) {
  if (control.disabled) return;
  control.disabled = true;
  control.setAttribute('aria-busy', 'true');
  message(result, '正在提交，请稍候…');
  try {
    await action();
  } catch (error) {
    if (error.name !== 'AbortError')
      message(
        result,
        error.message +
          (Number.isSafeInteger(error.shortfallFen)
            ? ` 尚缺 ${formatYuan(error.shortfallFen)} 元。`
            : ''),
        true,
      );
  } finally {
    control.disabled = false;
    control.removeAttribute('aria-busy');
  }
}

export function actionButton(label, result, action, primary = false) {
  const control = button(label, 'button', primary ? 'button primary' : 'button');
  control.addEventListener('click', () => runAction(control, result, action));
  return control;
}

export function facts(rows) {
  const list = element('dl', undefined, 'trade-facts');
  for (const [label, value] of rows) {
    const row = element('div');
    const content = element('dd');
    content.append(value instanceof Node ? value : String(value ?? '未填写'));
    row.append(element('dt', label), content);
    list.append(row);
  }
  return list;
}

export function orderLink(order, buyer) {
  const link = element('a', order.orderNumber, 'text-link');
  link.href =
    (buyer ? '/buyer/?' : '/?') +
    new URLSearchParams({ page: buyer ? 'orders' : 'seller-orders', id: order.id });
  return link;
}

export function stateLabel(status) {
  return orderStates[status] ?? '状态待核对';
}

export function quoteRows(quotes, buyer = false) {
  return quotes.map((quote) => ({
    source: quote.sourceSiteName,
    factory: formatYuan(quote.factoryFenPerTon) + ' 元/吨',
    freight: buyer ? formatYuan(quote.freightFenPerTon) + ' 元/吨' : '',
    delivered: buyer ? formatYuan(quote.deliveredFenPerTon) + ' 元/吨' : '',
    until: timeText(quote.validUntil),
    status: buyer
      ? quote.selectable === false
        ? '不可选'
        : '可选'
      : new Date(quote.validUntil).getTime() <= Date.now()
        ? '已过期'
        : '有效期内',
  }));
}

export function checkedTime(value = new Date()) {
  return (
    new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).format(new Date(value)) + ' 北京时间'
  );
}
export function refreshWhileVisible(signal, read, onError) {
  let busy = false;
  async function refresh() {
    if (document.hidden || signal.aborted || busy) return;
    busy = true;
    try {
      await read();
    } catch (error) {
      if (!signal.aborted) onError(error);
    } finally {
      busy = false;
    }
  }
  const timer = setInterval(refresh, 10000);
  document.addEventListener('visibilitychange', refresh, { signal });
  signal.addEventListener('abort', () => clearInterval(timer), { once: true });
  return refresh;
}
