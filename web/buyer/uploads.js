// 买家凭证真实上传：attachDropzone + FileReader.readAsDataURL → POST /api/uploads，
// 返回 ref（/uploads/<id>.<ext>）存入履约字段提交；缩略图从同源 GET /uploads/<file> 读回。
// 类型/体积在前端即时提示（JPG/PNG/WebP ≤5MB），服务端 422 错误原样展示。
import { element } from '../ui.js';
import { attachDropzone, toast } from '../features/living.js';
import { tradingRequest } from './trading-api.js';

const ACCEPTED = ['image/jpeg', 'image/png', 'image/webp'];
const MAX_BYTES = 5 * 1024 * 1024;

function readAsDataURL(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('读取图片失败，请重试。'));
    reader.readAsDataURL(file);
  });
}

// 上传型照片字段：label 包裹说明 + 拖放区 + 隐藏 file input + 缩略图 + 即时错误。
// getRef() 返回已上传照片的 ref（未上传为 null）；isBusy() 供提交前拦截。
export function photoField(label, { required = false, hint } = {}) {
  const wrap = element('div', undefined, 'form-field photo-field');
  const caption = element('span', label + (required ? '' : '（可选）'), 'field-label');
  const input = element('input');
  input.type = 'file';
  input.accept = ACCEPTED.join(',');
  input.hidden = true;
  const drop = element('div', undefined, 'lv-drop');
  drop.tabIndex = 0;
  drop.setAttribute('role', 'button');
  drop.setAttribute('aria-label', label);
  const dropTitle = element('div', '点击选择或拖入照片', 't');
  drop.append(
    element('div', '📷', 'ic'),
    dropTitle,
    element('div', hint ?? 'JPG / PNG / WebP，不超过 5MB', 's'),
  );
  drop.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      input.click();
    }
  });
  const thumbs = element('div', undefined, 'lv-thumbs');
  const error = element('p', undefined, 'field-error');
  error.hidden = true;
  error.setAttribute('role', 'alert');
  let photo = null;
  let busy = false;

  function showError(message) {
    error.textContent = message;
    error.hidden = false;
  }

  function renderThumb() {
    thumbs.replaceChildren();
    if (!photo) return;
    const thumb = element('span', undefined, 'lv-thumb');
    const img = element('img');
    img.src = photo.url;
    img.alt = photo.name;
    const remove = element('span', '×', 'x');
    remove.setAttribute('role', 'button');
    remove.setAttribute('aria-label', '移除' + label);
    remove.tabIndex = 0;
    const clear = () => {
      photo = null;
      thumbs.replaceChildren();
      toast('已移除照片，可重新上传');
    };
    remove.addEventListener('click', (event) => {
      event.stopPropagation();
      clear();
    });
    remove.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        clear();
      }
    });
    thumb.append(img, remove);
    thumbs.append(thumb);
  }

  async function handleFiles(files) {
    const file = files[0];
    if (!file || busy) return;
    if (!ACCEPTED.includes(file.type)) {
      showError('仅支持 JPG / PNG / WebP 图片。');
      return;
    }
    if (file.size > MAX_BYTES) {
      showError('图片不能超过 5MB，请压缩后重试。');
      return;
    }
    busy = true;
    drop.classList.add('busy');
    dropTitle.textContent = '正在上传…';
    error.hidden = true;
    try {
      const dataUrl = await readAsDataURL(file);
      photo = await tradingRequest('/api/uploads', {
        method: 'POST',
        body: { name: file.name, type: file.type, dataBase64: dataUrl.split(',')[1] },
      });
      renderThumb();
      toast('照片已上传');
    } catch (uploadError) {
      showError(uploadError.message);
    } finally {
      busy = false;
      drop.classList.remove('busy');
      dropTitle.textContent = '点击选择或拖入照片';
      input.value = '';
    }
  }

  attachDropzone(drop, { onFiles: handleFiles, input });
  input.addEventListener('change', () => handleFiles([...(input.files ?? [])]));
  wrap.append(caption, drop, input, thumbs, error);
  return {
    field: wrap,
    input,
    getRef: () => photo?.ref ?? null,
    isBusy: () => busy,
  };
}

// 履约记录里的照片引用：真实上传（/uploads/…）渲染同源缩略图并可点开原图；
// 课堂旧引用（如 PHOTO-LOAD-1）保持文本展示。
export function photoRefValue(prefix, ref) {
  if (typeof ref !== 'string' || !ref) return prefix + '—';
  if (!ref.startsWith('/uploads/')) return prefix + ref;
  const wrap = element('span', undefined, 'photo-ref');
  const link = element('a', undefined, 'photo-ref-link');
  link.href = ref;
  link.target = '_blank';
  link.rel = 'noopener';
  const img = element('img');
  img.src = ref;
  img.alt = prefix.replace(/[：:（）]/g, '') || '凭证照片';
  link.append(img);
  wrap.append(link, element('small', ref));
  return wrap;
}
