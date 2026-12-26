import { element as el } from '../ui.js';
import { api, amount, dateTime, parseTons, parseYuan, tons, yuan } from './client.js';
import {
  group,
  title,
  link,
  field,
  empty,
  facts,
  action,
  submit,
  review,
  select,
  badge,
  retryBlock,
} from './components.js';

function timeInput(hours) {
  const date = new Date(Date.now() + hours * 3600000);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
function contactFields(person) {
  return group(
    'tx-fields',
    field('联系人', 'contactName', {
      value: person.contactName,
      maxLength: 40,
      autocomplete: 'name',
      placeholder: '收货人姓名',
    }),
    field('联系电话', 'contactPhone', {
      type: 'tel',
      value: person.contactPhone,
      maxLength: 24,
      autocomplete: 'tel',
      placeholder: '手机或座机号码',
    }),
  );
}
function destination(id) {
  return '/delivery-addresses/' + encodeURIComponent(id) + '/contact';
}
export function contactCard(id, writable, options) {
  const panel = group('panel tx-panel');
  async function load() {
    panel.replaceChildren(title('默认收货联系人', 'person'), el('p', '正在读取…'));
    try {
      const person = await api(options, destination(id));
      panel.lastChild.remove();
      if (!writable) {
        panel.append(
          facts([
            ['联系人', person.contactName || '未设置'],
            ['电话', person.contactPhone || '未设置'],
          ]),
        );
        return;
      }
      const form = el('form', undefined, 'tx-form');
      form.append(contactFields(person), el('small', '新订单会自动带入，可在下单时单独修改。'));
      submit(form, '保存联系人', options, async (value) => {
        await api(options, destination(id), value, 'PUT');
        const saved = await api(options, destination(id));
        form.elements.contactName.value = saved.contactName;
        form.elements.contactPhone.value = saved.contactPhone;
        return '默认联系人已保存';
      });
      panel.append(form);
    } catch (e) {
      if (!options.signal.aborted) panel.replaceChildren(retryBlock(e, load));
    }
  }
  load();
  return panel;
}

export async function publish(data, options) {
  const { quotes } = await api(options, '/quotes');
  const list = group('panel tx-panel');
  const form = el('form', undefined, 'tx-form');
  const aside = group('panel tx-panel', title('新建报价', 'tag'), form);
  if (!data.tradeWritable) aside.append(empty('当前实例仅供查看。'));
  else if (!data.sourceSites.length)
    aside.append(empty('启用货源地后即可发布报价。', link('查看货源地', '/?page=sources')));
  else {
    form.append(
      select(
        '货源地',
        'sourceSiteId',
        data.sourceSites.map((s) => [s.id, s.name]),
      ),
      field('出厂价（元/吨）', 'price', { inputMode: 'decimal', placeholder: '输入每吨价格' }),
      field('有效期至', 'expiresAt', {
        type: 'datetime-local',
        value: timeInput(24),
        min: timeInput(0),
      }),
      el('small', '买家选站后，将按出厂价加该线路运费查看到站价。'),
    );
    submit(form, '发布报价', options, async (value) => {
      const price = parseYuan(value.price);
      if (!price) throw new Error('出厂价必须大于零。');
      const q = await api(options, '/quotes', {
        sourceSiteId: value.sourceSiteId,
        exFactoryFenPerTon: price,
        expiresAt: new Date(value.expiresAt).toISOString(),
      });
      const latest = await api(options, '/quotes');
      draw(latest.quotes);
      form.elements.price.value = '';
      return q.sourceSiteName + ' · 已发布';
    });
  }
  let all = false;
  function draw(rows) {
    const valid = rows.filter((q) => q.active);
    const toggle = action(all ? '仅看有效' : '全部记录', () => {
      all = !all;
      draw(rows);
    });
    list.replaceChildren(title(all ? '全部报价' : '有效报价', 'receipt', toggle));
    const shown = all ? rows : valid;
    if (!shown.length)
      list.append(empty('暂无' + (all ? '' : '有效') + '报价，请先发布一条货源报价。'));
    for (const q of shown)
      list.append(
        group(
          'tx-row',
          group(
            'tx-stack',
            el('strong', q.sourceSiteName),
            el('small', '截止 ' + dateTime(q.expiresAt)),
          ),
          group(
            'tx-stack tx-end',
            el('strong', yuan(q.exFactoryFenPerTon) + '/吨'),
            badge(q.active ? '报价中' : '已失效', q.active),
          ),
        ),
      );
  }
  draw(quotes);
  return [group('tx-split', aside, list)];
}

function checkout(data, options, station, q, person, back) {
  const panel = group('panel tx-panel', title('确认采购', 'order', action('返回选价', back)));
  const form = el('form', undefined, 'tx-form');
  const account = data.account;
  const head = group(
    'tx-price',
    el('small', '到站价'),
    el('strong', yuan(q.priceFenPerTon) + '/吨'),
  );
  panel.append(
    head,
    facts([
      ['货源地', q.sourceSiteName],
      ['收货地', station.name],
      ['详细地址', station.address],
      ['报价截止', dateTime(q.expiresAt)],
    ]),
  );
  if (
    !account ||
    account.status !== 'ACTIVE' ||
    data.contract?.settlementBasis !== 'LOADED_WEIGHT'
  ) {
    panel.append(
      empty(
        '采购需要正常的资金账户和按装结算合同，请先核对资料。',
        link('查看买家资料', '/buyer/'),
      ),
    );
    return panel;
  }
  if (data.fundsRestricted) {
    panel.append(
      empty(
        '运营正在核实到账，暂时不能新下单。原订单和冻结记录仍可查看。',
        link('查看我的订单', '/buyer/?page=orders'),
      ),
    );
    return panel;
  }
  const summary = group('tx-bill');
  summary.setAttribute('aria-live', 'polite');
  form.append(
    group(
      'tx-fields',
      field('采购量（吨）', 'weight', {
        inputMode: 'decimal',
        value: String(data.scenario.plannedTons),
      }),
      field('要求到站时间', 'arrival', { type: 'datetime-local', min: timeInput(0) }),
    ),
    contactFields(person),
    el('small', '联系人仅用于本单，卖家接单后可查看。'),
    summary,
  );
  const estimate = () => amount(q.priceFenPerTon, parseTons(form.elements.weight.value));
  function calculate() {
    try {
      const cost = estimate();
      const gap = cost - account.availableFen;
      summary.replaceChildren(
        facts([
          ['可用余额', yuan(account.availableFen)],
          ['预计冻结', el('strong', yuan(cost))],
        ]),
      );
      if (gap > 0)
        summary.append(
          group(
            'tx-stack error',
            el('span', '还差 ' + yuan(gap) + '，请联系运营核实到账后重新查价。'),
            action('重新查价', () => location.reload()),
          ),
        );
      else summary.append(el('small', '下单后可用 ' + yuan(-gap) + '，按实际装货净重结算。'));
    } catch (e) {
      summary.replaceChildren(el('small', e.message, 'error'));
    }
  }
  form.elements.weight.addEventListener('input', calculate);
  calculate();
  submit(form, '核对订单', options, async (value) => {
    const expected = estimate();
    if (!expected) throw new Error('采购量与预计金额应大于零。');
    if (expected > account.availableFen) throw new Error('余额不足，本次未下单。');
    if (Date.parse(value.arrival) <= Date.now()) throw new Error('请选择未来的到站时间。');
    if (
      !(await review(
        '确认下单',
        [
          ['收货地', station.name],
          ['货源地', q.sourceSiteName],
          ['到站价', yuan(q.priceFenPerTon) + '/吨'],
          ['采购量', tons(parseTons(value.weight))],
          ['到站时间', dateTime(value.arrival)],
          ['收货人', value.contactName + ' ' + value.contactPhone],
          ['下单冻结', yuan(expected)],
        ],
        '确认下单并冻结',
        options.signal,
      ))
    )
      return;
    const result = await api(options, '/orders', {
      quoteId: q.id,
      deliveryAddressId: station.id,
      stationVersion: station.updatedAt,
      priceFenPerTon: q.priceFenPerTon,
      orderedKg: parseTons(value.weight),
      estimatedFen: expected,
      arrivalDueAt: new Date(value.arrival).toISOString(),
      contactName: value.contactName,
      contactPhone: value.contactPhone,
    });
    location.assign('/buyer/?page=orders&order=' + encodeURIComponent(result.id));
    return '订单已创建，正在打开订单…';
  });
  panel.append(form);
  return panel;
}

export async function purchase(data, options) {
  const stations = data.deliveryAddresses;
  if (!stations.length)
    return [empty('暂无可用收货地，先在资料页添加收货地。', link('前往资料页', '/buyer/'))];
  const choice = select(
    '收货地',
    'deliveryAddressId',
    stations.map((s) => [s.id, s.name]),
  );
  const picker = choice.querySelector('select');
  const origin = new URL(location.href);
  const target = origin.searchParams.get('station');
  if (stations.some((s) => s.id === target)) picker.value = target;
  const address = el('small');
  const filter = group('panel tx-panel tx-station', choice, address);
  const list = group('tx-stack');
  let batch;
  async function load() {
    batch?.abort();
    batch = new AbortController();
    const selected = { ...options, signal: AbortSignal.any([options.signal, batch.signal]) };
    const station = stations.find((s) => s.id === picker.value);
    origin.searchParams.set('station', station.id);
    history.replaceState(history.state, '', origin);
    address.textContent = station.address;
    list.replaceChildren(el('div', '正在核对线路与报价…', 'status-panel'));
    const find = async (q) => {
      list.replaceChildren(el('div', '正在读取联系人和余额…', 'status-panel'));
      try {
        const [person, fresh] = await Promise.all([
          api(selected, destination(station.id)),
          api(selected, '/bootstrap'),
        ]);
        if (selected.signal.aborted) return;
        const current = fresh.deliveryAddresses.find((s) => s.id === station.id);
        if (!current || current.updatedAt !== station.updatedAt)
          throw new Error('收货地已变更，请刷新页面核对。');
        const view = checkout(fresh, selected, current, q, person, load);
        list.replaceChildren(view);
        view.scrollIntoView({ block: 'start' });
      } catch (e) {
        if (!selected.signal.aborted) list.replaceChildren(retryBlock(e, load));
      }
    };
    try {
      const { quotes } = await api(
        selected,
        '/quotes?deliveryAddressId=' + encodeURIComponent(station.id),
      );
      if (selected.signal.aborted) return;
      quotes.sort((a, b) => a.priceFenPerTon - b.priceFenPerTon);
      list.replaceChildren(
        title('到站报价', 'tag', el('small', quotes.length + ' 条 · 价格从低到高')),
      );
      if (!quotes.length)
        list.append(empty('这个收货地暂无有效报价，请换站或稍后重查。', action('重新查价', load)));
      for (const q of quotes) {
        const purchase = action('选价下单', () => find(q), true);
        if (!data.tradeWritable) {
          purchase.disabled = true;
          purchase.textContent = '仅供查看';
        }
        list.append(
          group(
            'panel tx-panel tx-offer',
            group(
              'tx-stack',
              el('h3', q.sourceSiteName),
              el('small', q.sellerName + ' · ' + dateTime(q.expiresAt) + ' 截止'),
            ),
            group(
              'tx-stack',
              el('strong', yuan(q.priceFenPerTon) + '/吨', 'tx-main-price'),
              el(
                'small',
                '出厂价 ' +
                  yuan(q.exFactoryFenPerTon) +
                  '/吨 + 运费 ' +
                  yuan(q.freightFenPerTon) +
                  '/吨',
              ),
            ),
            purchase,
          ),
        );
      }
    } catch (e) {
      if (!selected.signal.aborted) list.replaceChildren(retryBlock(e, load));
    }
  }
  picker.addEventListener('change', load);
  await load();
  return [filter, list];
}
