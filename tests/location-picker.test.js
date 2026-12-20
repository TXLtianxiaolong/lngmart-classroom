import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { locationPicker } from '../web/features/location-picker.js';

const taicang = {
  name: '太仓站',
  province: '江苏省',
  city: '苏州市',
  district: '太仓市',
  address: '站前路 1 号',
  location: { latitude: 31.5, longitude: 121.1 },
};
const shanghai = {
  name: '上海站',
  province: '上海市',
  city: '上海市',
  district: '',
  address: '上海示例路 2 号',
  location: { latitude: 31.2, longitude: 121.4 },
};

function picker(t, role, initial = {}) {
  // 只替代地图和最小节点接口，使用选择器本身的事件、请求与回填逻辑。
  const nodes = [];
  function node() {
    const item = Object.assign(new EventTarget(), {
      value: '',
      children: [],
      setAttribute() {},
      focus() {},
      prepend() {},
      append(...children) {
        this.children.push(...children);
      },
      replaceChildren() {
        this.children = [];
      },
    });
    nodes.push(item);
    return item;
  }
  globalThis.document = { createElement: node, createElementNS: node };
  globalThis.matchMedia = () => ({ matches: false });
  t.after(() => {
    delete globalThis.document;
    delete globalThis.matchMedia;
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const requests = [];
  t.mock.method(globalThis, 'fetch', (_url, { signal }) => {
    const request = Promise.withResolvers();
    requests.push({
      signal,
      async reply(...places) {
        request.resolve(
          places[0] === null
            ? new Response(null, { status: 503 })
            : Response.json({ results: places }),
        );
        await setImmediate();
      },
    });
    return request.promise;
  });

  const form = node();
  const fields = {};
  const labels = { province: '省份', city: '城市', district: '区县', address: '详细地址' };
  for (const key of [...Object.keys(labels), 'name', 'latitude', 'longitude']) {
    fields[key] = Object.assign(node(), {
      value: initial[key] || '',
      labels: [{ querySelector: () => ({ textContent: labels[key] }) }],
    });
  }
  form.elements = { namedItem: (key) => fields[key] };
  let pick;
  locationPicker({
    form,
    role,
    signal: new AbortController().signal,
    makeMap({ onPick }) {
      pick = onPick;
      return { element: node(), setPoint() {} };
    },
  });
  const click = (control) => control.dispatchEvent(new Event('click'));
  return {
    fields,
    values: () => Object.keys(labels).map((key) => fields[key].value),
    feedback: () => nodes.find((item) => item.className === 'picker-feedback').textContent,
    input(key, value) {
      fields[key].value = value;
      fields[key].dispatchEvent(new Event('input'));
    },
    move(place) {
      pick(place.location);
    },
    startLookup() {
      t.mock.timers.tick(360);
      return requests.at(-1);
    },
    async choose(place) {
      nodes.find((item) => item.type === 'search').value = place.name;
      click(nodes.find((item) => item.textContent === '搜索'));
      await requests.at(-1).reply(place);
      click(nodes.find((item) => item.className === 'picker-results').children[0]);
    },
    editQuery(value) {
      const query = nodes.find((item) => item.type === 'search');
      query.value = value;
      query.dispatchEvent(new Event('input'));
    },
    clear() {
      click(nodes.find((item) => item.textContent === '清除定位'));
    },
  };
}

test('买家从太仓换到上海，在防抖及查询中立即撤销上次自动地址，漏区县时提示补充', async (t) => {
  const p = picker(t, 'buyer');
  p.input('name', '我的新收货站');
  p.move(taicang);
  await p.startLookup().reply(taicang);
  assert.deepEqual(p.values(), ['江苏省', '苏州市', '太仓市', '站前路 1 号']);
  p.move(shanghai);
  assert.deepEqual(p.values(), ['', '', '', '']);
  const current = p.startLookup();
  assert.deepEqual(p.values(), ['', '', '', '']);
  await current.reply(shanghai);
  assert.deepEqual(p.values(), ['上海市', '上海市', '', '上海示例路 2 号']);
  assert.match(p.feedback(), /请补充区县/);
  assert.equal(p.fields.name.value, '我的新收货站');
});

test('卖家编辑时原资料受保护，主动选择候选后重新拖动只清理自动值', async (t) => {
  const p = picker(t, 'seller', { ...taicang, name: '自定货源', address: '原有门牌' });
  p.move(shanghai);
  await p.startLookup().reply(shanghai);
  assert.deepEqual(p.values(), ['江苏省', '苏州市', '太仓市', '原有门牌']);
  await p.choose(taicang);
  p.editQuery('上海站');
  assert.deepEqual(p.values(), ['江苏省', '苏州市', '太仓市', '站前路 1 号']);
  p.input('address', '人工校正门牌');
  p.move(shanghai);
  assert.deepEqual(p.values(), ['', '', '', '人工校正门牌']);
  const lookup = p.startLookup();
  p.input('district', '静安区');
  await lookup.reply(shanghai);
  assert.deepEqual(p.values(), ['上海市', '上海市', '静安区', '人工校正门牌']);
  assert.equal(p.fields.name.value, '自定货源');
});

test('旧响应晚到、空结果和断网不恢复旧值，用户手填和最后落点保留', async (t) => {
  const p = picker(t, 'buyer');
  await p.choose(taicang);
  p.input('city', '手填城市');
  p.move(taicang);
  const stale = p.startLookup();
  p.move(shanghai);
  const current = p.startLookup();
  assert.ok(stale.signal.aborted);
  await current.reply();
  await stale.reply(taicang);
  assert.deepEqual(p.values(), ['', '手填城市', '', '']);
  assert.match(p.feedback(), /未查到/);
  await p.choose(taicang);
  p.move(shanghai);
  await p.startLookup().reply(null);
  assert.deepEqual(p.values(), ['', '手填城市', '', '']);
  assert.match(p.feedback(), /查询地址失败/);
  assert.equal(p.fields.latitude.value, shanghai.location.latitude);
  assert.equal(p.fields.longitude.value, shanghai.location.longitude);
});

test('清除定位按原约定保留文字，手动输入新坐标不沿用旧点自动地址', async (t) => {
  const p = picker(t, 'seller');
  await p.choose(taicang);
  p.input('province', '人工省份');
  p.clear();
  assert.deepEqual(p.values(), ['人工省份', '苏州市', '太仓市', '站前路 1 号']);
  p.input('latitude', '31.23');
  assert.deepEqual(p.values(), ['人工省份', '', '', '']);
});
