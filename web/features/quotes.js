import { showTradeError } from './trade.js';
import { pendingPurchase, purchaseButton } from '../buyer/trade.js';
import { button, choice, dataTable, element, formatYuan, formField } from '../ui.js';

const time = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  dateStyle: 'short',
  timeStyle: 'short',
});
const price = (fen) => formatYuan(fen) + ' 元/吨';

async function api(options, query = '') {
  const response = await fetch('/api/quotes' + query, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error?.message || '报价服务暂时不可用。');
  return data;
}

function quoteRows(quotes) {
  return quotes.map((q) => {
    const state =
      q.sourceStatus !== 'ENABLED' ? '货源已停用' : q.expiresAt <= Date.now() ? '已过期' : '有效';
    return {
      name: q.sourceName,
      price: formatYuan(q.factoryFenPerTon),
      end: time.format(q.expiresAt),
      state: element('span', state, state === '有效' ? 'badge positive' : 'badge'),
    };
  });
}

export async function sellerQuotes({ sourceSites, catalogWritable }, options) {
  const { quotes } = await api(options);
  const table = dataTable({
    label: '发布记录',
    columns: [
      { key: 'name', label: '货源地' },
      { key: 'price', label: '出厂价（元/吨）', amount: true },
      { key: 'end', label: '截止时间（北京时间）' },
      { key: 'state', label: '状态' },
    ],
    rows: quoteRows(quotes),
    emptyMessage: '暂无报价，发布后可在这里查看。',
  });
  if (!catalogWritable) return [table.panel];
  if (!sourceSites.length) return [element('p', '请先在货源地页面启用一个货源地。'), table.panel];
  const form = element('form', undefined, 'panel quote-form');
  const site = choice(
    sourceSites.map((s) => ({ value: s.id, label: s.name })),
    '请选择货源地',
    'sourceSiteId',
  );
  const amount = element('input');
  const end = element('input');
  const submit = button('发布报价', 'submit', 'button primary');
  const feedback = element('div');
  feedback.setAttribute('role', 'status');
  form.append(
    formField('货源地', site),
    formField('出厂价（元/吨）', amount, {
      inputMode: 'decimal',
      required: true,
      placeholder: '例如 3800.00',
    }),
    formField('有效期至（北京时间）', end, { type: 'datetime-local', required: true }),
    submit,
    feedback,
  );
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    const value = amount.value.trim();
    if (!/^\d+(\.\d{1,2})?$/.test(value)) {
      feedback.textContent = '请填写正数，最多保留两位小数。';
      showTradeError(feedback.textContent, options.signal);
      return;
    }
    const [yuan, fen = ''] = value.split('.');
    const factoryFenPerTon = Number(yuan + fen.padEnd(2, '0'));
    const expiresAt = Date.parse(end.value + '+08:00');
    submit.disabled = true;
    feedback.textContent = '正在发布…';
    let published = false;
    try {
      await api({
        ...options,
        method: 'POST',
        headers: { ...options.headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ sourceSiteId: site.value, factoryFenPerTon, expiresAt }),
      });
      published = true;
      form.reset();
      table.update(quoteRows((await api(options)).quotes));
      feedback.textContent = '报价已发布。';
    } catch (error) {
      feedback.textContent = published
        ? '已发布，请刷新查看记录。'
        : error instanceof TypeError
          ? '连接中断，请刷新核对发布记录。'
          : error.message;
      showTradeError(
        feedback.textContent,
        options.signal,
        published || error instanceof TypeError ? '请核对发布记录' : undefined,
      );
    } finally {
      submit.disabled = false;
    }
  });
  return [form, table.panel];
}

export async function buyerQuotes(content, view, signal, reload) {
  const addresses = view.deliveryAddresses;
  const options = { signal, headers: { Authorization: 'Bearer classroom-buyer' } };
  if (pendingPurchase(content, view, options)) return;
  if (!addresses.length) {
    content.replaceChildren(element('p', '请先在资料页添加可用收货地。', 'status-panel'));
    return;
  }
  const url = new URL(location.href);
  const station = choice(
    addresses.map((a) => ({ value: a.id, label: a.name })),
    '请选择收货地',
    'deliveryAddressId',
  );
  station.value = url.searchParams.get('deliveryAddressId') || '';
  if (!station.value) station.value = addresses[0].id;
  station.addEventListener('change', () => {
    url.searchParams.set('deliveryAddressId', station.value);
    history.replaceState(history.state, '', url);
    reload();
  });
  const panel = element('section', undefined, 'panel quote-form');
  panel.append(formField('收货地', station));
  const list = element('div', '正在查询本站报价…', 'quote-list');
  list.setAttribute('aria-live', 'polite');
  content.replaceChildren(panel, list);
  try {
    const { quotes } = await api(
      { signal, headers: { Authorization: 'Bearer classroom-buyer' } },
      '?' + new URLSearchParams({ deliveryAddressId: station.value }),
    );
    if (signal.aborted) return;
    function display() {
      const active = quotes.filter((q) => q.expiresAt > Date.now());
      list.replaceChildren();
      if (!active.length) {
        list.append(element('p', '本站暂无有效报价，请切换收货地或稍后刷新。', 'status-panel'));
        return;
      }
      for (const q of active) {
        const card = element('article', undefined, 'panel quote-card');
        card.append(
          element('h2', q.sourceName),
          element('small', q.sellerName),
          element('strong', '到站价 ' + price(q.deliveredFenPerTon)),
          element('div', '出厂价 ' + price(q.factoryFenPerTon)),
          element('div', '运费 ' + price(q.freightFenPerTon)),
          element('small', '有效期至 ' + time.format(q.expiresAt) + '（北京时间）'),
        );
        if (view.catalogWritable && view.account?.active)
          card.append(purchaseButton(content, view, options, q, station, reload));
        list.append(card);
      }
      const delay = Math.min(...active.map((q) => q.expiresAt)) - Date.now();
      const timer = setTimeout(display, Math.min(delay, 2147483647));
      signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
    }
    display();
  } catch (error) {
    if (signal.aborted) return;
    const retry = button('重新加载');
    retry.addEventListener('click', reload);
    list.replaceChildren(
      element('p', error instanceof TypeError ? '无法连接报价服务。' : error.message),
      retry,
    );
  }
}
