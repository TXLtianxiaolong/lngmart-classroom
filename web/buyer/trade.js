import { quoteLive, restoreChoice, syncChoices, watchExpiry } from './quote-expiry.js';
import { button, choice, element, formField, formatYuan, settlementBasisLabel } from '../ui.js';
import { proofLinks } from '../proofs.js';
import { readPurchase, savePurchase, clearPurchase } from './order-recovery.js';

const draft = {};
let notice = '';

async function request(signal, body) {
  let response, data;
  try {
    const headers = { Authorization: 'Bearer classroom-buyer' };
    if (body) headers['Content-Type'] = 'application/json';
    response = await fetch('/api/trade', {
      method: body ? 'POST' : 'GET',
      headers,
      mode: 'same-origin',
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    data = await response.json();
  } catch {
    throw new Error(body ? '提交结果未知，请先刷新订单核对。' : '交易服务连接失败，请重试。');
  }
  if (!response.ok) {
    const error = new Error(data?.error?.message || '交易请求失败，请刷新重试。');
    error.rejected =
      response.status >= 400 &&
      response.status < 500 &&
      data?.error?.code &&
      data.error.code !== 'DUPLICATE_ORDER';
    throw error;
  }
  return data;
}

export async function readTrade(signal) {
  const data = await request(signal);
  if (!Array.isArray(data?.quotes) || !Array.isArray(data?.orders))
    throw new Error('交易资料不完整，请重新加载。');
  return data;
}

const money = (value) => formatYuan(value) + ' 元';
const price = (value) => money(value) + '/吨';
const tons = (value) => value / 1000 + ' 吨';
const date = (value) => new Date(value).toLocaleString('zh-CN', { hour12: false });
const basis = (value) => (value === 'UNLOADED_WEIGHT' ? '按卸' : '按装');

function row(label, value, highlight = false) {
  const line = element('div', undefined, 'trade-line');
  line.append(element('span', label), element('strong', value, highlight ? 'trade-value' : ''));
  return line;
}

function empty(message, text, href) {
  const panel = element('section', undefined, 'status-panel');
  panel.append(element('p', message));
  if (href) {
    const link = element('a', text, 'text-link');
    link.href = href;
    panel.append(link);
  }
  return panel;
}

function connect(form, ctx, build, onReady) {
  const feedback = element('p', undefined, 'trade-feedback');
  feedback.setAttribute('role', 'status');
  form.append(feedback);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (form.dataset.busy) return;
    let payload;
    try {
      payload = build(event.submitter);
    } catch {
      feedback.textContent = '请核对输入的采购数量和到站时间。';
      return;
    }
    if (!payload) return;
    if (payload.action === 'order') {
      try {
        savePurchase(ctx.view.buyerId, payload);
      } catch {
        feedback.textContent = '未发送订单，请允许浏览器会话存储后重试。';
        return;
      }
    }
    form.dataset.busy = 'true';
    const controls = [...form.elements].filter((control) => !control.disabled);
    for (const control of controls) control.disabled = true;
    feedback.textContent = '正在提交…';
    try {
      const result = await request(ctx.signal, payload);
      if (ctx.signal.aborted) return;
      if (payload.action === 'order') {
        if (typeof result?.id !== 'string' || !result.id) {
          ctx.load();
          return;
        }
        clearPurchase(ctx.view.buyerId, payload.requestId);
        location.assign('/buyer/?page=orders&id=' + encodeURIComponent(result.id));
      } else {
        notice = payload.orderId + ' · 操作成功';
        ctx.load();
      }
    } catch (error) {
      if (ctx.signal.aborted) return;
      feedback.textContent = error.message;
      if (payload.action === 'order') {
        // A missing response may follow a committed transaction. Keep the same
        // request key until we have reconciled it with the server's order list.
        if (!error.rejected) {
          ctx.load();
          return;
        }
        try {
          clearPurchase(ctx.view.buyerId, payload.requestId);
          const latest = await readTrade(ctx.signal);
          if (ctx.signal.aborted) return;
          const match = latest.quotes.find(
            (q) => q.id === payload.quoteId && q.addressId === payload.addressId,
          );
          const changed =
            match &&
            (match.deliveredFenPerTon !== payload.deliveredFenPerTon ||
              match.settlementBasis !== payload.settlementBasis);
          if (!onReady || !match || changed) {
            draft.changed =
              changed &&
              (match.settlementBasis !== payload.settlementBasis ? '新计量约定' : '新价');
            restoreDraft(payload);
            notice = error.message;
            ctx.load();
            return;
          }
        } catch {
          feedback.append(' 请刷新后核对报价和订单。');
        }
      }
      delete form.dataset.busy;
      for (const control of controls) control.disabled = false;
      onReady?.();
    }
  });
}

function restoreDraft(payload) {
  draft.addressId = payload.addressId;
  draft.quoteId = payload.quoteId;
  draft.quantity = payload.weightKg / 1000;
  const instant = new Date(payload.arrivalAt);
  draft.arrival = new Date(instant.getTime() - instant.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
}

function pendingPanel(ctx, payload) {
  const { view, trade } = ctx;
  const found = trade.orders.find(
    (o) => o.buyerId === view.buyerId && o.requestId === payload.requestId,
  );
  const panel = element('section', undefined, 'panel trade-card');
  panel.append(
    element('h2', found ? '上次采购已生成订单' : '上次下单结果待核对'),
    row(
      '收货地',
      view.deliveryAddresses.find((a) => a.id === payload.addressId)?.name ?? payload.addressId,
    ),
    row('采购数量', tons(payload.weightKg)),
    row('到站价', price(payload.deliveredFenPerTon)),
    row('结算方式', settlementBasisLabel(payload.settlementBasis)),
    row('要求到站', date(payload.arrivalAt)),
  );
  const link = element('a', found ? '查看原订单' : '查看全部订单', 'button');
  link.href = '/buyer/?page=orders' + (found ? '&id=' + encodeURIComponent(found.id) : '');
  if (found) {
    panel.append(row('原订单号', found.id), row('订单状态', found.status), link);
  } else {
    const retry = element('form', undefined, 'trade-stack');
    retry.append(button('按原请求重试', 'submit', 'button primary'));
    connect(retry, ctx, () => payload);
    panel.append(
      element('p', '暂未查到原订单。重试将使用上次的请求编号，防止重复冻结。'),
      retry,
      link,
    );
  }
  const another = button('另购一单', 'button');
  another.addEventListener('click', () => {
    if (!found && !confirm('原订单可能仍在处理中。确认已核对订单，并另发一笔采购？')) return;
    clearPurchase(view.buyerId, payload.requestId);
    restoreDraft(payload);
    draft.changed = false;
    ctx.load();
  });
  (panel.querySelector('form') ?? panel).append(another);
  return panel;
}

function quotePage(ctx) {
  const { view, trade } = ctx;
  try {
    const pending = readPurchase(view.buyerId);
    if (pending) return [pendingPanel(ctx, pending)];
  } catch {
    return [empty('请先核对订单并检查浏览器会话存储。', '查看订单', '/buyer/?page=orders')];
  }
  if (!view.deliveryAddresses.length)
    return [empty('暂无可用收货地，请先核对买家资料。', '查看资料', '/buyer/')];
  const station = choice(
    view.deliveryAddresses.map((a) => ({ value: a.id, label: a.name })),
    '选择收货地',
    'addressId',
  );
  station.value =
    view.deliveryAddresses.find((a) => a.id === draft.addressId)?.id ??
    view.deliveryAddresses[0].id;
  const header = element('section', undefined, 'panel trade-card trade-station');
  station.setAttribute('form', 'purchase');
  header.append(
    formField('收货地', station),
    row('可用余额', view.account ? view.account.available + ' 元' : '暂无账户'),
  );
  const results = element('div', undefined, 'trade-stack');

  let dispose = () => {};
  ctx.signal.addEventListener('abort', () => dispose(), { once: true });
  function show() {
    dispose();
    draft.addressId = station.value;
    const quotes = trade.quotes.filter((q) => q.addressId === station.value && quoteLive(q));
    if (!quotes.length) {
      results.replaceChildren(empty('本站暂无有效配送报价，请切换收货地或稍后刷新。'));
      return;
    }
    const form = element('form', undefined, 'trade-layout');
    form.id = 'purchase';
    const list = element('div', undefined, 'trade-stack');
    const order = element('div', undefined, 'panel trade-card');
    const quantity = element('input');
    const arrival = element('input');
    const estimate = row('预计货款', '—', true);
    const submit = button(
      draft.changed ? '确认' + draft.changed + '并下单' : '确认下单',
      'submit',
      'button primary',
    );
    const choices = [];
    const expiryHint = element('p', undefined, 'trade-feedback');
    expiryHint.setAttribute('role', 'status');
    let selected = restoreChoice(quotes, draft.quoteId);
    if (!selected) expiryHint.textContent = '原报价已不可选，请重新选择。';
    function calculate() {
      if (selected) draft.quoteId = selected.id;
      draft.quantity = quantity.value;
      const kg = Math.round(quantity.valueAsNumber * 1000);
      let amount = '—';
      if (quoteLive(selected) && kg > 0 && Number.isSafeInteger(kg) && quantity.validity.valid) {
        const fen = Number((BigInt(kg) * BigInt(selected.deliveredFenPerTon) + 500n) / 1000n);
        if (Number.isSafeInteger(fen)) amount = money(fen);
      }
      estimate.lastChild.textContent = amount;
      submit.disabled = Boolean(form.dataset.busy) || amount === '—';
    }
    for (const q of quotes) {
      const item = element('label', undefined, 'panel trade-card trade-quote');
      const radio = element('input');
      Object.assign(radio, {
        type: 'radio',
        name: 'quoteId',
        value: q.id,
        checked: selected === q,
      });
      choices.push({ quote: q, radio });
      radio.addEventListener('change', () => {
        selected = q;
        expiryHint.textContent = '';
        calculate();
      });
      const heading = element('span', q.sourceName, 'trade-heading');
      heading.prepend(radio);
      item.append(
        heading,
        row('到站价', price(q.deliveredFenPerTon), true),
        row('出厂价', price(q.priceFenPerTon)),
        row('运费', price(q.freightFenPerTon)),
        row('结算方式', settlementBasisLabel(q.settlementBasis)),
        row('有效至', date(q.expiresAt)),
      );
      list.append(item);
    }
    order.append(
      element('h2', '核对采购信息'),
      formField('采购数量（吨）', quantity, {
        type: 'number',
        name: 'weightTons',
        min: '0.001',
        step: '0.001',
        required: true,
        value: draft.quantity ?? view.plannedTons,
      }),
      formField('要求到站时间', arrival, {
        type: 'datetime-local',
        name: 'arrivalAt',
        required: true,
        value: draft.arrival ?? '',
      }),
      estimate,
      expiryHint,
      submit,
    );
    quantity.addEventListener('input', calculate);
    arrival.addEventListener('input', () => {
      draft.arrival = arrival.value;
    });
    function updateAvailability(at = Date.now()) {
      const before = selected;
      const state = syncChoices(choices, selected, at, Boolean(form.dataset.busy));
      selected = state.selected;
      if (!state.available) expiryHint.textContent = '本站报价均已过期，请切换收货地或刷新。';
      else if (before && !selected) expiryHint.textContent = '所选报价已过期，请重新选择。';
      calculate();
    }
    dispose = watchExpiry(quotes, updateAvailability);
    form.append(list, order);
    connect(
      form,
      ctx,
      () => {
        updateAvailability();
        if (!selected || submit.disabled) return null;
        const body = {
          action: 'order',
          quoteId: selected.id,
          addressId: station.value,
          deliveredFenPerTon: selected.deliveredFenPerTon,
          settlementBasis: selected.settlementBasis,
          weightKg: Math.round(quantity.valueAsNumber * 1000),
          arrivalAt: new Date(arrival.value).toISOString(),
        };
        return { ...body, requestId: crypto.getRandomValues(new Uint32Array(4)).join('-') };
      },
      updateAvailability,
    );
    order.append(form.lastChild);
    results.replaceChildren(form);
  }
  station.addEventListener('change', () => {
    draft.changed = false;
    delete draft.quoteId;
    show();
  });
  show();
  return [header, results];
}

function recordPanel(r, order) {
  const panel = element('details', undefined, 'trade-record');
  panel.open = r.version === order.version;
  const state = r.reason
    ? r.buyerConfirmed
      ? '买家确认已失效'
      : '已退回'
    : r.sellerConfirmed
      ? '双方已确认 · 扣款依据'
      : r.buyerConfirmed
        ? '买家已确认'
        : '待核对';
  panel.append(
    element('summary', 'V' + r.version + ' · ' + state),
    row('车次', r.trip),
    row('装货凭证', r.loadProof),
    row('实装量', tons(r.loadedKg)),
    row('卸货凭证', r.unloadProof),
    row('实收量', tons(r.unloadedKg)),
    row(
      '结算量（' + basis(order.settlementBasis) + '）',
      tons(order.settlementBasis === 'UNLOADED_WEIGHT' ? r.unloadedKg : r.loadedKg),
    ),
    row('结算金额', money(r.amountFen), true),
  );
  proofLinks(panel, order.id, r.version, 'buyer');
  if (r.reason) panel.append(row('退回原因', r.reason));
  return panel;
}

function orderPanel(o, ctx) {
  const panel = element('article', undefined, 'panel trade-card');
  const heading = element('h2', o.id, 'trade-heading');
  heading.append(element('span', o.status, o.status === '已完成' ? 'badge positive' : 'badge'));
  panel.append(
    heading,
    element('strong', o.sourceName + ' → ' + o.addressName),
    row('要求到站', date(o.arrivalAt)),
    row('采购数量', tons(o.weightKg)),
    row('到站价', price(o.deliveredFenPerTon)),
    row('结算方式', settlementBasisLabel(o.settlementBasis)),
    row('预计货款', money(o.estimatedFen)),
    row('本单冻结', money(o.reservedFen)),
  );
  if (o.status === '已完成') panel.append(row('实际扣款', money(o.settledFen), true));
  if (o.status === '履约中')
    panel.append(element('p', '请按订单号和车次向卖家交接验封、卸货和签收原件。'));
  for (const record of [...o.records].sort((a, b) => b.version - a.version)) {
    panel.append(recordPanel(record, o));
  }
  const current = o.records.find((r) => r.version === o.version);
  if (o.status === '待卖家确认' && current.amountFen > o.reservedFen) {
    panel.append(
      element(
        'p',
        '结算额超过本单冻结 ' +
          money(current.amountFen - o.reservedFen) +
          '，请核对可用余额。如需补款，请注明订单号和版本 V' +
          o.version +
          '，由运营登记。',
      ),
    );
  }
  const form = element('form', undefined, 'trade-stack');
  if (o.status === '已接单') {
    if (o.cancelBy === 'buyer') {
      panel.append(element('p', '已提出取消，等待卖家同意。发车后申请失效。'));
      return panel;
    }
    form.append(
      element(
        'p',
        o.cancelBy === 'seller'
          ? '卖家已提出取消，同意后将释放本单冻结。'
          : '双方同意后才能取消，发车后申请失效。',
      ),
      button(o.cancelBy === 'seller' ? '同意取消' : '申请取消', 'submit'),
    );
    connect(form, ctx, () => ({ action: 'cancel', orderId: o.id, version: o.version }));
  } else if (o.status === '待买家确认') {
    const reason = element('input');
    const confirm = button('确认收货 · V' + o.version, 'submit', 'button primary');
    confirm.formNoValidate = true;
    const correction = button('退回更正', 'submit');
    form.append(
      formField('退回原因（仅退回时填写）', reason, {
        required: true,
        pattern: '.*\\S.*',
        name: 'reason',
      }),
      correction,
      confirm,
    );
    connect(form, ctx, (control) => ({
      orderId: o.id,
      version: o.version,
      ...(control === confirm
        ? { action: 'confirm' }
        : { action: 'return', reason: reason.value.trim() }),
    }));
  } else return panel;
  panel.append(form);
  return panel;
}

export function renderTrade(ctx) {
  const { content, active, trade } = ctx;
  if (active === 'quotes') content.replaceChildren(...quotePage(ctx));
  else if (!trade.orders.length)
    content.replaceChildren(
      empty('暂无订单，请先选择配送报价。', '查看报价', '/buyer/?page=quotes'),
    );
  else {
    const id = new URLSearchParams(location.search).get('id');
    const orders = [...trade.orders].sort((a, b) => Number(b.id === id) - Number(a.id === id));
    const grid = element('div', undefined, 'trade-layout');
    grid.append(...orders.map((o) => orderPanel(o, ctx)));
    content.replaceChildren(grid);
  }
  if (notice) {
    const feedback = element('p', notice, 'panel trade-card');
    feedback.setAttribute('role', 'status');
    content.prepend(feedback);
    notice = '';
  }
}
