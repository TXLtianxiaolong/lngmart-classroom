// 任务 1.1/1.2：选站比价与下单确认页。
// 报价按到站价升序（服务端排序），三行价格 + 口径允差 + 途损归属 + 时效 + 自提锚点；
// 五类灰显原因不可点；确认页展示预计货款（U3 与后端同式）、可用余额、
// 口径对照 400 元示例、自提强制按装明示、冻结与撤单说明；余额不足展示缺口与补款指引。
import { element, button, formField } from '../ui.js';
import { readBuyerProfile } from './profile.js';
import { tradingRequest, TradingRequestError } from './trading-api.js';
import {
  bpLabel,
  dateLabel,
  guardedSubmit,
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

function quoteCard(item, addressId) {
  const card = element('section', undefined, 'panel quote-card');
  if (!item.selectable) card.classList.add('unavailable');
  const heading = element('div', undefined, 'quote-card-heading');
  const name = element('h3', item.sourceSiteName);
  const modes = item.pickupModes === 'BOTH' ? '配送 / 自提' : pickupLabel(item.pickupModes);
  heading.append(
    name,
    element('span', modes, 'badge'),
    element(
      'span',
      item.selectable ? '可下单' : '不可下单',
      item.selectable ? 'badge positive' : 'badge',
    ),
  );
  card.append(heading, element('p', item.sellerName, 'quote-seller'));
  card.append(priceRows(item, item.pickupModes === 'SELF_PICKUP' ? 'SELF_PICKUP' : 'DELIVERY'));
  const meta = element('ul', undefined, 'quote-meta');
  meta.append(
    element('li', '剩余可供量：' + tonsLabel(item.remainingKg)),
    element('li', '报价有效期至：' + dateLabel(item.expiresAt)),
    element('li', '最晚送达：' + (item.deliverBy ? dateLabel(item.deliverBy) : '未约定')),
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
    const order = element('a', '去下单', 'button primary');
    order.href = quotesUrl(addressId, item.id);
    card.append(order);
  }
  return card;
}

async function renderQuoteList({ content, params, signal }, profile) {
  const addressId = params.get('addressId') ?? '';
  const panel = element('section', undefined, 'panel station-picker');
  const select = element('select');
  select.add(new Option('请选择收货站', ''));
  for (const address of profile.deliveryAddresses) select.add(new Option(address.name, address.id));
  select.value = addressId;
  if (select.selectedIndex < 0) select.value = '';
  select.addEventListener('change', () => {
    location.assign(quotesUrl(select.value || null));
  });
  panel.append(formField('收货站（换站后重新核价）', select));
  if (!profile.deliveryAddresses.length) {
    panel.append(noticePanel('暂无可用收货地，请先在资料页维护收货地。', 'warning'));
  }
  content.replaceChildren(panel);
  if (!addressId) {
    content.append(noticePanel('请先选择收货站，再按站查看报价。'));
    return;
  }
  const data = await tradingRequest(
    '/api/quotes?deliveryAddressId=' + encodeURIComponent(addressId),
    { signal },
  );
  content.append(contractStrip(data.contract));
  const list = element('div', undefined, 'quote-list');
  list.setAttribute('aria-label', '到站价升序报价列表');
  if (!data.quotes.length) {
    list.append(noticePanel('暂无卖家报价，请稍后刷新或联系卖家发布报价。'));
  }
  for (const item of data.quotes) list.append(quoteCard(item, addressId));
  content.append(list);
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
  const submit = button('提交订单并冻结货款', 'submit', 'button primary');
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
    for (const [label, value] of [
      ['采购量', quantityKg == null ? '请填写有效数量' : tonsLabel(quantityKg)],
      ['到站单价', unitPriceLabel(unitPrice)],
      ['预计货款（冻结额）', estimatedFen == null ? '—' : yuanLabel(estimatedFen)],
      ['可用余额', availableFen == null ? '暂无资金账户' : yuanLabel(availableFen)],
      [
        '结算口径',
        settlementBasisLabel(basis) +
          (data.contract ? ' · 允差 ' + bpLabel(data.contract.toleranceBp) : ''),
      ],
      ['要求到站时间', arrivalIso ? dateLabel(arrivalIso) : '请填写时间'],
    ]) {
      const row = element('div', undefined, 'detail-field');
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
    submit.disabled = quantityKg == null || !validArrival || unitPrice == null;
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
      const created = await guardedSubmit(submit, '正在提交…', () =>
        tradingRequest('/api/orders', {
          method: 'POST',
          body: { requestId: cachedRequestId, ...payload },
        }),
      );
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
    }
  });

  content.replaceChildren(form);
}

export async function renderQuotes(context) {
  const profile = await readBuyerProfile({ signal: context.signal });
  if (context.params.get('quoteId')) await renderConfirmation(context, profile);
  else await renderQuoteList(context, profile);
}
