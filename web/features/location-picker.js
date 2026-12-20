import { icon } from '../icons.js';
import { createPointMap } from '../location-map.js';
import { button, element } from '../ui.js';

export async function lookupPlace(role, params, signal) {
  const response = await fetch('/api/geocode?' + new URLSearchParams(params), {
    headers: { Authorization: 'Bearer classroom-' + role },
    mode: 'same-origin',
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.any([signal, AbortSignal.timeout(9000)]),
  });
  if (!response.ok) throw new Error('地点查询失败');
  const { results, offline } = await response.json();
  if (!Array.isArray(results)) throw new Error('地点格式错误');
  return { results, offline };
}

function resultButton(place) {
  const item = button('', 'button', 'picker-result');
  const body = element('span');
  const title = place.name || place.address;
  const area = [...new Set([place.province, place.city, place.district].filter(Boolean))].join(' ');
  const details = place.address && place.address !== title ? place.address : area;
  body.append(element('strong', title), element('small', details));
  item.append(icon('pin', 18), body);
  if (place.source === 'classroom') item.append(element('small', '课堂地点', 'picker-source'));
  return item;
}

export function locationPicker({
  form,
  role,
  point,
  signal,
  readLocation,
  makeMap = createPointMap,
}) {
  const field = (key) => form.elements.namedItem(key);
  const panel = element('section', undefined, 'location-picker');
  const heading = element('h3', '地图选点');
  heading.prepend(icon('pin', 18));
  heading.append(element('small', '点击地图选点，拖动图钉微调'));

  const search = element('div', undefined, 'picker-search');
  const label = element('label', undefined, 'search-field');
  const query = element('input');
  query.type = 'search';
  query.autocomplete = 'off';
  query.maxLength = 120;
  query.placeholder = '搜索地址、道路或地标';
  query.enterKeyHint = 'search';
  label.append(element('span', '搜索地址或地标', 'sr-only'), icon('search', 18), query);
  const find = button('搜索', 'button', 'button primary');
  const results = element('div', undefined, 'picker-results');
  results.setAttribute('role', 'group');
  results.setAttribute('aria-label', '搜索结果');
  results.hidden = true;
  search.append(label, find, results);

  const feedback = element('p', undefined, 'picker-feedback');
  feedback.setAttribute('role', 'status');
  const tools = element('div', undefined, 'picker-tools');
  const pickCenter = button('选取地图中心', 'button', 'button compact');
  pickCenter.prepend(icon('target', 16));
  const clear = button('清除定位', 'button', 'picker-clear text-link');
  clear.hidden = !point;
  tools.append(pickCenter, clear);
  const map = makeMap({ point, onPick: pick, signal });
  panel.append(
    heading,
    search,
    map.element,
    tools,
    feedback,
    element('small', '在线查询会将关键词或选点发送至 Photon，请使用课堂资料。', 'picker-note'),
  );

  let active;
  let pendingQuery;
  let reverseTimer;
  const manual = new Set();
  const addressKeys = ['province', 'city', 'district', 'address'];
  const originalName = field('name').value;
  const autoAddress = new Set();
  for (const key of [...addressKeys, 'name']) {
    field(key).addEventListener('input', () => {
      manual.add(key);
      autoAddress.delete(key);
    });
  }

  function stop() {
    clearTimeout(reverseTimer);
    active?.abort();
    active = null;
    pendingQuery = undefined;
    find.textContent = '搜索';
    results.hidden = true;
    results.replaceChildren();
    feedback.textContent = '';
  }
  signal.addEventListener('abort', stop, { once: true });
  form.addEventListener('submit', stop);

  function coordinates(next) {
    field('longitude').value = next?.longitude ?? '';
    field('latitude').value = next?.latitude ?? '';
    clear.hidden = !next;
    form.dispatchEvent(new Event('input'));
  }

  // 只撤销上次定位带入的值，手填和原记录中尚未被搜索替换的字段留给用户。
  function clearAutoAddress() {
    for (const key of autoAddress) field(key).value = '';
    autoAddress.clear();
  }

  function fillAddress(place, reverse) {
    for (const key of addressKeys) {
      const input = field(key);
      if (manual.has(key) || (reverse && input.value)) continue;
      input.value = place[key] || '';
      autoAddress.add(key);
    }
    if (!reverse && !manual.has('name') && !originalName && place.name)
      field('name').value = place.name;
  }

  function select(place) {
    stop();
    query.value = place.name || place.address;
    map.setPoint(place.location);
    coordinates(place.location);
    fillAddress(place, false);
    feedback.textContent = confirmation('已定位');
    find.focus({ preventScroll: true });
  }

  function confirmation(state) {
    const missing = addressKeys
      .filter((key) => !field(key).value.trim())
      .map((key) => field(key).labels[0].querySelector('.field-label').textContent);
    return (
      state + (missing.length ? '，请补充' + missing.join('、') + '。' : '，请核对详细地址和门牌。')
    );
  }

  function pick(next) {
    if (signal.aborted || query.disabled) return;
    stop();
    clearAutoAddress();
    const selected = { latitude: +next.latitude.toFixed(6), longitude: +next.longitude.toFixed(6) };
    coordinates(selected);
    feedback.textContent = '已选点，正在查找附近地址…';
    reverseTimer = setTimeout(() => lookup(selected), 360);
  }

  async function lookup(params) {
    const reverse = !params.q;
    const request = new AbortController();
    pendingQuery = params.q;
    active = request;
    try {
      const data = await lookupPlace(role, params, request.signal);
      if (request.signal.aborted || signal.aborted) return;
      if (reverse) {
        const nearest = data.results[0];
        if (nearest) fillAddress(nearest, true);
        feedback.textContent = nearest
          ? confirmation('已选点')
          : '坐标已填入，未查到附近地址，请手动补充。';
      } else if (data.results.length) {
        feedback.textContent = '找到 ' + data.results.length + ' 个地点，请选择。';
        for (const place of data.results) {
          const item = resultButton(place);
          item.addEventListener('click', () => select(place));
          results.append(item);
        }
        results.hidden = false;
      } else {
        feedback.textContent = data.offline
          ? '在线搜索不可用，请重试或在地图上选点。'
          : '没有匹配的地点，请换个关键词或在地图上选点。';
      }
    } catch {
      if (request.signal.aborted || signal.aborted) return;
      feedback.textContent = reverse
        ? '坐标已填入，查询地址失败，请手动补充。'
        : '地址查询失败，请重试或在地图上选点。';
    } finally {
      if (request === active) {
        active = null;
        find.textContent = '搜索';
      }
    }
  }

  function runSearch() {
    const q = query.value.trim();
    if (active && pendingQuery === q) return;
    stop();
    if (!q) {
      feedback.textContent = '请输入地址、道路或地标名称。';
      query.focus();
      return;
    }
    find.textContent = '搜索中';
    if (matchMedia('(max-width: 860px)').matches) find.focus({ preventScroll: true });
    feedback.textContent = '正在查找地点…';
    lookup({ q });
  }

  find.addEventListener('click', runSearch);
  query.addEventListener('input', stop);
  search.addEventListener('keydown', (event) => {
    if (event.isComposing) return;
    if (event.key === 'Enter' && event.target === query) {
      event.preventDefault();
      runSearch();
    } else if (event.key === 'Escape' && !results.hidden) {
      event.preventDefault();
      stop();
      query.focus();
    } else if (!results.hidden && ['ArrowDown', 'ArrowUp'].includes(event.key)) {
      event.preventDefault();
      const next =
        event.key === 'ArrowDown'
          ? event.target.nextElementSibling
          : event.target.previousElementSibling;
      (results.contains(event.target) ? (next ?? query) : results.firstElementChild).focus();
    }
  });
  form.addEventListener('pointerdown', (event) => {
    if (!results.hidden && !search.contains(event.target)) stop();
  });
  pickCenter.addEventListener('click', () => {
    const center = map.getCenter();
    if (!center) {
      feedback.textContent = '请等待地图加载，或搜索地址定位。';
      return;
    }
    map.setPoint(center, false);
    pick(center);
  });
  clear.addEventListener('click', () => {
    stop();
    coordinates(null);
    map.setPoint(null);
    feedback.textContent = '已清除定位，地址信息已保留。';
  });
  for (const key of ['longitude', 'latitude']) {
    const input = field(key);
    input.addEventListener('input', () => {
      stop();
      clearAutoAddress();
      clear.hidden = !field('longitude').value && !field('latitude').value;
    });
    input.addEventListener('change', () => {
      try {
        map.setPoint(readLocation(field('longitude').value.trim(), field('latitude').value.trim()));
      } catch {
        map.setPoint(null);
        feedback.textContent = '请核对经度和纬度，或重新选点。';
      }
    });
  }
  return panel;
}
