import { button, element, formatYuan } from '../ui.js';
import { tradeRequest } from './trade-client.js';
import { affordableKg, tonsText, expectedFen, timeFromBeijing, timeText } from './trade-values.js';
import {
  checkedTime,
  refreshWhileVisible,
  facts,
  field,
  message,
  resultLine,
  runAction,
  section,
  selectField,
} from './trade-ui.js';

const pendingKey = 'lngmart-pending-order-v1';

export function orderRequest(content, existing = null, createId = () => crypto.randomUUID()) {
  const fingerprint = JSON.stringify(content);
  if (existing?.fingerprint === fingerprint && typeof existing.requestId === 'string')
    return existing;
  return { fingerprint, requestId: createId(), content };
}

export function validPending(value) {
  if (!value || typeof value !== 'object') return false;
  if (
    typeof value.requestId !== 'string' ||
    !value.requestId.trim() ||
    value.requestId.length > 150
  )
    return false;
  const content = value.content;
  if (!content || typeof content !== 'object' || Array.isArray(content)) return false;
  if (
    Object.keys(content).length !== 4 ||
    !['quoteId', 'deliveryAddressId', 'quantityTons', 'requestedArrivalAt'].every(
      (key) => typeof content[key] === 'string' && content[key].trim(),
    )
  )
    return false;
  try {
    expectedFen(0, content.quantityTons);
    if (!Number.isFinite(Date.parse(content.requestedArrivalAt))) return false;
    return value.fingerprint === JSON.stringify(content);
  } catch {
    return false;
  }
}

function readPending() {
  try {
    const stored = JSON.parse(sessionStorage.getItem(pendingKey));
    if (validPending(stored)) return stored;
    sessionStorage.removeItem(pendingKey);
    return null;
  } catch {
    return null;
  }
}

function savePending(value) {
  try {
    if (value) sessionStorage.setItem(pendingKey, JSON.stringify(value));
    else sessionStorage.removeItem(pendingKey);
  } catch {
    /* The in-memory request remains valid when browser storage is unavailable. */
  }
}

export async function showBuyerQuotes(view, options) {
  const panel = section(
    '按收货站查价',
    '到站价已含每吨运费。下单时冻结预计货款，最终按合同计量和锁定资料结算。',
  );
  const reasons = {
    NO_ROUTE: '没有启用的配送线路，请更换收货站或联系课堂管理员配置线路。',
    NO_CONTRACT: '暂无可用合同，请核对企业资质和合同计量条款。',
    UNPUBLISHED: '可配送货源尚未发布报价，请等待卖家发布或切换收货站。',
    EXPIRED: '本站报价已过期，请等待卖家重新发布或切换收货站。',
  };
  const address = selectField(
    'deliveryAddressId',
    '收货站',
    view.deliveryAddresses.map((row) => [row.id, row.name]),
  );
  const list = element('div', undefined, 'trade-quote-list');
  const result = resultLine();
  const retry = button('重新查价');
  const search = element('form', undefined, 'trade-form');
  const actions = element('div', undefined, 'form-actions');
  const query = button('查询本站报价', 'submit', 'button primary');
  actions.append(query, retry);
  search.append(address.node, actions, result);
  panel.append(search);
  const selection = section('核对采购要求');
  selection.hidden = true;
  let pending = readPending();
  const recovery = section('上一笔下单结果待核对', '先查询原请求。查询不会创建订单或冻结货款。');
  const recoverResult = resultLine();
  const retryError = resultLine();
  panel.append(retryError);
  const summaryPending = element('div');
  const recover = button('使用原请求核对订单');
  const resend = button('确认重新下单并冻结货款', 'button', 'button primary');
  const abandon = button('不再重试，返回查价');
  recovery.append(recover, summaryPending, recoverResult, resend, abandon);
  panel.append(recovery);
  let sending = false;
  function resetRecovery() {
    recovery.hidden = !pending;
    resend.hidden = true;
    abandon.hidden = true;
    summaryPending.replaceChildren();
    recoverResult.textContent = '';
  }
  resetRecovery();
  function clearPending() {
    pending = null;
    savePending(null);
    resetRecovery();
  }
  function openOrder(order) {
    if (!order?.id) throw new Error('订单信息不完整，请重新核对。');
    clearPending();
    location.href = '/buyer/?' + new URLSearchParams({ page: 'orders', id: order.id });
  }
  async function sendPending() {
    if (sending || !pending) return;
    sending = true;
    resetRecovery();
    recovery.hidden = true;
    const request = pending;
    try {
      const { order } = await tradeRequest('/api/orders', options, {
        method: 'POST',
        body: {
          ...request.content,
          requestId: request.requestId,
          confirmedFenPerTon: request.price,
        },
      });
      openOrder(order);
    } catch (error) {
      if ([400, 401, 403, 404, 409, 413, 415].includes(error.status)) clearPending();
      else {
        resetRecovery();
        recover.focus();
      }
      throw error;
    } finally {
      sending = false;
    }
  }
  recover.addEventListener('click', () =>
    runAction(recover, recoverResult, async () => {
      if (sending || !pending) return;
      resetRecovery();
      clearError();
      message(recoverResult, '正在查询原请求…');
      const { order } = await tradeRequest(
        '/api/orders?' + new URLSearchParams({ requestId: pending.requestId }),
        options,
      );
      if (order) return openOrder(order);
      if (order !== null) throw new Error('查询结果不完整，请刷新后再核对。');
      const { content, price } = pending;
      const station = view.deliveryAddresses.find((row) => row.id === content.deliveryAddressId);
      abandon.hidden = false;
      if (!station || !Number.isSafeInteger(price) || price < 0) {
        message(
          recoverResult,
          '暂未查到原订单，原站点或价格信息不完整。请查看订单列表后重新查价。',
          true,
        );
        return;
      }
      summaryPending.replaceChildren(
        facts([
          ['收货站', station.name],
          ['采购数量', content.quantityTons + ' 吨'],
          ['要求到站时间', timeText(content.requestedArrivalAt)],
          ['原到站单价', formatYuan(price) + ' 元/吨'],
          ['预计冻结', formatYuan(expectedFen(price, content.quantityTons)) + ' 元'],
        ]),
      );
      message(
        recoverResult,
        '暂未查到原订单。确认重试将使用原请求号创建订单并冻结货款。放弃重试不会撤销已送达的请求。',
      );
      resend.hidden = false;
    }),
  );
  abandon.addEventListener('click', () => {
    if (sending || recover.disabled) return;
    clearPending();
    orderResult.textContent = '';
    message(result, '已停止重试。请先查看订单列表，确认原请求未成交后再采购。');
  });
  resend.addEventListener('click', () =>
    runAction(resend, retryError, async () => {
      if (recover.disabled || resend.hidden) return;
      try {
        await sendPending();
      } finally {
        void refreshBalance();
      }
    }),
  );
  let epoch = 0;
  let quote;
  const quantity = field('quantityTons', '采购数量（吨）', {
    inputMode: 'decimal',
    placeholder: '最多三位小数',
  });
  const arrival = field('requestedArrivalAt', '要求到站时间（北京时间）', {
    type: 'datetime-local',
  });
  const form = element('form', undefined, 'trade-form');
  const grid = element('div', undefined, 'form-grid');
  grid.append(quantity.node, arrival.node);
  const summary = element('div');
  const amount = element('p', '请填写采购数量以核对预计货款。', 'trade-amount');
  amount.setAttribute('aria-live', 'polite');
  const capacity = element('strong');
  const funding = element('p', undefined, 'trade-funding');
  funding.setAttribute('aria-live', 'polite');
  let available = view.account?.active ? view.account.availableFen : null;
  const orderResult = resultLine();
  const submit = button('确认采购并冻结货款', 'submit', 'button primary');
  const orderActions = element('div', undefined, 'form-actions');
  orderActions.append(submit);
  form.append(grid, amount, funding, orderActions, orderResult);
  selection.append(summary, form);
  const balance = element(
    'span',
    view.account ? view.account.available + ' 元（' + checkedTime() + '）' : '暂无账户',
  );
  const refreshBalance = refreshWhileVisible(
    options.signal,
    async () => {
      const { account } = await tradeRequest('/api/bootstrap', options);
      available = account?.status === 'ACTIVE' ? account.availableFen : null;
      updateAmount();
      balance.textContent = account
        ? formatYuan(account.availableFen) + ' 元（' + checkedTime() + '）'
        : '暂无账户';
    },
    () => {
      available = null;
      updateAmount();
      balance.textContent = '余额更新失败，请重新查价。';
    },
  );
  function clearError() {
    orderResult.textContent = '';
    retryError.textContent = '';
  }
  arrival.input.addEventListener('input', clearError);
  function updateAmount() {
    if (!quote) return;
    const price = quote.deliveredFenPerTon;
    const known = Number.isSafeInteger(available) && available >= 0;
    const limit = known ? affordableKg(available, price) : null;
    capacity.textContent = !known
      ? '请核对账户状态和余额'
      : limit === null
        ? '零单价，不受余额限制'
        : tonsText(limit) + ' 吨';
    funding.textContent = '';
    if (!quantity.input.value) {
      amount.textContent = '请填写采购数量以核对预计货款。';
      return;
    }
    try {
      const expected = expectedFen(price, quantity.input.value);
      amount.textContent = '预计货款 ' + formatYuan(expected) + ' 元';
      if (!known) return;
      const rest = available - expected;
      funding.dataset.kind = rest < 0 ? 'error' : 'success';
      funding.textContent =
        rest < 0
          ? '可用余额不足，还差 ' + formatYuan(-rest) + ' 元。请减少数量或联系运营登记到账。'
          : '冻结后可用余额 ' + formatYuan(rest) + ' 元';
    } catch (error) {
      amount.textContent = error.message;
    }
  }
  quantity.input.addEventListener('input', () => {
    clearError();
    updateAmount();
  });
  function select(offer) {
    clearError();
    quote = offer;
    selection.hidden = false;
    summary.replaceChildren(
      facts([
        ['收货站', view.deliveryAddresses.find((row) => row.id === address.input.value)?.name],
        ['货源地', offer.sourceSiteName],
        ['本站到站价', formatYuan(offer.deliveredFenPerTon) + ' 元/吨'],
        ['有效截止时间', timeText(offer.validUntil)],
        ['当前可用余额', balance],
        ['按余额最多可购', capacity],
      ]),
    );
    updateAmount();
    quantity.input.focus({ preventScroll: true });
    selection.scrollIntoView({ block: 'start' });
  }
  async function loadQuotes() {
    clearError();
    const requestEpoch = ++epoch;
    if (requestEpoch > 1) void refreshBalance();
    selection.hidden = true;
    message(result, '正在查价…');
    quote = null;
    list.replaceChildren(element('p', '正在按本站读取报价…', 'trade-note'));
    if (!address.input.value) {
      result.textContent = '';
      list.replaceChildren(element('p', '请先选择本企业收货站。', 'trade-note'));
      return;
    }
    const url = new URL(location.href);
    url.searchParams.set('deliveryAddressId', address.input.value);
    history.replaceState(history.state, '', url);
    try {
      const { quotes, stations = [] } = await tradeRequest(
        '/api/quotes?' +
          new URLSearchParams({ deliveryAddressId: address.input.value, includeStations: '1' }),
        options,
      );
      if (requestEpoch !== epoch || options.signal?.aborted) return;
      list.replaceChildren();
      const stats = new Map(stations.map((s) => [s.deliveryAddressId, s]));
      for (const [index, station] of view.deliveryAddresses.entries()) {
        const summary = stats.get(station.id);
        address.input.options[index + 1].textContent =
          station.name + (summary ? '（' + summary.count + ' 条报价）' : '');
      }
      if (!quotes.length) {
        const reason = stats.get(address.input.value)?.reason;
        list.append(
          element(
            'p',
            '本站暂无可用报价。' + (reasons[reason] ?? '可更换收货站或等待卖家发布。'),
            'trade-note',
          ),
        );
      }
      for (const offer of quotes) {
        const card = section(offer.sourceSiteName);
        card.append(
          facts([
            ['出厂价', formatYuan(offer.factoryFenPerTon) + ' 元/吨'],
            ['每吨运费', formatYuan(offer.freightFenPerTon) + ' 元/吨'],
            ['到站价（含运费）', formatYuan(offer.deliveredFenPerTon) + ' 元/吨'],
            ['有效截止时间', timeText(offer.validUntil)],
          ]),
        );
        const choose = button(
          offer.selectable === false ? '当前不可选' : '选择此报价',
          'button',
          'button primary',
        );
        choose.disabled = offer.selectable === false;
        choose.addEventListener('click', () => select(offer));
        card.append(choose);
        list.append(card);
      }
      message(
        result,
        `本站查到 ${quotes.length} 条报价。` +
          (quotes.length > 1 ? '已按到站价从低到高排列。' : ''),
      );
    } catch (error) {
      if (requestEpoch !== epoch || options.signal?.aborted) return;
      list.replaceChildren();
      view.deliveryAddresses.forEach((station, i) => {
        address.input.options[i + 1].textContent = station.name;
      });
      throw error;
    }
  }
  search.addEventListener('submit', (event) => {
    event.preventDefault();
    runAction(query, result, loadQuotes);
  });
  retry.addEventListener('click', () => runAction(query, result, loadQuotes));
  address.input.addEventListener('change', () => {
    loadQuotes().catch((error) => {
      if (!options.signal?.aborted) message(result, error.message, true);
    });
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    runAction(submit, orderResult, async () => {
      if (!quote) throw new Error('请先重新选择本站有效报价。');
      expectedFen(quote.deliveredFenPerTon, quantity.input.value);
      const content = {
        quoteId: quote.id,
        deliveryAddressId: address.input.value,
        quantityTons: quantity.input.value,
        requestedArrivalAt: timeFromBeijing(arrival.input.value),
      };
      if (pending) throw new Error('上一笔下单结果尚未核对，请先查询原请求。');
      pending = { ...orderRequest(content), price: quote.deliveredFenPerTon };
      savePending(pending);
      const controls = [
        quantity.input,
        arrival.input,
        query,
        retry,
        address.input,
        ...list.querySelectorAll('button'),
      ];
      const previous = controls.map((c) => c.disabled);
      for (const control of controls) control.disabled = true;
      try {
        await sendPending();
      } finally {
        controls.forEach((control, index) => {
          control.disabled = previous[index];
        });
        void refreshBalance();
      }
    });
  });
  const savedAddress =
    new URLSearchParams(location.search).get('deliveryAddressId') ??
    pending?.content?.deliveryAddressId;
  if (view.deliveryAddresses.some((row) => row.id === savedAddress))
    address.input.value = savedAddress;
  else if (view.deliveryAddresses.length) address.input.value = view.deliveryAddresses[0].id;
  await loadQuotes().catch((error) => {
    if (!options.signal?.aborted) message(result, error.message, true);
  });
  return [panel, list, selection];
}
