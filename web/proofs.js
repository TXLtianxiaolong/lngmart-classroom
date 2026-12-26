import { button, element } from './ui.js';

const labels = { load: '装货', unload: '卸货' };

async function request(path, role, init = {}, image = false) {
  const response = await fetch('/api/proofs' + path, {
    mode: 'same-origin',
    redirect: 'error',
    ...init,
    headers: { Authorization: 'Bearer classroom-' + role, ...init.headers },
  });
  if (!response.ok) throw new Error((await response.json()).error.message);
  return image ? response.blob() : response.json();
}

function preview(blob, caption) {
  const image = element('img');
  image.alt = caption;
  image.style.cssText =
    'display:block;max-width:100%;max-height:25rem;object-fit:contain;margin:10px auto';
  const url = URL.createObjectURL(blob);
  image.onload = image.onerror = () => URL.revokeObjectURL(url);
  image.src = url;
  return image;
}

function recognition(target, data, form, kind) {
  const mismatch =
    data.grossKg && data.tareKg && data.netKg && data.grossKg - data.tareKg !== data.netKg;
  const lines = [
    data.ticket,
    data.plate,
    data.time,
    ...[
      ['毛重', data.grossKg],
      ['皮重', data.tareKg],
      ['净重', data.netKg],
    ].map(([key, n]) => (n ? key + ' ' + n / 1000 + ' 吨' : '')),
  ].filter(Boolean);
  const details = element('details');
  const raw = element('p', data.text || '未检出清晰文字，请手填。');
  raw.style.whiteSpace = 'pre-wrap';
  details.append(element('summary', '识别原文'), raw);
  target.replaceChildren(element('p', lines.join(' · ') || '请对照原件手工录入。'), details);
  if (mismatch)
    target.append(element('p', '毛重与皮重之差和净重不符，请手工核对。', 'trade-warning'));
  if (!mismatch && data.netKg) {
    const apply = button('核对并填入' + labels[kind] + '净重');
    apply.addEventListener('click', () => {
      form.elements.namedItem(kind + 'ed').value = String(data.netKg / 1000);
      const ref = form.elements.namedItem(kind + 'Proof');
      if (data.ticket && !ref.value.trim()) ref.value = data.ticket;
      apply.textContent = '已填入，请复核后提交';
    });
    target.append(apply);
  }
}

export function proofEditor(form, order, options) {
  const grid = form.querySelector('.form-grid');
  const note = element(
    'p',
    '可选上传装卸磅单，支持 JPEG、非隔行 PNG，单张 ≤ 5 MiB、1200 万像素。识别仅作参考，请核对净重及原件编号。',
    'trade-note',
  );
  grid.after(note);
  for (const kind of ['load', 'unload']) {
    const label = labels[kind] + '磅单';
    const area = element('div', undefined, 'form-field');
    area.style.minWidth = '0';
    const file = element('input');
    file.type = 'file';
    file.accept = 'image/jpeg,image/png';
    file.setAttribute('aria-label', label);
    file.style.maxWidth = '100%';
    const hidden = element('input');
    hidden.type = 'hidden';
    hidden.name = kind + 'FileId';
    const status = element('p', undefined, 'trade-note');
    status.setAttribute('role', 'status');
    const content = element('div');
    const remove = button('移除' + label);
    remove.hidden = true;
    remove.addEventListener('click', () => {
      file.value = '';
      reset();
    });
    function reset() {
      file.setCustomValidity('');
      hidden.value = '';
      status.textContent = '';
      remove.hidden = true;
      content.replaceChildren();
    }
    file.addEventListener('change', async () => {
      reset();
      const image = file.files[0];
      if (!image) return;
      remove.hidden = false;
      file.setCustomValidity('请等待上传完成或移除文件。');
      status.textContent = '正在上传…';
      try {
        if (image.size > 5 * 1024 * 1024) throw new Error('图片不能超过 5 MiB。');
        const params = new URLSearchParams({ kind, orderId: order.id, version: order.version });
        const { id } = await request('?' + params, 'seller', {
          method: 'POST',
          body: image,
          signal: options.signal,
        });
        if (file.files[0] !== image) return;
        hidden.value = id;
        file.setCustomValidity('');
        status.textContent = '已暂存，提交后本单双方可查看。';
        const detect = button('识别' + label);
        const result = element('div', undefined, 'trade-note');
        detect.addEventListener('click', async () => {
          detect.disabled = true;
          result.textContent = '正在本地识别，请稍候…';
          try {
            const data = await request('/ocr?fileId=' + id, 'seller', {
              method: 'POST',
              signal: options.signal,
            });
            if (hidden.value === id) recognition(result, data, form, kind);
          } catch (error) {
            result.textContent = error.message;
          } finally {
            detect.disabled = false;
          }
        });
        content.append(preview(image, label), detect, result);
      } catch (error) {
        if (file.files[0] !== image) return;
        status.textContent = error.message + ' 请重选或移除文件后手工填写。';
        file.setCustomValidity(status.textContent);
      }
    });
    area.append(element('span', label, 'field-label'), file, hidden, status, content, remove);
    grid.append(area);
  }
}

export function proofLinks(container, orderId, version, role) {
  const show = button('查看 V' + version + ' 磅单原件');
  const region = element('div');
  region.setAttribute('role', 'status');
  show.addEventListener('click', async () => {
    if (region.childElementCount) {
      region.replaceChildren();
      return;
    }
    show.disabled = true;
    region.textContent = '正在读取原件…';
    try {
      const { files } = await request('?' + new URLSearchParams({ orderId, version }), role);
      const items = await Promise.all(
        files.map(async (f) => {
          const label = labels[f.kind] + '磅单';
          const blob = await request('/' + f.id, role, {}, true);
          return [
            element('p', label + ' · ' + new Date(f.uploadedAt).toLocaleString('zh-CN')),
            preview(blob, label),
          ];
        }),
      );
      region.replaceChildren(...items.flat());
      if (!files.length) region.textContent = '此版本未上传图片，请核对原件引用。';
    } catch (error) {
      region.textContent = error.message;
    } finally {
      show.disabled = false;
    }
  });
  container.append(show, region);
}
