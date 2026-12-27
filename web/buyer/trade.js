import { button, element, formField, formatYuan, settlementBasisLabel } from '../ui.js';
import { infoCard } from '../features/location-display.js';
import { toBuyerView } from './profile.js';

const buyerHeaders = { Authorization: 'Bearer classroom-buyer' };
const orderDraftKey = 'lngmart.buyer.pending-order';
const statuses = {
  PENDING: '待接单',
  ACCEPTED: '已接单',
  IN_TRANSIT: '履约中',
  BUYER_CONFIRM: '待买家确认',
  SELLER_CONFIRM: '待卖家确认',
  COMPLETE: '已完成',
  REJECTED: '已拒单',
};
const dateFormat = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  dateStyle: 'medium',
  timeStyle: 'short',
});
const tonsFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 3 });
let pendingOrder;
let submittingOrder = false;

function money(fen, unit = '元') {
  return Number.isSafeInteger(fen) ? formatYuan(fen) + ' ' + unit : '—';
}

function tons(kg) {
  return Number.isSafeInteger(kg) ? tonsFormat.format(kg / 1000) + ' 吨' : '—';
}

function beijingTime(iso) {
  const time = new Date(iso).getTime();
  return iso && Number.isFinite(time) ? dateFormat.format(time) : '—';
}

function message(text, kind = 'status') {
  const node = element('p', text, 'status-panel');
  node.dataset.kind = kind;
  node.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  return node;
}

function feedback(node, text, kind) {
  node.replaceChildren(message(text, kind));
}

async function request(path, { signal, body, binary = false } = {}) {
  const response = await fetch(path, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(10000)].filter(Boolean)),
    mode: 'same-origin',
    redirect: 'error',
    method: body === undefined ? 'GET' : 'POST',
    headers:
      body === undefined ? buyerHeaders : { ...buyerHeaders, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    const error = new Error(data?.error?.message ?? '课堂服务未能完成请求，请重试。');
    error.definitive = response.status < 500 && data?.error != null;
    throw error;
  }
  return binary ? response.blob() : response.json();
}

async function tradeProfile(signal) {
  const payload = await request('/api/bootstrap', { signal });
  const view = toBuyerView(payload);
  if (!view) throw new Error('返回的买家资料不完整，请核对课堂服务后重试。');
  return { ...view, tradeWritable: payload.tradeWritable === true };
}

function loadDraft() {
  if (pendingOrder !== undefined) return pendingOrder;
  try {
    const value = JSON.parse(sessionStorage.getItem(orderDraftKey));
    pendingOrder = typeof value?.requestKey === 'string' ? value : null;
  } catch {
    pendingOrder = null;
  }
  return pendingOrder;
}

function saveDraft(value) {
  pendingOrder = value;
  try {
    if (value) sessionStorage.setItem(orderDraftKey, JSON.stringify(value));
    else sessionStorage.removeItem(orderDraftKey);
  } catch {
    // Keep the request key in memory when session storage is unavailable.
  }
}

function orderLink(id) {
  const link = element('a', '查看订单 ' + id, 'button');
  link.href = '/buyer/?' + new URLSearchParams({ page: 'orders', id });
  return link;
}

function formButtons(form, status, control) {
  const actions = element('div', undefined, 'form-actions');
  actions.append(control);
  form.append(actions, status);
}

async function sendOrder(payload, controls, status, signal, onSuccess, onFailure) {
  if (submittingOrder) return;
  submittingOrder = true;
  for (const control of controls) control.disabled = true;
  feedback(status, '正在提交采购订单…', 'loading');
  try {
    const data = await request('/api/orders', { signal, body: payload });
    const id = data.order?.id ?? data.id ?? data.orderId;
    if (!id) throw new Error('下单响应缺少订单号');
    saveDraft(null);
    signal?.throwIfAborted();
    const done = message('订单已提交，预计货款已冻结。');
    done.append(document.createTextNode(' '), orderLink(id));
    status.replaceChildren(done);
    onSuccess();
  } catch (error) {
    if (error.definitive) saveDraft(null);
    if (signal?.aborted) return;
    feedback(
      status,
      error.definitive ? error.message : '暂时无法确认下单结果。请重试本次提交以查回结果。',
      'error',
    );
    onFailure(error.definitive === true);
  } finally {
    submittingOrder = false;
  }
}

function decimalTonsToKg(value) {
  if (!/^\d+(?:\.\d{1,3})?$/.test(value)) return null;
  const [whole, fraction = ''] = value.split('.');
  const kg = Number(whole) * 1000 + Number(fraction.padEnd(3, '0'));
  return Number.isSafeInteger(kg) && kg > 0 ? kg : null;
}

function quoteCard(quote, location, canWrite, plannedTons, signal, onUnknown) {
  const card = infoCard(
    quote.sourceSiteName,
    [
      ['出厂价', money(quote.priceFenPerTon, '元/吨')],
      ['每吨运费', money(quote.freightFenPerTon, '元/吨')],
      ['到站价', money(quote.deliveredFenPerTon, '元/吨')],
      ['有效截止（北京时间）', beijingTime(quote.expiresAt)],
    ],
    'tag',
  );
  if (!canWrite) return card;

  const choose = button('按此报价下单', 'button', 'button primary');
  const form = element('form', undefined, 'buyer-trade-form');
  form.hidden = true;
  const quantity = element('input');
  const arrival = element('input');
  const estimated = element('p', undefined, 'buyer-trade-estimate');
  estimated.setAttribute('aria-live', 'polite');
  const status = element('div');
  const submit = button('提交订单', 'submit', 'button primary');
  form.append(
    formField('采购重量（吨）', quantity, {
      type: 'text',
      inputMode: 'decimal',
      required: true,
      value: String(plannedTons),
      maxLength: 16,
    }),
    formField('要求到站时间（北京时间）', arrival, { type: 'datetime-local', required: true }),
    estimated,
  );
  formButtons(form, status, submit);
  function showEstimate() {
    const kg = decimalTonsToKg(quantity.value);
    const fen = kg ? (BigInt(kg) * BigInt(quote.deliveredFenPerTon) + 500n) / 1000n : null;
    estimated.textContent =
      fen && fen <= BigInt(Number.MAX_SAFE_INTEGER)
        ? '预计货款 ' + money(Number(fen))
        : '请输入有效采购重量，最多三位小数。';
  }
  quantity.addEventListener('input', showEstimate);
  showEstimate();
  choose.addEventListener('click', () => {
    if (loadDraft()) {
      onUnknown();
      return;
    }
    choose.hidden = true;
    form.hidden = false;
    quantity.focus();
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (submittingOrder || signal?.aborted) return;
    if (loadDraft()) {
      onUnknown();
      return;
    }
    const quantityKg = decimalTonsToKg(quantity.value);
    const arrivalTime = new Date(arrival.value + '+08:00').getTime();
    if (!quantityKg || !Number.isFinite(arrivalTime) || arrivalTime <= Date.now()) {
      feedback(status, '请填写有效的采购重量及未来的到站时间。', 'error');
      return;
    }
    const payload = {
      quoteId: quote.id,
      deliveryAddressId: location.id,
      quantityKg,
      arrivalAt: new Date(arrivalTime).toISOString(),
      deliveredFenPerTon: quote.deliveredFenPerTon,
      requestKey: crypto.randomUUID(),
    };
    saveDraft(payload);
    void sendOrder(
      payload,
      [quantity, arrival, submit],
      status,
      signal,
      () => {
        quantity.closest('label').hidden = true;
        arrival.closest('label').hidden = true;
        estimated.hidden = true;
        submit.hidden = true;
      },
      (definitive) => {
        if (!definitive) {
          onUnknown();
          form.hidden = true;
          choose.hidden = false;
          return;
        }
        quantity.disabled = false;
        arrival.disabled = false;
        submit.disabled = false;
      },
    );
  });
  card.append(choose, form);
  return card;
}

async function renderQuotes(content, signal) {
  const profile = await tradeProfile(signal);
  signal?.throwIfAborted();
  const { deliveryAddresses, tradeWritable, plannedTons } = profile;
  const panel = element('section', undefined, 'panel detail-card');
  const result = element('div', undefined, 'buyer-trade-list');
  const recovery = element('div', undefined, 'buyer-trade-recovery');
  const location = element('select');
  function showPending() {
    const draft = loadDraft();
    if (!draft) return;
    const status = element('div');
    const retry = button('查询或重试上次提交', 'button', 'button primary');
    retry.addEventListener('click', () => {
      void sendOrder(
        draft,
        [retry],
        status,
        signal,
        () => {
          retry.hidden = true;
        },
        (definitive) => {
          retry.disabled = false;
          retry.hidden = definitive;
        },
      );
    });
    recovery.replaceChildren(
      message('上一笔订单的提交结果待确认。请先查回结果，再提交新订单。'),
      retry,
      status,
    );
  }

  for (const address of deliveryAddresses) location.add(new Option(address.name, address.id));
  location.disabled = deliveryAddresses.length === 0;
  panel.append(formField('收货站', location));
  content.replaceChildren(recovery, panel, result);
  recovery.hidden = !tradeWritable || !loadDraft();
  function showRecovery() {
    recovery.hidden = false;
    showPending();
    recovery.scrollIntoView({ block: 'nearest' });
  }
  if (!recovery.hidden) showPending();
  let lookup;
  async function loadQuotes() {
    lookup?.abort();
    lookup = new AbortController();
    const requestSignal = AbortSignal.any([signal, lookup.signal].filter(Boolean));
    const site = deliveryAddresses.find(({ id }) => id === location.value);
    if (!site) {
      result.replaceChildren(message('暂无可用收货站，请在资料页添加收货地。'));
      return;
    }
    result.replaceChildren(message('正在读取本站报价…', 'loading'));
    try {
      const { quotes } = await request(
        '/api/quotes?' +
          new URLSearchParams({
            deliveryAddressId: site.id,
          }),
        { signal: requestSignal },
      );
      requestSignal.throwIfAborted();
      result.replaceChildren(
        ...(quotes.length
          ? quotes.map((quote) =>
              quoteCard(quote, site, tradeWritable, plannedTons, signal, showRecovery),
            )
          : [message('该收货站暂无可用报价，请切换站点或稍后重试。')]),
      );
    } catch (error) {
      if (requestSignal.aborted) return;
      const retry = button('重新查价');
      retry.addEventListener('click', loadQuotes);
      result.replaceChildren(message(error.message || '读取报价失败，请重试。', 'error'), retry);
    }
  }
  location.addEventListener('change', loadQuotes);
  await loadQuotes();
}

function orderPath(id) {
  return '/api/orders/' + encodeURIComponent(id);
}

function proofButton(order, kind, signal, status) {
  const label = kind === 'loaded' ? '装货磅单' : '卸货磅单';
  const download = button('下载' + label);
  download.addEventListener('click', async () => {
    download.disabled = true;
    try {
      const path =
        orderPath(order.id) + '/proofs/' + encodeURIComponent(order.version) + '/' + kind;
      const blob = await request(path, { signal, binary: true });
      signal?.throwIfAborted();
      const extension = { 'image/png': 'png', 'image/jpeg': 'jpg', 'application/pdf': 'pdf' }[
        blob.type
      ];
      if (!extension) throw new Error('磅单格式无法识别，请联系卖家核对。');
      const file = element('a');
      file.href = URL.createObjectURL(blob);
      file.download = label + '.' + extension;
      file.click();
      setTimeout(() => URL.revokeObjectURL(file.href), 3000);
      feedback(status, label + '已提交下载。', 'status');
    } catch (error) {
      if (!signal?.aborted) feedback(status, error.message || '磅单下载失败，请重试。', 'error');
    } finally {
      download.disabled = false;
    }
  });
  return download;
}

function orderCard(order, canWrite, signal, reload) {
  const version = order.version;
  const fields = [
    ['订单状态', element('span', statuses[order.status] ?? '待核对', 'badge')],
    ['货源地', order.sourceSiteName],
    ['收货站', order.deliveryAddressName],
    ['配送地址', order.deliveryAddress],
    ['要求到站（北京时间）', beijingTime(order.arrivalAt)],
    ['采购重量', tons(order.quantityKg)],
    ['出厂价', money(order.priceFenPerTon, '元/吨')],
    ['每吨运费', money(order.freightFenPerTon, '元/吨')],
    ['订单到站价', money(order.deliveredFenPerTon, '元/吨')],
    ['预计货款', money(order.expectedFen)],
    ['结算方式', settlementBasisLabel(order.settlementBasis)],
  ];
  if (order.rejectReason) fields.push(['拒单原因', order.rejectReason]);
  if (order.returnReason) fields.push(['退回原因', order.returnReason]);
  if (version > 0)
    fields.push(
      ['凭证版本', String(version)],
      ['装货量', tons(order.loadedKg)],
      ['卸货量', tons(order.unloadedKg)],
      [
        '装卸差量',
        tons(
          Number.isSafeInteger(order.loadedKg) && Number.isSafeInteger(order.unloadedKg)
            ? order.loadedKg - order.unloadedKg
            : null,
        ),
      ],
      ['结算量', tons(order.settlementKg)],
      ['结算金额', money(order.settlementFen)],
    );
  const card = infoCard(order.id, fields, 'order');
  if (order.shortfallFen > 0) {
    card.append(message('本单待补款 ' + money(order.shortfallFen) + '，到账后由卖家继续结算。'));
  }
  const feedbackArea = element('div');
  if (version > 0) {
    const proofs = element('div', undefined, 'form-actions');
    proofs.append(
      proofButton(order, 'loaded', signal, feedbackArea),
      proofButton(order, 'unloaded', signal, feedbackArea),
    );
    card.append(proofs);
  }
  if (order.status === 'BUYER_CONFIRM' && canWrite) {
    const form = element('form', undefined, 'buyer-trade-form');
    const reason = element('textarea');
    const confirm = button('确认收货', 'button', 'button primary');
    const sendBack = button('退回凭证', 'submit');
    const actions = element('div', undefined, 'form-actions');
    actions.append(confirm, sendBack);
    form.append(formField('凭证有误时填写退回原因', reason, { maxLength: 200, rows: 2 }), actions);
    card.append(form);

    async function act(action, extra, success) {
      if (confirm.disabled) return;
      confirm.disabled = sendBack.disabled = true;
      try {
        await request(orderPath(order.id) + '/' + action, {
          signal,
          body: { version, ...extra },
        });
      } catch (error) {
        if (!signal?.aborted) {
          feedback(
            feedbackArea,
            error.definitive ? error.message : '暂时无法确认操作结果，请刷新订单再核对。',
            'error',
          );
          confirm.disabled = sendBack.disabled = false;
        }
        return;
      }
      if (!signal?.aborted) await reload(success);
    }
    confirm.addEventListener('click', () => {
      void act('buyer-confirm', {}, '收货已确认，等待卖家确认结算。');
    });
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (!reason.value.trim()) {
        feedback(feedbackArea, '请填写退回原因。', 'error');
        reason.focus();
        return;
      }
      void act('return', { reason: reason.value.trim() }, '凭证已退回，等待卖家更正。');
    });
  }
  card.append(feedbackArea);
  return card;
}

async function renderOrders(content, signal) {
  const currentId = new URLSearchParams(location.search).get('id');
  const status = element('div');
  const list = element('div', undefined, 'buyer-trade-list');
  content.replaceChildren(status, list);
  async function load(success) {
    feedback(status, success ?? '正在读取订单…', success ? 'status' : 'loading');
    try {
      const [{ orders }, profile] = await Promise.all([
        request('/api/orders', { signal }),
        tradeProfile(signal),
      ]);
      signal?.throwIfAborted();
      const visible = currentId ? orders.filter(({ id }) => id === currentId) : orders;
      const cards = visible.map((order) => orderCard(order, profile.tradeWritable, signal, load));
      list.replaceChildren(
        ...(cards.length ? cards : [message(currentId ? '该订单不可查看。' : '暂无订单。')]),
      );
      if (currentId) {
        const back = element('a', '查看全部订单', 'text-link');
        back.href = '/buyer/?page=orders';
        list.prepend(back);
      }
      if (!success) status.replaceChildren();
    } catch (error) {
      if (signal?.aborted) return;
      const retry = button('重新加载');
      retry.addEventListener('click', () => load(success));
      const failure = message(error.message || '读取订单失败，请重试。', 'error');
      status.replaceChildren(...(success ? [message(success)] : []), failure, retry);
    }
  }
  await load();
}

export async function renderBuyerTrade(tab, content, { signal } = {}) {
  if (tab === 'quotes') return renderQuotes(content, signal);
  return renderOrders(content, signal);
}
