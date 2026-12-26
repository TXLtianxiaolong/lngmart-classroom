// Buyer H5: quote lookup (delivery / self pickup), order panel and idempotent submission.
import { element, button } from '../ui.js';
import {
  describeBalanceShortfall,
  describePriceChange,
  describeSupplyShortfall,
  errorMessage,
  fenToYuanInput,
  formatDateTime,
  formatRateInline,
  formatTons,
  formatYuan,
  kgToTonsInput,
  newRequestKey,
  parseMoneyInput,
  parseTonsInput,
  PICKUP_LABELS,
  toBeijingDateTimeInput,
  toIsoFromInput,
  tradeApi,
} from '../trading-common.js';
import {
  badge,
  balanceHero,
  card,
  emptyBlock,
  errorBlock,
  field,
  input,
  kv,
  loadingBlock,
  notice,
  orderBadge,
  pickupBadge,
  priceBreakdown,
  setNotice,
  withBusy,
} from './trading-ui.js';
import { readBuyerProfile } from './profile.js';

const INTENT_KEY = 'lngmart.buyer.orderIntent.v1';
const ORDER_TIMEOUT_MS = 20000;
const QUERY_TIMEOUT_MS = 15000;

function firstValue(...values) {
  for (const value of values) {
    if (value !== undefined && value !== null && value !== '') return value;
  }
  return undefined;
}

function trimEnd(text) {
  return String(text ?? '')
    .replace(/[。．.!！\s]+$/u, '')
    .trim();
}

function sentence(...parts) {
  const text = parts
    .map((part) => trimEnd(part))
    .filter(Boolean)
    .join('。');
  return text ? text + '。' : '';
}

function parseYuanText(text) {
  if (typeof text !== 'string') return null;
  const normalized = text.replace(/[,\s]/g, '').replace(/^−/, '-');
  const match = /^(-?)(\d+)\.(\d{2})$/.exec(normalized);
  if (!match) return null;
  const fen = Number(match[2]) * 100 + Number(match[3]);
  if (!Number.isSafeInteger(fen)) return null;
  return match[1] ? -fen : fen;
}

function normalizeAccount(account) {
  if (!account || typeof account !== 'object') return null;
  if ([account.totalFen, account.reservedFen, account.availableFen].every(Number.isSafeInteger)) {
    return {
      totalFen: account.totalFen,
      reservedFen: account.reservedFen,
      availableFen: account.availableFen,
    };
  }
  const totalFen = parseYuanText(account.total);
  const reservedFen = parseYuanText(account.reserved);
  const availableFen = parseYuanText(account.available);
  if (![totalFen, reservedFen, availableFen].every(Number.isSafeInteger)) return null;
  return { totalFen, reservedFen, availableFen };
}

function rateText(fen) {
  return Number.isSafeInteger(fen) ? formatRateInline(fen) : '—';
}

function quoteUnitPrice(quote) {
  for (const value of [
    quote.unitPriceFenPerTon,
    quote.arrivalFenPerTon,
    quote.exFactoryFenPerTon,
  ]) {
    if (Number.isSafeInteger(value) && value > 0) return value;
  }
  return null;
}

function computeAmountFen(kg, unitPriceFenPerTon) {
  if (!Number.isSafeInteger(kg) || !Number.isSafeInteger(unitPriceFenPerTon)) return null;
  if (kg <= 0 || unitPriceFenPerTon <= 0) return null;
  const fen = (BigInt(kg) * BigInt(unitPriceFenPerTon) + 500n) / 1000n;
  const amount = Number(fen);
  return Number.isSafeInteger(amount) ? amount : null;
}

function amountFenFromText(text) {
  try {
    return parseMoneyInput(text);
  } catch {
    return null;
  }
}

function defaultRequiredTime(validUntil) {
  const validMs = new Date(validUntil).getTime();
  const validInput = toBeijingDateTimeInput(validUntil);
  if (!Number.isFinite(validMs) || !validInput) return '';
  const candidate = toBeijingDateTimeInput(
    new Date(Math.min(Date.now() + 2 * 60 * 60 * 1000, validMs)),
  );
  return candidate && candidate <= validInput ? candidate : validInput;
}

function readIntent() {
  try {
    const raw = localStorage.getItem(INTENT_KEY);
    if (!raw) return null;
    const intent = JSON.parse(raw);
    if (!intent || typeof intent !== 'object' || typeof intent.requestKey !== 'string') {
      return null;
    }
    if (!intent.requestKey.trim()) return null;
    return intent;
  } catch {
    return null;
  }
}

function writeIntent(intent) {
  try {
    localStorage.setItem(INTENT_KEY, JSON.stringify(intent));
  } catch {
    // Storage may be unavailable (private mode); the in-flight request still works.
  }
}

function clearIntent() {
  try {
    localStorage.removeItem(INTENT_KEY);
  } catch {
    // Ignore storage failures.
  }
}

function sameIntent(intent, fields) {
  if (!intent || typeof intent.requestKey !== 'string' || !intent.requestKey) return false;
  if (intent.quoteId !== fields.quoteId || intent.pickupType !== fields.pickupType) return false;
  const intentAddress =
    intent.pickupType === 'DELIVERY' ? (intent.deliveryAddressId ?? null) : null;
  const nextAddress = fields.pickupType === 'DELIVERY' ? (fields.deliveryAddressId ?? null) : null;
  if (intentAddress !== nextAddress) return false;
  if (intent.requiredTime !== fields.requiredTime) return false;
  const leftAmount = amountFenFromText(intent.confirmedAmountYuan);
  const rightAmount = amountFenFromText(fields.confirmedAmountYuan);
  if (leftAmount === null || rightAmount === null || leftAmount !== rightAmount) return false;
  try {
    return (
      parseTonsInput(intent.purchaseTons, '采购吨数') ===
      parseTonsInput(fields.purchaseTons, '采购吨数')
    );
  } catch {
    return false;
  }
}

function intentPayload(intent) {
  return {
    requestKey: intent.requestKey,
    quoteId: intent.quoteId,
    pickupType: intent.pickupType,
    deliveryAddressId: intent.pickupType === 'DELIVERY' ? (intent.deliveryAddressId ?? null) : null,
    purchaseTons: intent.purchaseTons,
    requiredTime: intent.requiredTime,
    confirmedAmountYuan: intent.confirmedAmountYuan,
  };
}

async function withRequestTimeout(signal, ms, run) {
  const request = new AbortController();
  const onAbort = () => request.abort();
  signal.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => request.abort(), ms);
  try {
    return await run(request.signal);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
  }
}

export async function renderQuotes({ view: initialView, content, signal, reload }) {
  let view = initialView;
  let rawAccount = normalizeAccount(view.account);
  let pickupType = 'DELIVERY';
  let addressId = view.deliveryAddresses[0]?.id ?? '';
  let quotes = [];
  let selectedQuote = null;
  let listController = null;
  let listSeq = 0;
  let placing = false;

  const root = element('div', undefined, 'trade-stack buyer-stack');

  // ---- Balance hero and contract status ----
  const heroSlot = element('div', undefined, 'buyer-hero-slot');
  const accountNotice = notice('info', '');
  const contractNotice = (() => {
    const contract = view.contract;
    if (!contract)
      return notice('warn', '当前未签订购销合同，暂不可下单，请联系运营核对资质与合同。');
    if (!contract.active) {
      return notice(
        'warn',
        `购销合同当前${contract.status}（到期日 ${contract.expiresOn}），可能无法下单，请先联系运营核对合同。`,
      );
    }
    if (contract.settlementBasis === '未约定' || contract.settlementBasis === '待核对') {
      return notice(
        'warn',
        `购销合同结算方式为「${contract.settlementBasis}」，未约定计量方式时不可下单，请联系运营核对合同。`,
      );
    }
    return notice(
      'info',
      `购销合同${contract.status} · 结算方式：${contract.settlementBasis} · 到期日 ${contract.expiresOn}`,
    );
  })();

  function renderHero() {
    heroSlot.replaceChildren(
      balanceHero({
        title: '采购资金',
        account: rawAccount,
        subtitle: '先到账后下单，下单只冻结预计货款',
      }),
    );
    if (!rawAccount) {
      setNotice(accountNotice, 'info', '暂无资金账户或余额信息，请先联系运营核对到账登记。');
    } else if (rawAccount.availableFen <= 0) {
      const frozen =
        rawAccount.reservedFen > 0 ? `（冻结 ${formatYuan(rawAccount.reservedFen)} 元）` : '';
      setNotice(
        accountNotice,
        'info',
        `当前可用余额为 ${formatYuan(rawAccount.availableFen)} 元${frozen}，下单前请先联系运营登记到账。`,
      );
    } else {
      setNotice(accountNotice, 'info', '');
    }
  }

  // ---- Action notice, pending intent bar ----
  const actionNotice = notice('error', '');
  actionNotice.hidden = true;
  const pendingBar = element('div');
  pendingBar.hidden = true;
  const panelHost = element('div', undefined, 'buyer-panel-host');

  // ---- Quotes card: pickup switch, delivery address, list ----
  const quotesCard = element('section', undefined, 'trade-card buyer-quotes-card');
  const cardHead = element('header', undefined, 'trade-card-head');
  const headingWrap = element('div');
  const heading = element('div', undefined, 'trade-card-heading');
  heading.append(element('h2', '可选报价'));
  headingWrap.append(
    heading,
    element('p', '选择提货方式与收货地，系统只展示当前同时满足全部条件的报价。', 'trade-card-sub'),
  );
  cardHead.append(headingWrap);
  const tabGroup = element('div', undefined, 'trade-tabs buyer-pickup-tabs');
  tabGroup.setAttribute('role', 'group');
  tabGroup.setAttribute('aria-label', '提货方式');
  for (const type of ['DELIVERY', 'SELF_PICKUP']) {
    const tabButton = button(PICKUP_LABELS[type], 'button');
    tabButton.dataset.pickup = type;
    tabButton.setAttribute('aria-pressed', String(type === pickupType));
    tabButton.addEventListener('click', () => switchPickup(type));
    tabGroup.append(tabButton);
  }
  const addressOptions = view.deliveryAddresses.map((place) => [
    `${place.name} · ${place.address}`,
    place.id,
  ]);
  const addressSelect = selectAddress(addressOptions, addressId);
  const addressField = field('收货地', addressSelect, { hint: '仅展示可配送到该收货地的报价' });
  addressSelect.addEventListener('change', () => {
    addressId = addressSelect.value;
    if (!signal.aborted) loadQuotes();
  });
  const pickupHint = element('div', undefined, 'trade-stack-sm');
  const listHost = element('div', undefined, 'trade-stack-sm buyer-quote-host');
  quotesCard.append(cardHead, tabGroup, addressField, pickupHint, listHost);
  root.append(
    heroSlot,
    accountNotice,
    contractNotice,
    pendingBar,
    actionNotice,
    quotesCard,
    panelHost,
  );
  content.replaceChildren(root);

  renderHero();
  renderPickupHint();
  renderPendingBar();
  addressField.hidden = pickupType !== 'DELIVERY';

  function selectAddress(options, value) {
    const control = element('select');
    control.name = 'deliveryAddressId';
    if (!options.length) {
      const prompt = new Option('暂无可用收货地', '', true, true);
      prompt.disabled = true;
      control.add(prompt);
      control.disabled = true;
      return control;
    }
    for (const [label, optionValue] of options) control.add(new Option(label, optionValue));
    if (value) control.value = value;
    return control;
  }

  function renderPickupHint() {
    const nodes = [];
    if (pickupType === 'DELIVERY') {
      if (!view.deliveryAddresses.length) {
        nodes.push(
          notice(
            'warn',
            '暂无可用收货地，无法查询配送报价；请先在「资料」页核对收货地审核状态，或切换为自提。',
          ),
        );
      }
    } else {
      nodes.push(notice('info', '自提按出厂价结算，免运费，装货后即视为交货。'));
      if (view.contract && view.contract.settlementBasis !== '按装结算') {
        nodes.push(
          notice(
            'warn',
            `当前合同结算方式为「${view.contract.settlementBasis}」，仅按装结算合同可自提；可自提报价以服务端返回为准。`,
          ),
        );
      } else if (!view.contract) {
        nodes.push(notice('warn', '当前暂无生效购销合同，可自提报价以服务端返回为准。'));
      }
    }
    pickupHint.replaceChildren(...nodes);
  }

  function switchPickup(next) {
    if (next === pickupType) return;
    pickupType = next;
    for (const item of tabGroup.querySelectorAll('button')) {
      item.setAttribute('aria-pressed', String(item.dataset.pickup === pickupType));
    }
    addressField.hidden = pickupType !== 'DELIVERY';
    if (pickupType === 'DELIVERY' && !addressId && view.deliveryAddresses.length) {
      addressId = view.deliveryAddresses[0].id;
      addressSelect.value = addressId;
    }
    renderPickupHint();
    loadQuotes();
  }

  // ---- Pending intent bar ----
  function renderPendingBar() {
    const intent = readIntent();
    if (!intent) {
      pendingBar.hidden = true;
      pendingBar.replaceChildren();
      return;
    }
    pendingBar.hidden = false;
    const box = element('section', undefined, 'trade-card buyer-intent');
    box.setAttribute('aria-label', '未确认的下单结果');
    const head = element('div', undefined, 'buyer-intent-head');
    head.append(element('strong', '上次下单结果未确认'), badge('待确认', 'waiting'));
    box.append(head);
    const amountFen = amountFenFromText(intent.confirmedAmountYuan);
    const summaryParts = [
      PICKUP_LABELS[intent.pickupType] ?? intent.pickupType ?? '提货方式待核对',
      intent.purchaseTons ? `${intent.purchaseTons} 吨` : '',
      amountFen !== null
        ? `预计货款 ${formatYuan(amountFen)} 元`
        : intent.confirmedAmountYuan
          ? `预计货款 ${intent.confirmedAmountYuan} 元`
          : '',
      intent.createdAt ? `提交于 ${formatDateTime(intent.createdAt)}` : '',
    ].filter(Boolean);
    box.append(
      element('p', summaryParts.join(' · '), 'trade-small'),
      element('p', '请求号 ' + intent.requestKey, 'trade-code'),
    );
    const barNotice = notice('info', '');
    barNotice.hidden = true;
    const actions = element('div', undefined, 'trade-actions');
    const queryButton = button('按原请求号查询', 'button');
    const resumeButton = button('继续提交', 'button', 'button primary');
    queryButton.addEventListener('click', () => {
      if (!signal.aborted) queryByRequestKey(queryButton, intent, barNotice);
    });
    resumeButton.addEventListener('click', () => {
      if (!signal.aborted) submitPayload(intentPayload(intent), resumeButton);
    });
    actions.append(queryButton, resumeButton);
    box.append(
      element(
        'p',
        '结果未明确前请勿换用新请求号重试：「继续提交」会沿用原请求号，不会重复下单；也可「按原请求号查询」找回已创建的订单。',
        'trade-small',
      ),
      barNotice,
      actions,
    );
    pendingBar.replaceChildren(box);
  }

  async function queryByRequestKey(trigger, intent, barNotice) {
    setNotice(barNotice, 'info', '');
    setNotice(barNotice, 'error', '');
    await withBusy(
      trigger,
      async () => {
        let response;
        try {
          response = await withRequestTimeout(signal, QUERY_TIMEOUT_MS, (requestSignal) =>
            tradeApi('buyer', '/api/orders/by-request/' + encodeURIComponent(intent.requestKey), {
              signal: requestSignal,
            }),
          );
        } catch (error) {
          if (signal.aborted) return;
          if (error?.name === 'AbortError') {
            setNotice(barNotice, 'error', '查询超时，请稍后重试；本次下单意图与请求号仍已保留。');
            return;
          }
          if (error?.status === 404 || error?.code === 'NOT_FOUND') {
            setNotice(
              barNotice,
              'warn',
              '未找到该请求号对应的订单：这次提交可能尚未成功到达服务端。可点击「继续提交」沿用原请求号重试，或选择其他报价重新下单。',
            );
            return;
          }
          setNotice(barNotice, 'error', '查询失败：' + errorMessage(error));
          return;
        }
        if (signal.aborted) return;
        const order = response?.order ?? response;
        const orderNo = firstValue(order?.orderNo, order?.order_no, order?.code);
        if (!orderNo) {
          setNotice(barNotice, 'error', '课堂服务未返回订单号，请稍后重试。');
          return;
        }
        clearIntent();
        location.href = '/buyer/?page=order-detail&id=' + encodeURIComponent(String(orderNo));
      },
      '正在查询…',
    );
  }

  // ---- Quote list ----
  async function loadQuotes() {
    listSeq += 1;
    const ticket = listSeq;
    listController?.abort();
    listController = null;
    selectedQuote = null;
    renderPanel();
    if (pickupType === 'DELIVERY' && !addressId) {
      quotes = [];
      listHost.replaceChildren(
        emptyBlock(
          '暂无可用收货地',
          '请先在「资料」页确认收货地审核状态，或切换为自提查看可自提报价。',
        ),
      );
      return;
    }
    const controller = new AbortController();
    listController = controller;
    const onAbort = () => controller.abort();
    signal.addEventListener('abort', onAbort, { once: true });
    listHost.replaceChildren(
      loadingBlock(pickupType === 'SELF_PICKUP' ? '正在查询可自提报价…' : '正在查询可配送报价…'),
    );
    const query = new URLSearchParams({ pickupType });
    if (pickupType === 'DELIVERY') query.set('deliveryAddressId', addressId);
    try {
      const data = await tradeApi('buyer', '/api/quotes?' + query.toString(), {
        signal: controller.signal,
      });
      if (signal.aborted || controller.signal.aborted || ticket !== listSeq) return;
      quotes = Array.isArray(data?.quotes) ? data.quotes : [];
      if (!quotes.length) {
        listHost.replaceChildren(
          pickupType === 'SELF_PICKUP'
            ? emptyBlock(
                '当前暂无可自提报价',
                '请确认合同已生效且约定按装结算，或切换为配送后重试；卖家发布新报价后可刷新查看。',
              )
            : emptyBlock(
                '该收货地暂无可配送报价',
                '请更换收货地或提货方式后重试；只有货源地启用、线路可达且报价有效的组合才会出现在这里。',
              ),
        );
        return;
      }
      renderList();
    } catch (error) {
      if (
        error?.name === 'AbortError' ||
        signal.aborted ||
        controller.signal.aborted ||
        ticket !== listSeq
      ) {
        return;
      }
      quotes = [];
      listHost.replaceChildren(
        errorBlock(error, () => {
          if (!signal.aborted) loadQuotes();
        }),
      );
    } finally {
      signal.removeEventListener('abort', onAbort);
      if (listController === controller) listController = null;
    }
  }

  function renderList() {
    const fragment = document.createDocumentFragment();
    for (const quote of quotes) fragment.append(quoteCard(quote));
    listHost.replaceChildren(fragment);
  }

  function quoteCard(quote) {
    const isDelivery = (quote.pickupType ?? pickupType) === 'DELIVERY';
    const isSelected = selectedQuote?.id === quote.id;
    const node = element(
      'article',
      undefined,
      'trade-quote-card' + (isSelected ? ' selected' : ''),
    );
    const head = element('div', undefined, 'trade-quote-head');
    const titleWrap = element('div');
    titleWrap.append(element('h3', quote.sourceSiteName ?? '货源地待核对'));
    const sellerName = firstValue(quote.sellerName, quote.seller_name);
    if (sellerName) titleWrap.append(element('p', '卖家：' + sellerName, 'trade-small'));
    const badges = element('div', undefined, 'trade-chip-list');
    badges.append(badge('有效', 'success'), pickupBadge(quote.pickupType ?? pickupType));
    head.append(titleWrap, badges);
    node.append(head);

    if (quote.sourceSiteAddress) {
      node.append(element('p', quote.sourceSiteAddress, 'trade-quote-address'));
    }

    if (isDelivery) {
      const arrival = firstValue(quote.arrivalFenPerTon, quote.unitPriceFenPerTon);
      node.append(
        priceBreakdown([
          { label: '出厂价', value: rateText(quote.exFactoryFenPerTon) },
          { label: '每吨运费', value: rateText(quote.freightFenPerTon) },
          { label: '到站价', value: rateText(arrival), highlight: true },
        ]),
      );
    } else {
      const price = priceBreakdown([
        {
          label: '出厂价（自提免运费）',
          value: rateText(quote.exFactoryFenPerTon),
          highlight: true,
        },
      ]);
      price.classList.add('single');
      node.append(price);
    }

    const remainingKg = Number.isSafeInteger(quote.remainingKg) ? quote.remainingKg : 0;
    const availableKg =
      Number.isSafeInteger(quote.availableKg) && quote.availableKg > 0 ? quote.availableKg : null;
    const percent = availableKg
      ? Math.max(0, Math.min(100, Math.round((remainingKg / availableKg) * 100)))
      : 0;
    const stock = element('div', undefined, 'buyer-stock');
    stock.append(
      element(
        'span',
        `剩余可供 ${formatTons(remainingKg)} 吨 / 可供 ${availableKg !== null ? formatTons(availableKg) : '—'} 吨`,
        'trade-small',
      ),
    );
    const progress = element('div', undefined, 'trade-progress');
    progress.setAttribute('role', 'progressbar');
    progress.setAttribute('aria-label', '剩余可供比例');
    progress.setAttribute('aria-valuemin', '0');
    progress.setAttribute('aria-valuemax', '100');
    progress.setAttribute('aria-valuenow', String(percent));
    const bar = element('span');
    bar.style.width = percent + '%';
    progress.append(bar);
    stock.append(progress);
    node.append(stock);

    const meta = element('div', undefined, 'trade-quote-meta');
    meta.append(element('span', '报价有效期至 ' + formatDateTime(quote.validUntil)));
    if (quote.quoteNo) meta.append(element('span', '报价编号 ' + quote.quoteNo));
    node.append(meta);

    const foot = element('div', undefined, 'trade-quote-foot');
    const choose = button(isSelected ? '已选择' : '选择报价', 'button', 'button primary');
    choose.setAttribute('aria-pressed', String(isSelected));
    choose.addEventListener('click', () => selectQuote(quote));
    foot.append(choose);
    node.append(foot);
    return node;
  }

  function selectQuote(quote) {
    selectedQuote = quote;
    renderList();
    renderPanel();
    const panel = panelHost.firstElementChild;
    if (panel) panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function renderPanel() {
    if (!selectedQuote) {
      panelHost.replaceChildren();
      return;
    }
    panelHost.replaceChildren(buildOrderPanel(selectedQuote));
  }

  // ---- Order panel ----
  function buildOrderPanel(quote) {
    const isDelivery = pickupType === 'DELIVERY';
    const unitPrice = quoteUnitPrice(quote);
    const remainingKg = Number.isSafeInteger(quote.remainingKg) ? quote.remainingKg : null;
    const address = view.deliveryAddresses.find((place) => place.id === addressId);
    const timeLabel = isDelivery ? '要求到站时间' : '要求提货时间';
    const validTimeText = formatDateTime(quote.validUntil);
    const validUntilInput = toBeijingDateTimeInput(quote.validUntil);
    const panel = card({
      title: '确认下单',
      subtitle: `${quote.sourceSiteName ?? '货源地'} · ${PICKUP_LABELS[pickupType] ?? pickupType}${
        isDelivery ? ' · ' + (address?.name ?? '收货地') : ' · 到货源地自提'
      }`,
      icon: 'order',
      className: 'buyer-order-panel',
    });
    let price;
    if (isDelivery) {
      price = priceBreakdown([
        { label: '出厂价', value: rateText(quote.exFactoryFenPerTon) },
        { label: '每吨运费', value: rateText(quote.freightFenPerTon) },
        { label: '订单单价（到站价）', value: rateText(unitPrice), highlight: true },
      ]);
    } else {
      price = priceBreakdown([
        {
          label: '出厂价（自提免运费）',
          value: rateText(quote.exFactoryFenPerTon),
          highlight: true,
        },
      ]);
      price.classList.add('single');
    }
    panel.body.append(price);

    panel.body.append(
      kv([
        ['报价有效期至', validTimeText],
        ['剩余可供', remainingKg !== null ? formatTons(remainingKg) + ' 吨' : '—'],
        [
          isDelivery ? '配送收货地' : '提货方式',
          isDelivery
            ? address
              ? `${address.name} · ${address.address}`
              : '—'
            : '到货源地自提，免运费',
        ],
      ]),
    );

    const storedIntent = readIntent();
    const resumable =
      storedIntent &&
      storedIntent.quoteId === quote.id &&
      storedIntent.pickupType === pickupType &&
      (pickupType !== 'DELIVERY' ||
        (storedIntent.deliveryAddressId ?? null) === (addressId ?? null));
    const defaultTons =
      resumable && storedIntent.purchaseTons
        ? String(storedIntent.purchaseTons)
        : String(view.plannedTons);
    const resumeTime =
      resumable && storedIntent.requiredTime
        ? toBeijingDateTimeInput(storedIntent.requiredTime)
        : '';
    const defaultTime = resumeTime || defaultRequiredTime(quote.validUntil);

    const form = element('form', undefined, 'buyer-order-form');
    form.noValidate = true;
    const tonsInput = input({
      value: defaultTons,
      name: 'purchaseTons',
      placeholder: '如 20',
      maxlength: 12,
    });
    tonsInput.setAttribute('inputmode', 'decimal');
    tonsInput.setAttribute('autocomplete', 'off');
    const timeInput = input({
      type: 'datetime-local',
      value: defaultTime,
      name: 'requiredTime',
      max: validUntilInput || undefined,
    });
    const grid = element('div', undefined, 'trade-form-grid');
    grid.append(
      field('采购吨数（吨）', tonsInput, {
        hint:
          remainingKg !== null
            ? `大于 0，最多 3 位小数；当前剩余可供 ${formatTons(remainingKg)} 吨`
            : '大于 0，最多 3 位小数',
      }),
      field(timeLabel, timeInput, {
        hint: `须晚于当前时间，且不晚于报价有效期 ${validTimeText}`,
      }),
    );

    const tonsNode = element('span', '—');
    const amountNode = element('span', '—');
    const availableNode = element(
      'span',
      rawAccount ? formatYuan(rawAccount.availableFen) + ' 元' : '暂无账户',
    );
    const calcKv = kv([
      ['订单单价', rateText(unitPrice)],
      ['采购吨数', tonsNode],
      ['预计货款', amountNode, 'num strong'],
      ['当前可用余额', availableNode],
    ]);
    const calcNotice = notice('info', '');
    calcNotice.hidden = true;
    const submitNotice = notice('error', '');
    submitNotice.hidden = true;
    const submitButton = button('提交订单', 'submit', 'button primary');
    const actions = element('div', undefined, 'trade-actions');
    actions.append(submitButton);
    form.append(grid, calcKv, calcNotice, submitNotice, actions);
    form.append(
      element(
        'p',
        '提交后仅冻结预计货款（不扣款）；确认收货并经最终确认后，按交割版本结算金额扣款。',
        'trade-small',
      ),
    );
    if (resumable) {
      form.prepend(
        notice(
          'info',
          '已恢复上次未确认的下单信息；若字段保持不变，提交时将沿用原请求号，不会重复下单。',
        ),
      );
    }
    panel.body.append(form);

    function recalc() {
      const result = { kg: null, amountFen: null, error: '' };
      const rawText = tonsInput.value;
      if (!rawText.trim()) {
        tonsNode.textContent = '—';
        amountNode.textContent = '—';
        result.error = '请输入采购吨数。';
        setNotice(calcNotice, 'info', result.error);
        return result;
      }
      try {
        const kg = parseTonsInput(rawText, '采购吨数');
        if (kg <= 0) throw new Error('采购吨数应大于 0。');
        result.kg = kg;
      } catch (error) {
        result.error = errorMessage(error);
        tonsNode.textContent = '—';
        amountNode.textContent = '—';
        setNotice(calcNotice, 'error', result.error);
        return result;
      }
      const amountFen = computeAmountFen(result.kg, unitPrice);
      tonsNode.textContent = formatTons(result.kg) + ' 吨';
      if (amountFen === null) {
        result.error =
          unitPrice === null
            ? '当前报价缺少有效的订单单价，请刷新后重试。'
            : '预计货款超出可处理范围，请调整采购吨数。';
        amountNode.textContent = '—';
        setNotice(calcNotice, 'error', result.error);
        return result;
      }
      result.amountFen = amountFen;
      amountNode.textContent = formatYuan(amountFen) + ' 元';
      const problems = [];
      if (remainingKg !== null && result.kg > remainingKg) {
        problems.push(
          `剩余可供不足：剩余可供 ${formatTons(remainingKg)} 吨，本次采购 ${formatTons(result.kg)} 吨，请减少采购吨数或更换报价。`,
        );
      }
      if (rawAccount && rawAccount.availableFen < amountFen) {
        problems.push(
          '余额不足：' +
            describeBalanceShortfall({
              requiredFen: amountFen,
              availableFen: rawAccount.availableFen,
              shortfallFen: amountFen - rawAccount.availableFen,
            }) +
            '。请先联系运营登记到账，或减少采购吨数。',
        );
      }
      if (problems.length) {
        result.error = problems.join(' ');
        setNotice(calcNotice, 'error', result.error);
      } else {
        setNotice(calcNotice, 'info', '');
      }
      return result;
    }

    tonsInput.addEventListener('input', recalc);
    recalc();

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (signal.aborted || placing) return;
      setNotice(submitNotice, 'error', '');
      const state = recalc();
      if (state.kg === null || state.amountFen === null || state.error) {
        setNotice(submitNotice, 'error', state.error || '请检查采购吨数。');
        tonsInput.focus();
        return;
      }
      let iso;
      try {
        iso = toIsoFromInput(timeInput.value);
      } catch (error) {
        setNotice(submitNotice, 'error', `${timeLabel}无效：${errorMessage(error)}`);
        timeInput.focus();
        return;
      }
      const requiredMs = new Date(iso).getTime();
      const validUntilMs = new Date(quote.validUntil).getTime();
      if (!Number.isFinite(requiredMs) || requiredMs <= Date.now()) {
        setNotice(submitNotice, 'error', `${timeLabel}须晚于当前时间，请重新选择。`);
        timeInput.focus();
        return;
      }
      if (Number.isFinite(validUntilMs) && requiredMs > validUntilMs) {
        setNotice(
          submitNotice,
          'error',
          `${timeLabel}不得晚于报价有效期 ${validTimeText}，请调整时间或选择其他报价。`,
        );
        timeInput.focus();
        return;
      }
      const purchaseTons = kgToTonsInput(state.kg);
      const confirmedAmountYuan = fenToYuanInput(state.amountFen);
      const deliveryAddressId = isDelivery ? addressId : null;
      const existing = readIntent();
      const fields = {
        quoteId: quote.id,
        pickupType,
        deliveryAddressId,
        purchaseTons,
        requiredTime: iso,
        confirmedAmountYuan,
      };
      let requestKey;
      if (sameIntent(existing, fields)) {
        requestKey = existing.requestKey;
      } else {
        requestKey = newRequestKey();
        writeIntent({ requestKey, ...fields, createdAt: new Date().toISOString() });
      }
      await submitPayload({ requestKey, ...fields }, submitButton);
    });

    return panel.node;
  }

  // ---- Submit (form and pending-intent resume share this path) ----
  async function submitPayload(payload, trigger) {
    if (placing || signal.aborted) return;
    placing = true;
    setNotice(actionNotice, 'error', '');
    setNotice(actionNotice, 'info', '');
    let outcome = 'error';
    try {
      await withBusy(
        trigger,
        async () => {
          let response;
          try {
            response = await withRequestTimeout(signal, ORDER_TIMEOUT_MS, (requestSignal) =>
              tradeApi('buyer', '/api/orders', {
                method: 'POST',
                body: payload,
                signal: requestSignal,
              }),
            );
          } catch (error) {
            if (signal.aborted) return;
            if (error?.name === 'AbortError') {
              renderPendingBar();
              setNotice(
                actionNotice,
                'warn',
                '下单请求超时，结果未确认。已保留本次下单意图与请求号，请点击「继续提交」（沿用原请求号，不会重复下单）或「按原请求号查询」找回订单。',
              );
              actionNotice.scrollIntoView({ block: 'nearest' });
              return;
            }
            outcome = 'handled';
            await handleOrderError(error);
            return;
          }
          if (signal.aborted) return;
          outcome = 'success';
          showOrderSuccess(response, payload);
        },
        '正在提交…',
      );
    } finally {
      placing = false;
    }
    return outcome;
  }

  async function handleOrderError(error) {
    const code = error?.code ?? '';
    const status = Number.isInteger(error?.status) ? error.status : 0;
    const details = error?.details;
    const message = errorMessage(error);
    if (code === 'PRICE_CHANGED') {
      clearIntent();
      renderPendingBar();
      const priceInfo = describePriceChange(details);
      setNotice(
        actionNotice,
        'error',
        sentence('报价已变动，未创建订单', priceInfo, message || '请重新核对最新报价后再提交'),
      );
      selectedQuote = null;
      await loadQuotes();
      actionNotice.scrollIntoView({ block: 'nearest' });
      return;
    }
    if (code === 'INSUFFICIENT_BALANCE') {
      clearIntent();
      renderPendingBar();
      setNotice(
        actionNotice,
        'error',
        sentence('余额不足，未创建订单', describeBalanceShortfall(details), message),
      );
      actionNotice.scrollIntoView({ block: 'nearest' });
      return;
    }
    if (code === 'INSUFFICIENT_SUPPLY') {
      clearIntent();
      renderPendingBar();
      setNotice(
        actionNotice,
        'error',
        sentence('剩余可供不足，未创建订单', describeSupplyShortfall(details), message),
      );
      selectedQuote = null;
      await loadQuotes();
      actionNotice.scrollIntoView({ block: 'nearest' });
      return;
    }
    if (status === 0 || status >= 500 || status === 408 || status === 429) {
      renderPendingBar();
      setNotice(
        actionNotice,
        'warn',
        sentence(
          '下单结果未确认：' + trimEnd(message),
          '已保留本次下单意图与请求号，请点击「继续提交」（沿用原请求号，不会重复下单）或「按原请求号查询」找回订单',
        ),
      );
      actionNotice.scrollIntoView({ block: 'nearest' });
      return;
    }
    clearIntent();
    renderPendingBar();
    setNotice(actionNotice, 'error', sentence('下单未成功', message));
    if (code === 'STATE_CONFLICT' || code === 'STALE_VERSION') {
      selectedQuote = null;
      await loadQuotes();
    }
    actionNotice.scrollIntoView({ block: 'nearest' });
  }

  function showOrderSuccess(response, payload) {
    clearIntent();
    renderPendingBar();
    const order = response?.order ?? {};
    const orderNo = String(firstValue(order.orderNo, order.order_no, '') ?? '');
    const duplicate = response?.duplicate === true;
    const estimatedFen = Number.isSafeInteger(order.estimatedFen)
      ? order.estimatedFen
      : amountFenFromText(payload.confirmedAmountYuan);
    const requiredTime = firstValue(order.requiredTime, payload.requiredTime);
    selectedQuote = null;
    if (quotes.length) renderList();
    setNotice(actionNotice, 'error', '');
    const panel = card({
      title: '下单成功',
      icon: 'check',
      className: 'buyer-success',
      subtitle: duplicate
        ? '服务端返回了同一请求号此前创建的订单，未重复下单、冻结或占用可供量。'
        : '订单已创建，预计货款已冻结（不扣款），等待卖家接单。',
    });
    panel.body.append(
      kv([
        ['订单号', element('span', orderNo || '—', 'trade-code')],
        ['订单状态', order?.status ? orderBadge(order) : badge('待接单', 'waiting')],
        ['提货方式', pickupBadge(payload.pickupType)],
        ['预计货款', estimatedFen !== null ? formatYuan(estimatedFen) + ' 元' : '—', 'num strong'],
        ['已冻结金额', estimatedFen !== null ? formatYuan(estimatedFen) + ' 元' : '—'],
        [
          payload.pickupType === 'SELF_PICKUP' ? '要求提货时间' : '要求到站时间',
          formatDateTime(requiredTime),
        ],
      ]),
    );
    const actions = element('div', undefined, 'trade-actions');
    if (orderNo) {
      const link = element('a', '查看订单', 'button primary');
      link.href = '/buyer/?page=order-detail&id=' + encodeURIComponent(orderNo);
      actions.append(link);
    }
    const again = button('继续采购', 'button');
    again.addEventListener('click', () => {
      if (!signal.aborted) reload();
    });
    actions.append(again);
    panel.body.append(actions);
    panelHost.replaceChildren(panel.node);
    panelHost.scrollIntoView({ behavior: 'smooth', block: 'start' });
    const account = normalizeAccount(response?.account);
    if (account) {
      rawAccount = account;
      renderHero();
    }
    refreshBalance();
  }

  async function refreshBalance() {
    try {
      const fresh = await readBuyerProfile({ signal });
      if (signal.aborted) return;
      view = fresh;
      const account = normalizeAccount(fresh.account);
      if (account) {
        rawAccount = account;
        renderHero();
      }
    } catch {
      // Balance from the order response (if any) stays on screen; refresh retries later.
    }
  }

  await loadQuotes();
}
