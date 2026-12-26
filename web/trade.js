import { formatYuan, element, button, settlementBasisLabel } from './ui.js';
export const money = (fen) => (Number.isSafeInteger(fen) ? formatYuan(fen) : '—');
export const tons = (kg) =>
  Number.isSafeInteger(kg) ? Math.trunc(kg / 1000) + '.' + String(kg % 1000).padStart(3, '0') : '—';
const labels = {
  PENDING_ACCEPTANCE: '待接单',
  ACCEPTED: '已接单',
  CLOSED: '已关闭',
  IN_TRANSIT: '履约中',
  CORRECTION_REQUIRED: '待补正',
  PENDING_BUYER: '待买家确认',
  PENDING_SELLER: '待卖家确认',
  AWAITING_FUNDS: '待补款',
  COMPLETED: '已完成',
};
export const statusText = (status) => labels[status] ?? '待核实';
const tones = {
  PENDING_ACCEPTANCE: 'warning',
  ACCEPTED: 'info',
  IN_TRANSIT: 'info',
  CORRECTION_REQUIRED: 'warning',
  PENDING_BUYER: 'warning',
  PENDING_SELLER: 'warning',
  AWAITING_FUNDS: 'danger',
  COMPLETED: 'success',
  CLOSED: 'neutral',
};
export const statusTone = (status) => tones[status] ?? 'neutral';
export function statusTag(status) {
  return element('span', statusText(status), 'tr-tag tr-tag--' + statusTone(status));
}
export function copyButton(text, label = '复制订单号') {
  const control = button(label, 'button', 'tr-copy');
  control.onclick = async () => {
    try {
      await navigator.clipboard.writeText(text);
      control.textContent = '已复制';
      setTimeout(() => {
        control.textContent = label;
      }, 1800);
    } catch {
      control.textContent = '请长按选择复制';
    }
  };
  return control;
}

// 只保留指纹和幂等键。响应丢失时，同一标签页刷新后重试仍使用原键。
async function retryKey(role, path, body) {
  const bytes = new TextEncoder().encode(JSON.stringify(body));
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return 'trade:' + role + path + ':' + Array.from(new Uint8Array(hash)).join('.');
}
export async function api(role, path, body) {
  const options = {
    headers: { Authorization: 'Bearer classroom-' + role },
    signal: AbortSignal.timeout(25000),
    cache: 'no-store',
  };
  let key;
  if (body) {
    key = await retryKey(role, path, body);
    const requestId = sessionStorage.getItem(key) || crypto.randomUUID();
    sessionStorage.setItem(key, requestId);
    options.method = 'POST';
    options.headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify({ ...body, requestId });
  }
  let result, response;
  try {
    response = await fetch('/api' + path, options);
    result = await response.json();
  } catch {
    throw new Error('连接中断，请恢复后使用相同资料重试。');
  }
  if (key && response.status < 500) sessionStorage.removeItem(key);
  if (!response.ok)
    throw Object.assign(new Error(result.error?.message || '操作失败，请重试。'), {
      status: response.status,
      code: result.error?.code,
    });
  return result;
}
export function action(role, o, verb, extra = {}) {
  return api(role, '/orders/' + encodeURIComponent(o.orderNo) + '/' + verb, {
    ...extra,
    version: o.version,
    revision: o.revision,
  });
}
let confirmationCount = 0;
export function confirmAction({ title, description, details = [], confirmLabel = '确认' }) {
  return new Promise((resolve) => {
    const dialog = element('dialog', undefined, 'tr-preview tr-confirm');
    const titleId = 'confirm-title-' + ++confirmationCount;
    const heading = element('h3', title);
    heading.id = titleId;
    dialog.setAttribute('aria-labelledby', titleId);
    const body = element('div', undefined, 'tr-confirm-body');
    if (description) body.append(element('p', description, 'tr-muted'));
    if (details.length) {
      const list = element('dl', undefined, 'tr-confirm-facts');
      for (const [label, value, important = false] of details) {
        const row = element('div');
        row.append(
          element('dt', label),
          element('dd', value, important ? 'tr-confirm-important' : ''),
        );
        list.append(row);
      }
      body.append(list);
    }
    const cancel = button('取消');
    const confirm = button(confirmLabel, 'button', 'button primary');
    const actions = element('div', undefined, 'tr-row tr-confirm-actions');
    actions.append(cancel, confirm);
    let accepted = false;
    cancel.onclick = () => dialog.close('cancel');
    confirm.onclick = () => {
      accepted = true;
      dialog.close('confirm');
    };
    dialog.onclose = () => {
      dialog.remove();
      resolve(accepted && dialog.returnValue === 'confirm');
    };
    dialog.append(heading, body, actions);
    document.body.append(dialog);
    dialog.showModal();
    cancel.focus();
  });
}
export function fileData(file) {
  if (
    !file?.size ||
    file.size > 3145728 ||
    !['image/png', 'image/jpeg', 'application/pdf'].includes(file.type)
  )
    throw new Error('请选择 3 MiB 以内的 PNG、JPEG 或 PDF 文件。');
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('无法读取原件。'));
    reader.readAsDataURL(file);
  });
}
export function evidenceLink(role, no, id, description = '磅单') {
  const link = button('查看原件');
  link.setAttribute('aria-label', '查看原件：' + description);
  link.onclick = async () => {
    link.disabled = true;
    const dialog = element('dialog', undefined, 'tr-preview');
    const title = element('h3', '原件预览 · ' + description);
    const titleId = 'evidence-title-' + id;
    title.id = titleId;
    dialog.setAttribute('aria-labelledby', titleId);
    const close = button('关闭');
    close.onclick = () => dialog.close();
    const message = element('p', '正在加载凭证…');
    const header = element('div', undefined, 'tr-row');
    header.append(title, close);
    dialog.append(header, message);
    document.body.append(dialog);
    dialog.onclose = () => dialog.remove();
    dialog.showModal();
    try {
      const data = await api(
        role,
        '/orders/' + encodeURIComponent(no) + '/evidence/' + encodeURIComponent(id),
      );
      if (!/^data:(application\/pdf|image\/(png|jpeg));base64,/.test(data.fileData))
        throw new Error('凭证类型不支持。');
      const blob = await (await fetch(data.fileData)).blob();
      if (!dialog.open) return;
      const url = URL.createObjectURL(blob);
      dialog.addEventListener('close', () => URL.revokeObjectURL(url), { once: true });
      const preview = element(blob.type === 'application/pdf' ? 'iframe' : 'img');
      preview.title = description + ' · 原件';
      if (preview.tagName === 'IMG') preview.alt = description + ' · 原件';
      preview.src = url;
      const download = element('a', '下载原件');
      download.href = url;
      download.download = id + '.' + blob.type.split('/')[1];
      const footer = element('div', undefined, 'tr-row');
      footer.append(download);
      message.replaceWith(footer, preview);
    } catch (e) {
      message.textContent = e.message;
    } finally {
      link.disabled = false;
    }
  };
  return link;
}
export function evidencePanel(role, o) {
  const box = element('details', undefined, 'tr-evidence');
  box.append(element('summary', '装卸磅单与版本记录（' + o.evidence.length + ' 份原件）'));
  const row = (item) => {
    if (!item) return element('p', '未找到该版凭证，请核对原单。');
    const r = element('div', undefined, 'tr-row');
    const description =
      (item.kind === 'loading' ? '装货' : '卸货') +
      '磅单 ' +
      tons(item.weightKg) +
      ' 吨 · ' +
      item.submittedBy;
    r.append(
      element(
        'strong',
        (item.kind === 'loading' ? '装货' : '卸货') + ' ' + tons(item.weightKg) + ' 吨',
      ),
      element(
        'span',
        item.submittedBy +
          ' · ' +
          new Date(item.createdAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }),
        'tr-muted',
      ),
      evidenceLink(role, o.orderNo, item.evidenceId, description),
    );
    return r;
  };
  const used = new Set(o.history.flatMap((v) => v.evidenceIds));
  for (const e of o.evidence.filter((x) => !used.has(x.evidenceId)).reverse()) box.append(row(e));
  for (const v of [...o.history].reverse()) {
    box.append(
      element(
        'h3',
        '第 ' +
          v.revision +
          ' 版 · ' +
          (v.confirmedAt ? '买家已确认' : v.reason ? '退回：' + v.reason : '待核对'),
      ),
    );
    if (v.settlementKg != null && v.settlementFen != null)
      box.append(
        element(
          'p',
          '本版结算量 ' +
            tons(v.settlementKg) +
            ' 吨 · ' +
            settlementBasisLabel(o.settlementBasis) +
            ' · 应收 ' +
            money(v.settlementFen) +
            ' 元',
          'tr-muted',
        ),
      );
    for (const id of v.evidenceIds) box.append(row(o.evidence.find((e) => e.evidenceId === id)));
  }
  return box;
}
