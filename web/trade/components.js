import { element as el, button, formField } from '../ui.js';
import { icon } from '../icons.js';

export function group(cls, ...children) {
  const box = el('div', undefined, cls);
  box.append(...children.filter(Boolean));
  return box;
}
export function title(label, glyph, extra) {
  const h = el('h2', label);
  if (glyph) h.prepend(icon(glyph, 19));
  return group('tx-heading', h, extra);
}
export function link(label, href, cls = 'text-link') {
  const a = el('a', label, cls);
  a.href = href;
  return a;
}
export function field(label, name, options = {}) {
  return formField(label, el('input'), { name, required: true, maxLength: 100, ...options });
}
export function empty(label, action) {
  return group('tx-empty', icon('receipt', 26), el('p', label), action);
}
export function facts(rows) {
  const list = el('dl', undefined, 'tx-facts');
  for (const [label, value] of rows) {
    const dd = el('dd');
    dd.append(value ?? '—');
    list.append(el('dt', label), dd);
  }
  return list;
}
export function action(label, fn, primary = false) {
  const b = button(label, 'button', primary ? 'button primary' : 'button');
  b.addEventListener('click', fn);
  return b;
}
export function submit(form, label, options, send) {
  const go = button(label, 'submit', 'button primary');
  const status = el('p', undefined, 'tx-status');
  status.setAttribute('role', 'status');
  let busy = false;
  let needsCheck = false;
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy || needsCheck || options.signal.aborted) return;
    busy = true;
    go.disabled = true;
    go.textContent = '处理中…';
    status.textContent = '';
    try {
      const result = await send(Object.fromEntries(new FormData(form)));
      if (options.signal.aborted) return;
      if (result) {
        status.className = 'tx-status success';
        status.textContent = result;
      }
    } catch (error) {
      if (options.signal.aborted) return;
      status.className = 'tx-status error';
      status.textContent = error.message;
      if (error.code === 'UNKNOWN_RESULT' || error.status === 409)
        status.append(action('刷新核对', () => location.reload()));
      needsCheck = error.code === 'UNKNOWN_RESULT';
    } finally {
      busy = false;
      go.disabled = needsCheck;
      go.textContent = label;
    }
  });
  form.append(status, go);
  return go;
}
export function review(titleText, rows, label, signal) {
  return new Promise((resolve) => {
    const modal = el('dialog', undefined, 'tx-modal');
    modal.setAttribute('aria-label', titleText);
    const cancel = action('返回修改', () => modal.close());
    const ok = action(label, () => modal.close('ok'), true);
    const exit = () => modal.close();
    modal.append(title(titleText, 'receipt'), facts(rows), group('tx-actions', cancel, ok));
    modal.addEventListener(
      'close',
      () => {
        modal.remove();
        signal.removeEventListener('abort', exit);
        resolve(modal.returnValue === 'ok');
      },
      { once: true },
    );
    signal.addEventListener('abort', exit, { once: true });
    document.body.append(modal);
    modal.showModal();
  });
}
export function select(label, name, items) {
  const control = el('select');
  control.name = name;
  control.required = true;
  for (const [id, text] of items) control.add(new Option(text, id));
  return formField(label, control);
}
export function badge(label, ok = false) {
  return el('span', label, 'badge' + (ok ? ' positive' : ''));
}
export function retryBlock(error, retry) {
  return group('tx-empty error', el('p', error.message), action('重新加载', retry));
}
