// 任务 1.1/1.2 + UX 重做：选站比价与下单确认页（对齐 ui-previews/live-a2.html 买家视图）。
// 静态行情速览条（countUp 后停住，不走马灯）+「今日优选」推荐 hero（最低到站价、比次低省 X）；
// 报价按到站价升序，三行价格 + 口径允差 + 途损归属 + 时效 + 自提锚点；五类灰显原因不可点；
// 智能默认：默认收货站（首个可用站）、默认采购量（plannedTons 或 20 吨）、默认到站时间；
// 确认页展示预计货款（U3 与后端同式）、可用余额、400 元口径示例、自提强制按装、冻结撤单说明；
// 余额不足展示缺口与补款指引；withLoading 防重复提交。
import { element, button, formField, formatYuan } from '../ui.js';
import { countUp, entrance, pulseDot, toast, withLoading } from '../features/living.js';
import { readBuyerProfile } from './profile.js';
import { tradingRequest, TradingRequestError } from './trading-api.js';
import {
  bpLabel,
  dateLabel,
  instantFeedback,
  kgFromTons,
  moneyFen,
  noticePanel,
  pickupLabel,
  settlementBasisLabel,
  tonsLabel,
  unitPriceLabel,
  yuanLabel,
} from './trading-ui.js';

function quotesUrl(addressId, quoteId) {
  const query = new URLSearchParams({ page: 'quotes' });
  if (addressId) query.set('addressId', addressId);
  if (quoteId) query.set('quoteId', quoteId);
  return '/buyer/?' + query;
}

// ---------- 静态行情速览（重要数字停得住，绝不滚走） ----------

function statCard(label, { live = false } = {}) {
  const card = element('div', undefined, 'market-stat');
  const key = element('div', undefined, 'market-stat-key');
  if (live) key.append(pulseDot('green'));
  key.append(document.createTextNode(label));
  const value = element('div', undefined, 'market-stat-value');
  const number = element('span');
  value.append(number);
  card.append(key, value);
  return { card, number, value };
}

function marketStrip({ quotes, availableFen }) {
  const selectable = quotes.filter((item) => item.selectable);
  const prices = selectable
    .map((item) => item.deliveredFenPerTon)
    .filter((price) => Number.isSafeInteger(price));
  const lowest = prices.length ? Math.min(...prices) : null;
  const supplyKg = selectable.reduce((sum, item) => sum + (item.remainingKg ?? 0), 0);
  const strip = element('section', undefined, 'market-strip');
  strip.setAttribute('aria-label', '今日行情速览');
  const cells = [
    { label: '今日最低到站价', unit: '元/吨', live: true, target: lowest, money: true },
    { label: '可选报价', unit: '条', target: selectable.length },
    { label: '可供总量', unit: '吨', target: supplyKg / 1000 },
    { label: '我的可用余额', unit: '元', target: availableFen, money: true },
  ];
  const cards = [];
  for (const cell of cells) {
    const { card, number, value } = statCard(cell.label, { live: cell.live });
    if (cell.target == null) {
      number.textContent = '—';
    } else if (cell.money) {
      countUp(number, cell.target, { duration: 900, format: (n) => formatYuan(n) });
    } else {
      countUp(number, cell.target, {
        duration: 900,
        format: (n) => n.toLocaleString('zh-CN', { maximumFractionDigits: 3 }),
      });
    }
    value.append(element('small', ' ' + cell.unit));
    strip.append(card);
    cards.push(card);
  }
  entrance(cards, { stagger: 70, delay: 60 });
  return strip;
}

// ---------- 今日优选 hero（买方记忆点，稳定停得住） ----------

function bestHero(selectable, addressId) {
  const best = selectable[0];
  const hero = element('section', undefined, 'best-hero');
  hero.setAttribute('aria-label', '今日优选报价');
  hero.append(element('span', '✦ 今日优选 · 综合价格与可供量', 'hero-tag'));
  const row = element('div', undefined, 'hero-row');
  const info = element('div', undefined, 'hero-info');
  info.append(element('div', best.sourceSiteName, 'hero-name'));
  const runnerUp = selectable[1];
  const saving =
    runnerUp != null &&
    Number.isSafeInteger(runnerUp.deliveredFenPerTon) &&
    Number.isSafeInteger(best.deliveredFenPerTon)
      ? runnerUp.deliveredFenPerTon - best.deliveredFenPerTon
      : null;
  info.append(
    element(
      'div',
      saving != null && saving > 0
        ? '到站价本站最低，可供充足；下单前可从容比价。'
        : '本站当前最优可下单报价；下单前可从容比价。',
      'hero-why',
    ),
  );
  const facts = element('div', undefined, 'hero-facts');
  const chip = (label, strong) => {
    const node = element('span', undefined, 'hero-chip');
    node.append(document.createTextNode(label + ' '), element('b', strong));
    return node;
  };
  facts.append(
    chip('可供', tonsLabel(best.remainingKg)),
    chip('有效期至', dateLabel(best.expiresAt)),
    element(
      'span',
      best.pickupModes === 'BOTH' ? '配送 / 自提' : pickupLabel(best.pickupModes),
      'hero-chip',
    ),
  );
  if (best.contract) facts.append(chip('允差', bpLabel(best.contract.toleranceBp)));
  info.append(facts);
  const cta = element('div', undefined, 'hero-cta');
  const order = element('a', '去下单 →', 'button primary lg');
  order.href = quotesUrl(addressId, best.id);
  cta.append(order);
  info.append(cta);

  const price = element('div', undefined, 'hero-price');
  const big = element('div', undefined, 'hero-big');
  const number = element('span');
  if (Number.isSafeInteger(best.deliveredFenPerTon))
    countUp(number, best.deliveredFenPerTon, { duration: 1000, format: (n) => formatYuan(n) });
  else number.textContent = '—';
  big.append(number, element('small', ' 元/吨'));
  price.append(big);
  const selfOnly = best.pickupModes === 'SELF_PICKUP';
  price.append(
    element(
      'div',
      selfOnly
        ? '自提到站价 = 出厂价 ' + unitPriceLabel(best.exWorksFenPerTon)
        : '到站价 = 出厂 ' +
            unitPriceLabel(best.exWorksFenPerTon) +
            ' + 运费 ' +
            unitPriceLabel(best.freightFenPerTon),
      'hero-hint',
    ),
  );
  if (saving != null && saving > 0)
    price.append(element('span', '比次低省 ' + unitPriceLabel(saving), 'hero-save'));
  row.append(info, price);
  hero.append(row);
  return hero;
}

function contractStrip(contract) {
  const strip = element('section', undefined, 'panel contract-strip');
  strip.setAttribute('aria-label', '合同口径');
  if (!contract) {
    strip.append(noticePanel('未找到生效合同，请联系运营同学核实后再下单。', 'warning'));
    return strip;
  }
  strip.append(
    element('h2', '合同口径'),
    element(
      'p',
      settlementBasisLabel(contract.settlementBasis) +
        ' · 允差 ' +
        bpLabel(contract.toleranceBp) +
        ' · ' +
        contract.lossNote,
    ),
  );
  return strip;
}

function priceRows(item, pickupMode) {
  const rows = element('dl', undefined, 'quote-prices');
  const selfPickup = pickupMode === 'SELF_PICKUP';
  const freight = selfPickup ? 0 : item.freightFenPerTon;
  const delivered = selfPickup ? item.exWorksFenPerTon : item.deliveredFenPerTon;
  for (const [label, value, strong] of [
    ['出厂价', unitPriceLabel(item.exWorksFenPerTon), false],
    ['运费', freight == null ? '暂无可用线路' : unitPriceLabel(freight), false],
    ['到站价', delivered == null ? '暂无法核价' : unitPriceLabel(delivered), true],
  ]) {
    const row = element('div', undefined, strong ? 'quote-price-total' : undefined);
    row.append(element('dt', label), element('dd', value));
    rows.append(row);
  }
  return rows;
}

function quoteCard(item, addressId, { best = false } = {}) {
  const card = element('section', undefined, 'panel quote-card lv-lift');
  if (!item.selectable) card.classList.add('unavailable');
  if (best && item.selectable) card.classList.add('best');
  const heading = element('div', undefined, 'quote-card-heading');
  const name = element('h3', item.sourceSiteName);
  const badges = element('div', undefined, 'quote-card-badges');
  if (best && item.selectable) badges.append(element('span', '推荐', 'badge accent'));
  const modes = item.pickupModes === 'BOTH' ? '配送 / 自提' : pickupLabel(item.pickupModes);
  const status = element('span', undefined, item.selectable ? 'badge positive' : 'badge');
  if (item.selectable) status.append(pulseDot('green'));
  status.append(document.createTextNode(item.selectable ? '可下单' : '不可下单'));
  badges.append(status, element('span', modes, 'badge'));
  heading.append(name, badges);
  card.append(heading, element('p', item.sellerName, 'quote-seller'));
  card.append(priceRows(item, item.pickupModes === 'SELF_PICKUP' ? 'SELF_PICKUP' : 'DELIVERY'));
  const meta = element('ul', undefined, 'quote-meta');
  meta.append(
    element('li', '剩余可供量 ' + tonsLabel(item.remainingKg)),
    element('li', '有效期至 ' + dateLabel(item.expiresAt)),
    element('li', '最晚送达 ' + (item.deliverBy ? dateLabel(item.deliverBy) : '未约定')),
  );
  if (item.contract) {
    meta.append(
      element(
        'li',
        '合同口径：' +
          settlementBasisLabel(item.contract.settlementBasis) +
          ' · 允差 ' +
          bpLabel(item.contract.toleranceBp),
      ),
      element('li', item.contract.lossNote),
    );
  }
  card.append(meta);
  if (item.selfPickup) {
    const anchor = item.selfPickup.deliveryFreightAnchorFenPerTon;
    card.append(
      noticePanel(
        '自提锚点：自提到站价 = 出厂价 ' +
          unitPriceLabel(item.selfPickup.deliveredFenPerTon) +
          '。' +
          (anchor == null
            ? '该线路暂无配送运价可作对比锚点。'
            : '同线路配送运费 ' + unitPriceLabel(anchor) + '，自提找车成本低于此则更省。'),
      ),
    );
  }
  if (!item.selectable) {
    const reason = element('p', item.unavailableMessage ?? '该报价暂不可下单。', 'quote-reason');
    reason.setAttribute('role', 'note');
    card.append(reason);
    card.setAttribute('aria-disabled', 'true');
  } else {
    const order = element('a', '去下单 →', best ? 'button primary' : 'button');
    order.href = quotesUrl(addressId, item.id);
    card.append(order);
  }
  return card;
}

async function renderQuoteList({ content, params, signal }, profile) {
  let addressId = params.get('addressId') ?? '';
  // 智能默认：未指定收货站时自动落到首个可用站（URL 同步，可直接分享/回退）。
  if (!addressId && profile.deliveryAddresses.length) {
    addressId = profile.deliveryAddresses[0].id;
    params.set('addressId', addressId);
    history.replaceState(history.state, '', quotesUrl(addressId));
  }
  const panel = element('section', undefined, 'panel station-picker');
  const select = element('select');
  select.setAttribute('aria-label', '收货站（换站后重新核价）');
  select.add(new Option('请选择收货站', ''));
  for (const address of profile.deliveryAddresses) select.add(new Option(address.name, address.id));
  select.value = addressId;
  select.addEventListener('change', () => {
    location.assign(quotesUrl(select.value || null));
  });
  const field = formField('收货站（换站后重新核价）', select);
  panel.append(field);
  if (!profile.deliveryAddresses.length) {
    panel.append(noticePanel('暂无可用收货地，请先在资料页维护收货地。', 'warning'));
  }
  if (!addressId) {
    content.replaceChildren(panel, noticePanel('请先选择收货站，再按站查看报价。'));
    return;
  }
  const data = await tradingRequest(
    '/api/quotes?deliveryAddressId=' + encodeURIComponent(addressId),
    { signal },
  );
  const selectable = data.quotes.filter((item) => item.selectable);
  const strip = marketStrip({
    quotes: data.quotes,
    availableFen: profile.accountFen?.availableFen ?? null,
  });
  content.replaceChildren(strip, panel);
  content.append(
    element('p', '已按到站价升序排列，可从容比价；行情数字滚动后停住，不走马灯。', 'quotes-sub'),
  );
  if (selectable.length) content.append(bestHero(selectable, addressId));
  content.append(contractStrip(data.contract));
  const list = element('div', undefined, 'quote-list');
  list.setAttribute('aria-label', '到站价升序报价列表');
  if (!data.quotes.length) {
    const empty = element('div', undefined, 'trade-empty empty-mascot');
    empty.append(
      element('span', '🛢️', 'lv-bob'),
      element('p', '暂无卖家报价。气源正在路上，稍后刷新或联系卖家发布报价。'),
    );
    list.append(empty);
  }
  const bestId = selectable[0]?.id ?? null;
  const cards = data.quotes.map((item) => quoteCard(item, addressId, { best: item.id === bestId }));
  list.append(...cards);
  content.append(list);
  entrance(cards, { stagger: 90, delay: 120 });
}

// 本地 datetime-local 默认值（浏览器本地时区）。
function localDateTimeValue(date) {
  const pad = (value) => String(value).padStart(2, '0');
  return (
    date.getFullYear() +
    '-' +
    pad(date.getMonth() + 1) +
    '-' +
    pad(date.getDate()) +
    'T' +
    pad(date.getHours()) +
    ':' +
    pad(date.getMinutes())
  );
}

async function renderConfirmation({ content, params, signal }, profile) {
  const addressId = params.get('addressId') ?? '';
  const quoteId = params.get('quoteId') ?? '';
  const backLink = element('a', '返回报价列表重新选价', 'text-link');
  backLink.href = quotesUrl(addressId || null);
  if (!addressId) {
    content.replaceChildren(noticePanel('请先从报价列表选择收货站与报价。', 'warning'), backLink);
    return;
  }
  const data = await tradingRequest(
    '/api/quotes?deliveryAddressId=' + encodeURIComponent(addressId),
    { signal },
  );
  const quote = data.quotes.find((item) => item.id === quoteId);
  if (!quote || !quote.selectable) {
    content.replaceChildren(
      noticePanel(
        quote ? quote.unavailableMessage : '报价不存在或已下架，请返回重新选价。',
        'warning',
      ),
      backLink,
    );
    return;
  }
  const address = profile.deliveryAddresses.find((place) => place.id === addressId);
  const availableFen = profile.accountFen?.availableFen ?? null;
  const maxKg = profile.truckCapacityKg ?? 22000;

  const form = element('form', undefined, 'panel trade-form');
  form.setAttribute('aria-label', '下单确认');
  form.append(element('h2', '下单确认 · ' + quote.sourceSiteName));
  form.append(element('p', '收货站：' + (address?.name ?? addressId), 'quote-seller'));
  form.append(priceRows(quote, 'DELIVERY'));

  const grid = element('div', undefined, 'form-grid');
  const quantity = element('input');
  quantity.type = 'number';
  quantity.step = '0.001';
  quantity.min = '0.001';
  quantity.max = String(maxKg / 1000);
  quantity.required = true;
  // 智能默认：课堂计划采购量（缺省 20 吨），到站时间默认报价最晚送达（缺省 +24h）。
  quantity.value = String(profile.plannedTons ?? 20);
  const pickup = element('select');
  if (quote.pickupModes !== 'SELF_PICKUP')
    pickup.add(new Option('配送（按合同口径结算）', 'DELIVERY'));
  if (quote.pickupModes !== 'DELIVERY')
    pickup.add(new Option('自提（强制按装结算）', 'SELF_PICKUP'));
  const arrival = element('input');
  arrival.type = 'datetime-local';
  arrival.required = true;
  arrival.value = localDateTimeValue(
    quote.deliverBy ? new Date(quote.deliverBy) : new Date(Date.now() + 24 * 3600 * 1000),
  );
  grid.append(
    formField('采购量（吨，最多 3 位小数，单车上限 ' + tonsLabel(maxKg) + '）', quantity),
    formField('提货方式', pickup),
    formField('要求到站时间', arrival),
  );
  form.append(grid);
  // 即时校验须在控件挂到 .form-field 之后绑定（错误提示挂在字段内）。
  instantFeedback(quantity, (value) => {
    const kg = kgFromTons(value);
    if (kg == null) return '请填写有效数量（吨，最多 3 位小数）。';
    if (kg > maxKg) return '超过单车上限 ' + tonsLabel(maxKg) + '，请拆分多单。';
    return '';
  });

  const selfPickupNotice = noticePanel(
    '自提单强制按装结算：以装货磅单净重结算，装后途损由买家自担。',
    'danger',
  );
  selfPickupNotice.hidden = true;
  form.append(selfPickupNotice);

  const summary = element('dl', undefined, 'detail-fields confirm-summary');
  const comparison = element('section', undefined, 'basis-comparison');
  const gap = element('div');
  const result = element('p', undefined, 'form-result');
  result.setAttribute('role', 'status');
  const submit = button('提交订单并冻结货款', 'submit', 'button primary lg');
  const actions = element('div', undefined, 'form-actions');
  actions.append(submit, backLink);
  form.append(summary, comparison, gap, actions, result);
  form.append(
    noticePanel(
      '提交后预计货款将全额冻结至订单完成；待接单阶段可撤单，撤单后冻结金额全额恢复可用。',
    ),
  );

  // 同一载荷复用同一幂等键；载荷变化后重新生成，避免同键异载荷 409。
  let cachedKey = null;
  let cachedRequestId = null;

  function currentPayload() {
    const quantityKg = kgFromTons(quantity.value);
    const mode = pickup.value;
    const unitPrice = mode === 'SELF_PICKUP' ? quote.exWorksFenPerTon : quote.deliveredFenPerTon;
    const arrivalIso = arrival.value ? new Date(arrival.value).toISOString() : null;
    return { quantityKg, mode, unitPrice, arrivalIso };
  }

  function update() {
    const { quantityKg, mode, unitPrice, arrivalIso } = currentPayload();
    selfPickupNotice.hidden = mode !== 'SELF_PICKUP';
    const estimatedFen =
      quantityKg != null && unitPrice != null ? moneyFen(unitPrice, quantityKg) : null;
    const basis =
      mode === 'SELF_PICKUP' ? 'LOADED_WEIGHT' : (data.contract?.settlementBasis ?? null);
    summary.replaceChildren();
    for (const [label, value, highlight] of [
      ['采购量', quantityKg == null ? '请填写有效数量' : tonsLabel(quantityKg)],
      ['到站单价', unitPriceLabel(unitPrice)],
      ['预计货款（冻结额）', estimatedFen == null ? '—' : yuanLabel(estimatedFen), true],
      ['可用余额', availableFen == null ? '暂无资金账户' : yuanLabel(availableFen)],
      [
        '结算口径',
        settlementBasisLabel(basis) +
          (data.contract ? ' · 允差 ' + bpLabel(data.contract.toleranceBp) : ''),
      ],
      ['要求到站时间', arrivalIso ? dateLabel(arrivalIso) : '请填写时间'],
    ]) {
      const row = element('div', undefined, highlight ? 'detail-field highlight' : 'detail-field');
      row.append(element('dt', label), element('dd', value));
      summary.append(row);
    }
    // 口径对照示例：装 20 吨 / 收 19.9 吨（课堂基准 4,000 元/吨时差 400 元）。
    comparison.replaceChildren(element('h3', '两种口径金额对照（示例：装 20 吨 / 收 19.9 吨）'));
    if (unitPrice != null) {
      const loadedFen = moneyFen(unitPrice, 20000);
      const unloadedFen = moneyFen(unitPrice, 19900);
      const table = element('dl', undefined, 'detail-fields');
      for (const [label, value] of [
        ['按装结算（20 吨）', yuanLabel(loadedFen)],
        ['按卸结算（19.9 吨）', yuanLabel(unloadedFen)],
        ['两种口径差额', yuanLabel(loadedFen - unloadedFen)],
      ]) {
        const row = element('div', undefined, 'detail-field');
        row.append(element('dt', label), element('dd', value));
        table.append(row);
      }
      comparison.append(
        table,
        element(
          'p',
          mode === 'SELF_PICKUP'
            ? '自提单强制按装结算，装后损耗自担。'
            : (data.contract?.lossNote ?? '合同口径以服务端为准。'),
          'quote-seller',
        ),
      );
    }
    gap.replaceChildren();
    if (estimatedFen != null && availableFen != null && estimatedFen > availableFen) {
      gap.append(
        noticePanel(
          '可用余额不足：可用 ' +
            yuanLabel(availableFen) +
            '，预计货款 ' +
            yuanLabel(estimatedFen) +
            '，缺口 ' +
            yuanLabel(estimatedFen - availableFen) +
            '。请联系运营登记到账，补足缺口后重新提交订单。',
          'warning',
        ),
      );
    }
    const validArrival = arrivalIso != null && Date.parse(arrivalIso) > Date.now();
    submit.disabled =
      quantityKg == null || quantityKg > maxKg || !validArrival || unitPrice == null;
    submit.title = validArrival ? '' : '要求到站时间必须晚于当前时间';
  }
  for (const control of [quantity, pickup, arrival]) control.addEventListener('input', update);
  update();

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const { quantityKg, mode, arrivalIso } = currentPayload();
    if (quantityKg == null || !arrivalIso) return;
    const payload = {
      quoteId: quote.id,
      deliveryAddressId: addressId,
      quantityKg,
      requiredArrivalAt: arrivalIso,
      pickupMode: mode,
    };
    const key = JSON.stringify(payload);
    if (key !== cachedKey) {
      cachedKey = key;
      cachedRequestId = crypto.randomUUID();
    }
    result.removeAttribute('data-kind');
    result.textContent = '';
    gap.replaceChildren();
    try {
      const created = await withLoading(
        submit,
        () =>
          tradingRequest('/api/orders', {
            method: 'POST',
            body: { requestId: cachedRequestId, ...payload },
          }),
        { label: '正在提交…', event },
      );
      toast('订单已提交，预计货款已冻结');
      // 成功跳订单详情，刷新后从服务端读回同一订单。
      location.assign('/buyer/?page=orders&id=' + encodeURIComponent(created.order.id));
    } catch (error) {
      if (error instanceof TradingRequestError && error.code === 'INSUFFICIENT_BALANCE') {
        const { availableFen: available, shortfallFen, guidance } = error.details;
        gap.append(
          noticePanel(
            '下单未生效：可用余额 ' +
              yuanLabel(available) +
              '，缺口 ' +
              yuanLabel(shortfallFen) +
              '。' +
              (guidance ?? '请联系运营登记到账，补足缺口后重新提交订单。'),
            'warning',
          ),
        );
      }
      result.dataset.kind = 'error';
      result.textContent = error.message;
      toast(error.message, 'err');
    }
  });

  content.replaceChildren(form);
  entrance([form], { delay: 60 });
}

export async function renderQuotes(context) {
  const profile = await readBuyerProfile({ signal: context.signal });
  if (context.params.get('quoteId')) await renderConfirmation(context, profile);
  else await renderQuoteList(context, profile);
}
