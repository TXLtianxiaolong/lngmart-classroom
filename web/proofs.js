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

export function proofEditor(form, order, options) {
  const grid = form.querySelector('.form-grid');
  const note = element(
    'p',
    '可选上传装卸磅单，支持 JPEG、非隔行 PNG，单张 ≤ 5 MiB、1200 万像素。请对照原件填写重量和凭证引用。',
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
        content.append(preview(image, label));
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
