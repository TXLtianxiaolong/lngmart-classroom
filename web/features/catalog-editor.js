import { button, element, formField, formatYuan } from '../ui.js';
import { icon } from '../icons.js';
import { directoryStatuses, locationKinds } from './location-display.js';
import { locationPicker } from './location-picker.js';

const resources = {
  'delivery-addresses': { label: '收货地', page: 'address-detail', role: 'buyer', symbol: 'pin' },
  'source-sites': { label: '货源地', page: 'source-detail', role: 'seller', symbol: 'building' },
  routes: { label: '配送线路', symbol: 'route' },
};

function invalid(field, message) {
  throw Object.assign(new Error(message), { field });
}

// 输入按十进制拆分，避免 0.29 × 100 等浮点计算产生误差。
export function freightToFen(value) {
  const field = 'freightYuanPerTon';
  if (!/^\d+(?:\.\d{1,2})?$/.test(value)) {
    invalid(field, '运费请填写非负金额，最多保留两位小数。');
  }
  const [yuan, fraction = ''] = value.split('.');
  const fen = BigInt(yuan) * 100n + BigInt(fraction.padEnd(2, '0'));
  if (fen > BigInt(Number.MAX_SAFE_INTEGER)) invalid(field, '运费过大，请核对每吨运费。');
  return Number(fen);
}

export function readLocation(longitude, latitude) {
  if (!latitude && !longitude) return null;
  if (!longitude || !latitude) {
    invalid(longitude ? 'latitude' : 'longitude', '请同时填写经度和纬度，或将两项都留空。');
  }
  const decimal = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/;
  if (!decimal.test(longitude) || Math.abs(Number(longitude)) > 180) {
    invalid('longitude', '经度应为 -180 至 180 之间的数字。');
  }
  if (!decimal.test(latitude) || Math.abs(Number(latitude)) > 90) {
    invalid('latitude', '纬度应为 -90 至 90 之间的数字。');
  }
  return { longitude: Number(longitude), latitude: Number(latitude) };
}

function input(name, label, value, placeholder, options = {}) {
  const control = element('input');
  return formField(label, control, {
    name,
    value: value ?? '',
    required: true,
    placeholder,
    maxLength: 60,
    ...options,
  });
}

function select(name, label, entries, value, placeholder) {
  const control = element('select');
  if (placeholder) control.add(new Option(placeholder, ''));
  for (const [id, title] of entries) control.add(new Option(title, id));
  control.value = value ?? '';
  return formField(label, control, { name, required: true });
}

function statusPicker(record) {
  return select(
    'status',
    '启用状态',
    Object.entries(directoryStatuses),
    record.status ?? 'ENABLED',
  );
}

function placeForm(panel, source, record) {
  const name = input(
    'name',
    source ? '货源地名称' : '收货地名称',
    record.name,
    source ? '输入接收站、液化厂或储配站名称' : '输入收货站名称',
  );
  name.classList.add('full-field');
  panel.append(name);
  if (source)
    panel.append(
      select('kind', '货源地类型', Object.entries(locationKinds), record.kind, '请选择类型'),
      statusPicker(record),
    );
  const region = element('div', undefined, 'catalog-region full-field');
  region.append(
    input('province', '省份', record.province, '如江苏省'),
    input('city', '城市', record.city, '如苏州市'),
    input('district', '区县', record.district, '如太仓市'),
  );
  const address = input('address', '详细地址', record.address, '输入街道、门牌或装卸点位置', {
    maxLength: 200,
  });
  address.classList.add('full-field');
  panel.append(region, address);
  const title = element('h3', '定位坐标', 'full-field');
  title.prepend(icon('target', 17));
  title.append(element('small', 'WGS84 · 选点自动填入'));
  const coord = { inputMode: 'decimal', required: false, maxLength: 24 };
  panel.append(
    title,
    input('longitude', '经度', record.location?.longitude, '选填', coord),
    input('latitude', '纬度', record.location?.latitude, '选填', coord),
  );
  return ({ longitude, latitude, ...values }) => ({
    ...values,
    location: readLocation(longitude, latitude),
  });
}

function endpoint(name, title, items, id) {
  const options = items.map((item) => [
    item.id,
    [item.name, item.code].filter(Boolean).join(' · '),
  ]);
  const field = select(name, title, options, id, '请选择' + title);
  field.classList.add('full-field');
  const control = field.querySelector('select');
  control.setAttribute('aria-label', title);
  const hint = element('small');
  function describe() {
    const selected = items.find((item) => item.id === control.value);
    hint.textContent = selected
      ? [selected.buyerName, selected.address].filter(Boolean).join(' · ')
      : '';
  }
  if (!control.value && id) {
    control.value = '';
    hint.textContent = '原' + title + '已不可用，请重新选择。';
  } else describe();
  control.addEventListener('change', describe);
  field.append(hint);
  return field;
}

function routeForm(panel, record, data) {
  const { sourceSites = [], routeDestinations = [], routeDirectory = [], setupKey } = data;
  const sources = sourceSites.filter((site) => site.status === 'ENABLED');
  const blocked = record.id && record.sourceSite?.status === 'DISABLED';
  if (blocked) {
    sources.unshift({ ...record.sourceSite, name: record.sourceSite.name + '（已停用）' });
  }
  if (!setupKey || !sources.length || !routeDestinations.length) {
    const reason = !setupKey
      ? '请从启动终端重新打开课堂配置链接。'
      : !sources.length
        ? '暂无可选货源地。请先在卖家后台新增或启用货源地。'
        : '暂无可选收货地。请先添加收货地并核对买家合同是否生效。';
    panel.append(element('p', reason, 'catalog-notice full-field'));
    return null;
  }
  const freight =
    record.freightFenPerTon == null ? '' : formatYuan(record.freightFenPerTon).replaceAll(',', '');
  const origin = endpoint('sourceSiteId', '货源地', sources, record.sourceSiteId);
  const destination = endpoint(
    'deliveryAddressId',
    '收货地',
    routeDestinations,
    record.deliveryAddressId,
  );
  const rate = input('freightYuanPerTon', '运费（元/吨）', freight, '最多两位小数', {
    inputMode: 'decimal',
  });
  const switchField = statusPicker(record);
  panel.append(origin, destination, rate, switchField);
  if (blocked) {
    const notice = element(
      'p',
      '货源地已停用。可选择「已停用」关闭线路，或更换货源地后编辑。',
      'catalog-notice full-field',
    );
    origin.after(notice);
    const from = origin.querySelector('select');
    const to = destination.querySelector('select');
    const price = rate.querySelector('input');
    const enabled = switchField.querySelector('option[value="ENABLED"]');
    function syncSource() {
      const locked = from.value === record.sourceSiteId;
      notice.hidden = !locked;
      to.disabled = price.disabled = locked;
      enabled.disabled = locked;
      enabled.textContent = locked ? '随货源恢复' : directoryStatuses.ENABLED;
      if (locked) {
        to.value = record.deliveryAddressId;
        price.value = freight;
      }
    }
    from.addEventListener('change', syncSource);
    syncSource();
  }
  return ({ sourceSiteId, deliveryAddressId, freightYuanPerTon, status }) => {
    if (blocked && sourceSiteId === record.sourceSiteId) {
      if (status !== 'DISABLED') invalid('status', '请将线路设为「已停用」，或改选可用货源地。');
      return {
        sourceSiteId,
        deliveryAddressId: record.deliveryAddressId,
        freightFenPerTon: record.freightFenPerTon,
        status,
      };
    }
    if (
      routeDirectory.some(
        (route) =>
          route.id !== record.id &&
          route.sourceSiteId === sourceSiteId &&
          route.deliveryAddressId === deliveryAddressId,
      )
    ) {
      invalid('deliveryAddressId', '这两个站点之间已有线路，请编辑已有线路的运费。');
    }
    return {
      sourceSiteId,
      deliveryAddressId,
      freightFenPerTon: freightToFen(freightYuanPerTon),
      status,
    };
  };
}

export async function saveCatalog(resource, id, values, setupKey) {
  const credential = resource === 'routes' ? setupKey : 'classroom-' + resources[resource].role;
  if (!credential) throw new Error('请从启动终端重新打开课堂配置链接。');
  let response, result;
  try {
    response = await fetch('/api/' + resource + (id ? '/' + encodeURIComponent(id) : ''), {
      method: id ? 'PUT' : 'POST',
      mode: 'same-origin',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + credential },
      body: JSON.stringify(values),
      signal: AbortSignal.timeout(10000),
    });
    result = await response.json();
  } catch {
    throw new Error('暂时无法确认保存结果，请恢复连接后刷新核对。');
  }
  if (!response.ok || !result?.id) throw new Error(result?.error?.message || '未能保存，请重试。');
  return result.id;
}

function readFields(form) {
  const values = {};
  for (const [name, raw] of new FormData(form)) {
    const control = form.elements.namedItem(name);
    const value = raw.trim();
    if (control.required && !value) {
      const label = control.labels[0].querySelector('.field-label').textContent;
      invalid(name, (control.tagName === 'SELECT' ? '请选择' : '请填写') + label + '。');
    }
    values[name] = value;
  }
  return values;
}

function openEditor(resource, record, data) {
  const { label, symbol, role, page } = resources[resource];
  const modal = element('dialog', undefined, 'catalog-dialog');
  modal.setAttribute('aria-labelledby', 'catalog-title');
  const header = element('header');
  const title = element('h2', (record.id ? '编辑' : '新增') + label);
  title.prepend(icon(symbol, 21));
  title.id = 'catalog-title';
  const close = button('', 'button', 'catalog-close');
  close.setAttribute('aria-label', '关闭');
  close.append(icon('close'));
  header.append(title, close);
  const form = element('form');
  form.noValidate = true;
  const panel = element('div', undefined, 'form-grid');
  const read =
    resource === 'routes'
      ? routeForm(panel, record, data)
      : placeForm(panel, resource === 'source-sites', record);
  const error = element('p', undefined, 'form-result');
  error.id = 'catalog-error';
  error.dataset.kind = 'error';
  error.setAttribute('role', 'alert');
  const actions = element('footer');
  const cancel = button('取消');
  const submit = button('保存', 'submit', 'button primary');
  submit.disabled = !read;
  actions.append(cancel, submit);
  form.append(panel, error, actions);
  if (resource !== 'routes') {
    modal.classList.add('place-editor');
    const controller = new AbortController();
    modal.addEventListener('close', () => controller.abort(), { once: true });
    const picker = locationPicker({
      form,
      role,
      point: record.location,
      signal: controller.signal,
      readLocation,
    });
    const layout = element('div', undefined, 'place-layout');
    panel.replaceWith(layout);
    layout.append(picker, panel);
  }
  modal.append(header, form);
  modal.addEventListener('close', () => modal.remove(), { once: true });
  for (const control of [cancel, close]) control.addEventListener('click', () => modal.close());
  document.body.append(modal);
  modal.showModal();
  if (resource === 'routes' || matchMedia('(min-width: 861px)').matches)
    form.querySelector('input, select')?.focus();

  let busy = false;
  let savedId;
  modal.addEventListener('cancel', (event) => {
    if (busy) event.preventDefault();
  });
  function submitting(value) {
    busy = value;
    form.inert = value;
    submit.disabled = value;
    cancel.disabled = value;
    close.disabled = value;
    submit.textContent = value ? '保存中…' : '保存';
  }
  function clearError() {
    error.textContent = '';
    const previous = panel.querySelector('[aria-invalid]');
    previous?.removeAttribute('aria-invalid');
    previous?.removeAttribute('aria-describedby');
  }
  form.addEventListener('input', clearError);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!read || busy || savedId) return;
    clearError();
    try {
      const values = read(readFields(form));
      submitting(true);
      savedId = await saveCatalog(resource, record.id, values, data.setupKey);
      if (data.onSaved) {
        await data.onSaved(savedId);
        modal.close();
        return;
      }
      // 浏览器后退时可能恢复整页，离开前先关掉已提交的对话框。
      modal.close();
      if (record.id || resource === 'routes') location.reload();
      else {
        const path = role === 'buyer' ? '/buyer/' : '/';
        location.assign(path + '?' + new URLSearchParams({ page, id: savedId }));
      }
    } catch (problem) {
      if (savedId) {
        // 写入已成功。回读失败时只允许关窗，避免第二次写入。
        busy = false;
        form.inert = false;
        close.disabled = false;
        cancel.disabled = false;
        cancel.textContent = '关闭';
        submit.hidden = true;
        error.textContent = '资料已保存，但未能重新加载。请关闭窗口后刷新核对。';
        return;
      }
      submitting(false);
      error.textContent = problem.message;
      const control = problem.field && form.elements.namedItem(problem.field);
      if (control) {
        control.setAttribute('aria-invalid', 'true');
        control.setAttribute('aria-describedby', error.id);
        control.focus();
      }
    }
  });
}

export function editorButton(resource, record = {}, data = {}) {
  const control = button(
    (record.id ? '编辑' : '新增') + resources[resource].label,
    'button',
    'button primary catalog-action',
  );
  control.prepend(icon(record.id ? 'edit' : 'plus', 17));
  control.addEventListener('click', () => openEditor(resource, record, data));
  return control;
}
