import { element, button, formField, settlementBasisLabel } from '../ui.js';
import {
  api,
  money,
  tons,
  action,
  statusText,
  fileData,
  evidencePanel,
  statusTag,
  copyButton,
} from '../trade.js';
import { readBuyerProfile } from './profile.js';

function card(...items) {
  const box = element('section', undefined, 'tr-card purchase-card');
  box.append(...items);
  return box;
}

function link(page, label) {
  const a = element('a', label, 'text-link');
  a.href = '/buyer/?' + new URLSearchParams({ page });
  return a;
}

function notice() {
  const box = element('div', undefined, 'purchase-notice');
  box.setAttribute('role', 'status');
  box.tabIndex = -1;
  return box;
}

function facts(entries) {
  const list = element('dl', undefined, 'purchase-facts');
  for (const [label, value] of entries) {
    const row = element('div');
    row.append(element('dt', label), element('dd', value));
    list.append(row);
  }
  return list;
}

const yuan = (fen) => (Number.isSafeInteger(fen) ? money(fen) + ' 元' : '待核对');
const weight = (kg) => (Number.isSafeInteger(kg) ? tons(kg) + ' 吨' : '待提交');
const time = (value) =>
  new Date(value).toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' });

function kilograms(input) {
  const text = input.value.trim();
  if (!/^\d+(\.\d{1,3})?$/.test(text)) return null;
  const [whole, fraction = ''] = text.split('.');
  const kg = Number(whole + fraction.padEnd(3, '0'));
  return kg > 0 && Number.isSafeInteger(kg) ? kg : null;
}

function tonsField(label, input, name) {
  return formField(label + '（吨）', input, {
    name,
    required: true,
    inputMode: 'decimal',
    placeholder: '例如 20.000…',
    autocomplete: 'off',
    spellcheck: false,
  });
}

// A committed write must never be replayed just because its follow-up read failed.
async function commit(scope, feedback, save, showResult, signal) {
  const refresh = document.getElementById('refresh');
  if (signal.aborted) return;
  if (refresh.disabled) {
    feedback.dataset.kind = 'error';
    feedback.textContent = '请等待当前提交完成后再操作。';
    return;
  }
  const controls = scope.querySelectorAll(
    'input:enabled,select:enabled,button:enabled,textarea:enabled',
  );
  const lock = (disabled) => {
    for (const control of controls) control.disabled = disabled;
  };
  refresh.disabled = true;
  lock(true);
  feedback.dataset.kind = 'info';
  feedback.textContent = '正在提交…';
  let saved;
  try {
    saved = await save();
    if (signal.aborted) return;
    feedback.dataset.kind = 'success';
    feedback.textContent = '提交成功，正在核对订单 ' + saved.orderNo + '…';
    const fresh = await api('buyer', '/orders/' + encodeURIComponent(saved.orderNo));
    if (!signal.aborted) await showResult(fresh);
  } catch (error) {
    if (signal.aborted) return;
    if (saved) {
      feedback.dataset.kind = 'warning';
      feedback.replaceChildren(
        '订单 ' + saved.orderNo + ' 已提交，暂时无法读取最新结果。',
        link('orders', '重新查看订单'),
      );
    } else {
      feedback.dataset.kind = 'error';
      feedback.textContent = error.message;
      if ([401, 403, 409].includes(error.status)) {
        const retry = button('刷新并重新核对');
        retry.onclick = () => refresh.click();
        feedback.append(retry);
      } else lock(false);
    }
    feedback.focus();
  } finally {
    if (!signal.aborted) refresh.disabled = false;
  }
}

function checkout(scope, quote, site, state, signal) {
  const form = element('form', undefined, 'purchase-stack');
  const qty = element('input');
  qty.value = String(state.view.plannedTons);
  const arrival = element('input');
  const preview = notice();
  const feedback = notice();
  const submit = button('提交订单并冻结货款', 'submit', 'primary');
  const update = button('刷新余额');
  const controls = element('div', undefined, 'tr-row');
  controls.append(submit, update);
  const fields = element('div', undefined, 'tr-grid');
  fields.append(
    tonsField('采购数量', qty, 'plannedTons'),
    formField('要求到站时间（北京时间）', arrival, {
      type: 'datetime-local',
      name: 'requiredArrivalAt',
      required: true,
      autocomplete: 'off',
    }),
  );
  form.append(
    element('h3', quote.sourceName + ' → ' + site.name),
    element('p', site.address, 'tr-muted'),
    fields,
    preview,
    controls,
    feedback,
  );
  const arrivalTime = () => Date.parse(arrival.value + '+08:00');
  function calculate() {
    const view = state.view;
    const kg = kilograms(qty);
    const estimate = kg && Number((BigInt(kg) * BigInt(quote.deliveredFenPerTon) + 500n) / 1000n);
    const balance = view.availableFen;
    let issue = '';
    if (Date.parse(quote.expiresAt) <= Date.now()) issue = '报价已过期，请刷新后重新选价。';
    else if (!kg) issue = '请输入大于零的吨数，最多 3 位小数。';
    else if (!Number.isSafeInteger(estimate) || estimate <= 0)
      issue = '预计货款超出可用范围，请核对数量。';
    else if (!view.buyerApproved || !view.contract?.active || !view.account?.active)
      issue = '请在资料页核对企业审核、合同和账户状态。';
    else if (balance < estimate)
      issue = '可用余额不足，还差 ' + yuan(estimate - balance) + '。请联系运营登记到账后刷新余额。';
    else if (arrival.value && !(arrivalTime() > Date.now()))
      issue = '请选择晚于当前时间的要求到站时间。';
    preview.replaceChildren(
      facts([
        ['到站价（元/吨）', money(quote.deliveredFenPerTon)],
        ['预计冻结', yuan(estimate)],
        ['可用余额', yuan(balance)],
      ]),
      element(
        'p',
        issue || view.contract.settlementBasis + ' · 下单仅冻结货款，双方确认后扣款。',
        issue ? 'purchase-error' : 'tr-muted',
      ),
    );
    submit.disabled = !!issue || update.disabled;
    return !issue;
  }
  update.onclick = async () => {
    update.disabled = true;
    submit.disabled = true;
    feedback.dataset.kind = 'info';
    feedback.textContent = '正在读取余额…';
    try {
      const latest = await readBuyerProfile({ signal });
      if (signal.aborted) return;
      state.view = latest;
      feedback.dataset.kind = 'success';
      feedback.textContent = '余额与采购资质已更新。';
    } catch (error) {
      if (signal.aborted) return;
      feedback.dataset.kind = 'error';
      feedback.textContent = error.message;
    } finally {
      update.disabled = false;
      calculate();
    }
  };
  form.oninput = () => {
    delete feedback.dataset.kind;
    feedback.replaceChildren();
    calculate();
  };
  form.onsubmit = (event) => {
    event.preventDefault();
    if (!calculate() || submit.disabled) return;
    const body = {
      quoteId: quote.quoteId,
      deliveryAddressId: site.id,
      plannedKg: kilograms(qty),
      requiredArrivalAt: new Date(arrivalTime()).toISOString(),
      deliveredFenPerTon: quote.deliveredFenPerTon,
    };
    commit(
      scope,
      feedback,
      () => api('buyer', '/orders', body),
      async (order) => {
        const balances = await readBuyerProfile({ signal });
        if (signal.aborted) return;
        const success = card(
          element('h2', '下单成功 · ' + statusText(order.status)),
          element('p', '订单号 ' + order.orderNo),
          facts([
            ['本单冻结', yuan(order.reservedFen)],
            ['账户总额', balances.account ? balances.account.total + ' 元' : '待核对'],
            ['账户冻结', balances.account ? balances.account.reserved + ' 元' : '待核对'],
            ['可用余额', yuan(balances.availableFen)],
          ]),
          link('orders', '查看我的订单'),
        );
        scope.replaceChildren(success);
        success.tabIndex = -1;
        success.focus();
      },
      signal,
    );
  };
  calculate();
  return form;
}

export function renderQuotes(content, view, signal) {
  const scope = element('div', undefined, 'trade purchase-stack');
  const sites = view.deliveryAddresses;
  // 换报价或换站后沿用最近一次“刷新余额”读回的资料。
  const state = { view };
  const initialParams = new URLSearchParams(location.search);
  let restoreQuote = initialParams.get('quoteId');
  if (!sites.length) {
    scope.append(card(element('h2', '暂无可用收货地'), link('profile', '前往资料页核对收货地')));
    content.replaceChildren(scope);
    return;
  }
  const select = element('select');
  for (const site of sites) select.add(new Option(site.name, site.id));
  const wantedSite = sites.findIndex((site) => site.id === initialParams.get('deliveryAddressId'));
  if (wantedSite >= 0) select.selectedIndex = wantedSite;
  const results = element('div', undefined, 'purchase-stack');
  scope.append(
    card(
      formField('收货地', select, { name: 'deliveryAddressId' }),
      element('p', '按到站价从低到高排列，已含运费。', 'tr-muted'),
    ),
    results,
  );
  content.replaceChildren(scope);
  let sequence = 0;
  const syncQuoteUrl = (site, quoteId = null) => {
    const url = new URL(location.href);
    url.searchParams.set('page', 'quotes');
    url.searchParams.set('deliveryAddressId', site.id);
    if (quoteId) url.searchParams.set('quoteId', quoteId);
    else url.searchParams.delete('quoteId');
    history.replaceState(history.state, '', url);
  };
  async function search() {
    const current = ++sequence;
    const site = sites[select.selectedIndex];
    const status = notice();
    status.textContent = '正在查询配送报价…';
    results.replaceChildren(status);
    try {
      const quotes = await api(
        'buyer',
        '/quotes?' + new URLSearchParams({ deliveryAddressId: site.id }),
      );
      if (signal.aborted || current !== sequence) return;
      const valid = quotes
        .filter((q) => q.active && Date.parse(q.expiresAt) > Date.now())
        .sort((a, b) => a.deliveredFenPerTon - b.deliveredFenPerTon);
      if (!valid.length) {
        if (restoreQuote) {
          syncQuoteUrl(site);
          restoreQuote = null;
        }
        status.replaceChildren(
          card(
            element('h2', '本站暂无有效报价'),
            element('p', '请切换收货地，或待卖家发布有效线路的报价后刷新。', 'tr-muted'),
          ),
        );
        return;
      }
      results.replaceChildren();
      const opened = [];
      for (const q of valid) {
        const choose = button('选择报价');
        const header = element('div', undefined, 'purchase-header');
        header.append(
          element('h2', q.sourceName),
          element('strong', '到站 ' + money(q.deliveredFenPerTon) + ' 元/吨', 'tr-price'),
        );
        const pricing = element(
          'p',
          '出厂价 ' +
            money(q.factoryFenPerTon) +
            ' 元/吨　运费 ' +
            money(q.freightFenPerTon) +
            ' 元/吨',
        );
        const row = element('div', undefined, 'purchase-header');
        row.append(element('span', '有效至 ' + time(q.expiresAt), 'tr-muted'), choose);
        const panel = card(header, pricing, row);
        panel.classList.add('purchase-quote');
        const open = (focus) => {
          for (const other of results.querySelectorAll('.purchase-quote')) {
            other.classList.remove('is-selected');
          }
          for (const old of results.querySelectorAll('form')) old.remove();
          for (const other of results.querySelectorAll('button')) {
            other.hidden = false;
          }
          const form = checkout(scope, q, site, state, signal);
          panel.classList.add('is-selected');
          panel.append(form);
          choose.hidden = true;
          syncQuoteUrl(site, q.quoteId);
          if (focus) form.querySelector('input').focus();
        };
        choose.onclick = () => open(true);
        opened.push({ id: q.quoteId, open });
        results.append(panel);
      }
      if (restoreQuote) {
        const target = opened.find((item) => item.id === restoreQuote);
        if (target) target.open(false);
        else syncQuoteUrl(site);
        restoreQuote = null;
      }
    } catch (error) {
      if (signal.aborted || current !== sequence) return;
      const retry = button('重新查价');
      retry.onclick = search;
      status.replaceChildren(element('p', error.message, 'purchase-error'), retry);
    }
  }
  select.onchange = () => {
    restoreQuote = null;
    syncQuoteUrl(sites[select.selectedIndex]);
    search();
  };
  search();
}

function nextStep(order) {
  switch (order.status) {
    case 'PENDING_ACCEPTANCE':
      return '货款已冻结，等待卖家接单。';
    case 'ACCEPTED':
      return '卖家已接单，等待发车。';
    case 'IN_TRANSIT':
      return order.unloadedKg == null
        ? '到站验封、卸货并过磅后，提交卸货磅单。请留存签收记录。'
        : '卸货资料已提交，等待卖家汇总两地磅单。';
    case 'CORRECTION_REQUIRED':
      return '等待卖家补正重提。如卸货资料有误，可先更正本方凭证。货款仍冻结。';
    case 'PENDING_BUYER':
      return '请核对第 ' + order.revision + ' 版磅单和结算量。确认收货后保持冻结，卖家确认时扣款。';
    case 'PENDING_SELLER':
      return '已确认收货，等待卖家确认。货款仍冻结，尚未扣款。';
    case 'AWAITING_FUNDS':
      return order.shortfallFen === 0
        ? '款项已足额，等待卖家再次确认结算。'
        : '还需补款 ' +
            yuan(order.shortfallFen) +
            '。请向运营提供本单订单号登记专用补款，补足后由卖家再次确认。尚未扣款。';
    case 'CLOSED':
      return '卖家已拒单，本单已解冻 ' + yuan(order.estimatedFen) + '，未扣款。';
    case 'COMPLETED':
      return '双方已确认，已释放本单全部冻结并扣款。';
    default:
      return '请刷新核对订单状态。';
  }
}

function nextTone(order) {
  if (order.status === 'COMPLETED') return 'success';
  if (order.status === 'CLOSED') return 'neutral';
  if (order.status === 'AWAITING_FUNDS') return order.shortfallFen > 0 ? 'danger' : 'warning';
  if (['PENDING_BUYER', 'CORRECTION_REQUIRED', 'PENDING_SELLER'].includes(order.status))
    return 'warning';
  return 'info';
}

function unloading(order, run, feedback) {
  const form = element('form', undefined, 'purchase-stack');
  const fields = element('div', undefined, 'tr-grid');
  const qty = element('input');
  const file = element('input');
  fields.append(
    tonsField('实卸量', qty, 'unloadedTons'),
    formField('卸货磅单原件', file, {
      type: 'file',
      name: 'unloadingFile',
      required: true,
      accept: 'image/png,image/jpeg,application/pdf',
    }),
  );
  form.append(
    fields,
    element('p', '支持 PNG、JPEG 或 PDF，最大 3 MiB。提交后卖家可查看原件。', 'tr-muted'),
    button(order.unloadedKg == null ? '提交卸货资料' : '更正卸货资料', 'submit', 'primary'),
  );
  form.onsubmit = (event) => {
    event.preventDefault();
    const weightKg = kilograms(qty);
    if (!weightKg) {
      feedback.dataset.kind = 'error';
      feedback.textContent = '实卸量须大于零，最多 3 位小数。';
      qty.focus();
      return;
    }
    const original = file.files[0];
    if (
      !original ||
      !original.size ||
      original.size > 3 * 1024 * 1024 ||
      !['image/png', 'image/jpeg', 'application/pdf'].includes(original.type)
    ) {
      feedback.dataset.kind = 'error';
      feedback.textContent = '请选择非空且不超过 3 MiB 的 PNG、JPEG 或 PDF 磅单。';
      file.focus();
      return;
    }
    run(async () =>
      action('buyer', order, 'unloading', { weightKg, fileData: await fileData(original) }),
    );
  };
  return form;
}

function returnForm(order, run) {
  const form = element('form', undefined, 'purchase-stack');
  const reason = element('textarea');
  reason.oninput = () => reason.setCustomValidity('');
  form.append(
    formField('退回原因', reason, {
      required: true,
      name: 'reason',
      maxLength: 500,
      rows: 2,
      placeholder: '请说明需要补正的磅单或重量…',
      autocomplete: 'off',
    }),
    button('退回补正', 'submit', 'danger'),
  );
  form.onsubmit = (event) => {
    event.preventDefault();
    if (!reason.value.trim()) {
      reason.setCustomValidity('请填写退回原因。');
      reason.reportValidity();
      return;
    }
    run(() => action('buyer', order, 'return', { reason: reason.value.trim() }));
  };
  return form;
}

const progressSteps = [
  { status: 'PENDING_ACCEPTANCE', label: '待接单' },
  { status: 'ACCEPTED', label: '已接单' },
  { status: 'IN_TRANSIT', label: '履约中' },
  { status: 'PENDING_BUYER', label: '待买家确认' },
  { status: 'PENDING_SELLER', label: '待卖家确认' },
  { status: 'COMPLETED', label: '已完成' },
];

function progressStepper(order) {
  if (order.status === 'CLOSED') return null;
  let active = progressSteps.findIndex((step) => step.status === order.status);
  let exception = '';
  let currentLabel = progressSteps[active]?.label;
  if (order.status === 'CORRECTION_REQUIRED') {
    active = 3;
    exception = 'warning';
    currentLabel = '待补正';
  } else if (order.status === 'AWAITING_FUNDS') {
    active = 4;
    exception = order.shortfallFen > 0 ? 'danger' : 'warning';
    currentLabel = '待补款';
  }
  const list = element('ol', undefined, 'tr-steps');
  list.setAttribute('aria-label', '订单进度');
  progressSteps.forEach((step, index) => {
    const item = element('li', undefined, 'tr-step');
    if (index < active || (order.status === 'COMPLETED' && index === active))
      item.classList.add('is-done');
    if (index === active) {
      item.classList.add('is-current');
      item.setAttribute('aria-current', 'step');
      if (exception) item.classList.add('is-' + exception);
    }
    const marker = element('span', String(index + 1), 'tr-step-dot');
    marker.setAttribute('aria-hidden', 'true');
    item.append(marker, element('span', index === active ? currentLabel : step.label));
    list.append(item);
  });
  return list;
}

function shortfallFormula(order, profile) {
  if (order.status !== 'AWAITING_FUNDS') return null;
  const formula = element('div', undefined, 'tr-formula');
  formula.setAttribute('role', 'group');
  formula.setAttribute('aria-label', '补款缺口计算');
  formula.append(
    element('span', '应结 ' + yuan(order.settlementFen)),
    element('span', '− 已冻结 ' + yuan(order.reservedFen)),
    element('span', '− 可用余额 ' + yuan(profile?.availableFen)),
    element(
      'strong',
      order.shortfallFen > 0 ? '= 还差 ' + yuan(order.shortfallFen) : '= 资金已足额',
      order.shortfallFen > 0 ? 'tr-formula-gap' : 'tr-formula-ok',
    ),
  );
  return formula;
}

function orderCard(order, signal, profile) {
  const correcting = order.status === 'CORRECTION_REQUIRED';
  const header = element('div', undefined, 'purchase-header');
  header.append(
    element('h2', order.sourceName + ' → ' + order.addressName),
    statusTag(order.status),
  );
  const meta = element('div', undefined, 'tr-order-meta');
  meta.setAttribute('translate', 'no');
  meta.append(
    element(
      'span',
      '订单号 ' + order.orderNo + ' · ' + settlementBasisLabel(order.settlementBasis),
      'tr-muted',
    ),
    copyButton(order.orderNo),
  );
  const details = [
    ['计划数量', weight(order.plannedKg)],
    ['到站价（元/吨）', money(order.deliveredFenPerTon)],
    ['本单冻结', yuan(order.reservedFen)],
  ];
  if (order.loadedKg != null || order.unloadedKg != null || order.status === 'IN_TRANSIT') {
    details.push(
      ['实装量', weight(order.loadedKg)],
      ['实卸量', weight(order.unloadedKg)],
      [
        '结算量',
        correcting
          ? '待重新提交'
          : order.settlementKg == null
            ? '待核对'
            : weight(order.settlementKg),
      ],
    );
  }
  if (!correcting && order.settlementFen != null)
    details.push([
      order.status === 'COMPLETED' ? '实际扣款' : '应结货款',
      yuan(order.settlementFen),
    ]);
  if (order.status === 'AWAITING_FUNDS') details.push(['补款缺口', yuan(order.shortfallFen)]);
  const panel = card(
    header,
    meta,
    element('p', '要求到站 ' + time(order.requiredArrivalAt) + '　' + order.address),
  );
  if (order.reason)
    panel.append(
      element(
        'p',
        (order.status === 'CLOSED' ? '拒单原因　' : '退回原因　') + order.reason,
        'purchase-error',
      ),
    );
  const progress = progressStepper(order);
  if (progress) panel.append(progress);
  panel.append(
    element('p', nextStep(order), 'purchase-guide purchase-guide--' + nextTone(order)),
    facts(details),
  );
  const formula = shortfallFormula(order, profile);
  if (formula) panel.append(formula);
  if (order.evidence?.length || order.history?.length) panel.append(evidencePanel('buyer', order));
  const feedback = notice();
  const run = (save) =>
    commit(
      panel,
      feedback,
      save,
      (fresh) => {
        const replacement = orderCard(fresh, signal, profile);
        replacement.tabIndex = -1;
        panel.replaceWith(replacement);
        replacement.focus();
      },
      signal,
    );
  const can = (verb) => order.allowedActions.includes(verb);
  if (can('unloading')) panel.append(unloading(order, run, feedback));
  if (can('confirm-receipt')) {
    const confirm = button('确认收货 · 第 ' + order.revision + ' 版', 'button', 'primary');
    confirm.onclick = () => run(() => action('buyer', order, 'confirm-receipt'));
    panel.append(confirm);
  }
  if (can('return')) panel.append(returnForm(order, run));
  panel.append(feedback);
  return panel;
}

const buyerPriority = {
  PENDING_BUYER: 0,
  AWAITING_FUNDS: 1,
  CORRECTION_REQUIRED: 2,
  IN_TRANSIT: 3,
  PENDING_ACCEPTANCE: 4,
  ACCEPTED: 5,
  PENDING_SELLER: 6,
  COMPLETED: 7,
  CLOSED: 8,
};

export async function renderOrders(content, signal, preloadedProfile) {
  const [orders, profile] = await Promise.all([
    api('buyer', '/orders'),
    preloadedProfile ? Promise.resolve(preloadedProfile) : readBuyerProfile({ signal }),
  ]);
  if (signal.aborted) return;
  const list = element('div', undefined, 'trade purchase-stack');
  if (!orders.length)
    list.append(card(element('h2', '暂无配送订单'), link('quotes', '选择收货地，查看报价')));
  const sorted = [...orders].sort(
    (a, b) =>
      (buyerPriority[a.status] ?? 99) - (buyerPriority[b.status] ?? 99) ||
      b.createdAt.localeCompare(a.createdAt),
  );
  const active = sorted.filter((order) => !['COMPLETED', 'CLOSED'].includes(order.status));
  const history = sorted.filter((order) => ['COMPLETED', 'CLOSED'].includes(order.status));
  if (active.length) {
    const heading = element('div', undefined, 'tr-section-heading');
    heading.append(
      element('h2', '进行中的订单'),
      element('span', String(active.length), 'tr-count'),
    );
    list.append(heading);
    for (const order of active) list.append(orderCard(order, signal, profile));
  } else if (history.length) {
    list.append(card(element('p', '暂无进行中订单，可在下方查看历史订单。', 'tr-muted')));
  }
  if (history.length) {
    const bundle = element('details', undefined, 'tr-history');
    const summary = element('summary');
    summary.append(
      element('span', '历史订单'),
      element('span', String(history.length), 'tr-count'),
    );
    bundle.append(summary);
    for (const order of history) bundle.append(orderCard(order, signal, profile));
    list.append(bundle);
  }
  content.replaceChildren(list);
}
