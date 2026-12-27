import {
  button,
  choice,
  dataTable,
  element,
  formField,
  formatYuan,
  listToolbar,
  settlementBasisLabel,
  showBalance,
  stateBadge,
} from '../ui.js';
import { dateLabel, directoryLink, infoCard } from './location-display.js';

const orderStatus = {
  PENDING: '待接单',
  ACCEPTED: '已接单',
  IN_TRANSIT: '履约中',
  BUYER_CONFIRM: '待买家确认',
  SELLER_CONFIRM: '待卖家确认',
  COMPLETE: '已完成',
  REJECTED: '已拒单',
};

const eventLabel = {
  DEPOSIT: '到账',
  FREEZE: '冻结',
  RELEASE: '解冻',
  DEBIT: '扣款',
};

const proofTypes = ['image/png', 'image/jpeg', 'application/pdf'];
const proofLimitBytes = 1024 * 1024;
const weightFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 3 });

function money(fen) {
  return Number.isSafeInteger(fen) ? formatYuan(fen) : '—';
}

function tons(kg) {
  return Number.isSafeInteger(kg) ? weightFormat.format(kg / 1000) : '—';
}

function scaledInteger(text, places, label) {
  const value = String(text).trim();
  const [whole, fraction = ''] = value.split('.');
  const parsed = Number(whole + fraction.padEnd(places, '0'));
  if (
    !/^\d+(\.\d+)?$/.test(value) ||
    fraction.length > places ||
    !Number.isSafeInteger(parsed) ||
    parsed <= 0
  ) {
    throw new Error(label + '须为正数，最多保留 ' + places + ' 位小数。');
  }
  return parsed;
}

async function tradeRequest(options, path, payload) {
  let response;
  const headers = new Headers(options.headers);
  if (payload !== undefined) headers.set('Content-Type', 'application/json');
  try {
    response = await fetch(path, {
      signal: options.signal,
      headers,
      ...(payload === undefined ? {} : { method: 'POST', body: JSON.stringify(payload) }),
    });
  } catch (error) {
    if (options.signal?.aborted) throw error;
    throw new Error(
      payload === undefined ? '暂时无法读取数据，请重试。' : '未收到提交结果，请先刷新核对记录。',
    );
  }
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    throw new Error(data?.error?.message ?? '课堂服务未返回可用数据，请刷新核对。');
  }
  return data;
}

function statusLine() {
  const line = element('p', undefined, 'form-result');
  line.setAttribute('role', 'status');
  return line;
}

function showStatus(line, kind, message) {
  line.dataset.kind = kind;
  line.textContent = message;
}

function inputField(label, name, attributes) {
  return formField(label, element('input'), { name, ...attributes });
}

function selectField(label, name, records, placeholder) {
  return formField(label, choice(records, placeholder, name));
}

function buildForm(fields, label, { unavailable = false, run, onSaved, success }) {
  const form = element('form');
  const grid = element('div', undefined, 'form-grid');
  grid.append(...fields);
  const actions = element('div', undefined, 'form-actions');
  const submit = button(label, 'submit', 'button primary');
  const result = statusLine();
  submit.disabled = unavailable;
  actions.append(submit);
  form.append(grid, actions, result);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    submit.disabled = true;
    form.setAttribute('aria-busy', 'true');
    showStatus(result, 'loading', '正在处理…');
    try {
      const saved = await run(new FormData(form));
      showStatus(result, 'success', success);
      try {
        await onSaved?.(saved);
      } catch {
        showStatus(result, 'error', success + '暂未读到最新记录，请刷新页面核对。');
      }
    } catch (error) {
      showStatus(result, 'error', error.message);
    } finally {
      form.setAttribute('aria-busy', 'false');
      submit.disabled = unavailable;
    }
  });
  return form;
}

function formCard(title, ...children) {
  const card = element('section', undefined, 'panel edit-form');
  card.append(element('h2', title), ...children);
  return card;
}

function queryTable(label, columns, emptyMessage) {
  const table = dataTable({ label, columns, rows: [], emptyMessage });
  table.panel.prepend(listToolbar(label));
  return table;
}

function formatPriceRow(quote) {
  const expires = Date.parse(quote.expiresAt);
  return {
    ...quote,
    price: money(quote.priceFenPerTon),
    expires: dateLabel(quote.expiresAt),
    status: !Number.isFinite(expires) ? '待核对' : expires <= Date.now() ? '已过期' : '有效期内',
  };
}

async function sellerQuotes(data, options, writable) {
  const list = queryTable(
    '报价记录',
    [
      { key: 'id', label: '报价编号' },
      { key: 'sourceSiteName', label: '货源地' },
      { key: 'price', label: '出厂价（元/吨）', amount: true },
      { key: 'expires', label: '有效至（北京时间）' },
      { key: 'status', label: '报价时效' },
    ],
    '暂无报价。',
  );
  async function refresh() {
    const { quotes } = await tradeRequest(options, '/api/quotes');
    list.update(quotes.map(formatPriceRow));
  }
  await refresh();
  if (!writable) return [list.panel];
  const sites = data.sourceSites.map(({ id, name }) => ({ value: id, label: name }));
  const form = buildForm(
    [
      selectField('货源地', 'sourceSiteId', sites, '请选择已启用的货源地'),
      inputField('出厂价（元/吨）', 'price', { inputMode: 'decimal', required: true }),
      inputField('有效截止（北京时间）', 'expiresAt', { type: 'datetime-local', required: true }),
    ],
    '发布报价',
    {
      unavailable: sites.length === 0,
      run(fields) {
        const expires = Date.parse(fields.get('expiresAt') + ':00+08:00');
        if (!Number.isFinite(expires) || expires <= Date.now())
          throw new Error('有效截止必须晚于现在。');
        return tradeRequest(options, '/api/quotes', {
          sourceSiteId: fields.get('sourceSiteId'),
          priceFenPerTon: scaledInteger(fields.get('price'), 2, '出厂价'),
          expiresAt: new Date(expires).toISOString(),
        });
      },
      success: '报价已发布。',
      async onSaved() {
        form.reset();
        await refresh();
      },
    },
  );
  const card = formCard('新报价', form);
  if (sites.length === 0) card.append(element('p', '暂无已启用的货源地。', 'form-result'));
  return [card, list.panel];
}

function accountPreview(data, buyerId, panel) {
  const account = data.accounts.find((item) => item.buyerId === buyerId);
  panel.hidden = !account;
  if (!account) return;
  const customer = data.buyers.find((buyer) => buyer.id === buyerId);
  showBalance(
    panel,
    customer?.name ?? account.buyerName ?? buyerId,
    stateBadge(account.status, 'ACTIVE', '正常'),
    {
      total: money(account.totalFen),
      reserved: money(account.reservedFen),
      available: money(account.availableFen),
    },
  );
}

function opsDeposits(data, options, writable) {
  const accounts = new Set(
    data.accounts.filter(({ status }) => status === 'ACTIVE').map(({ buyerId }) => buyerId),
  );
  const buyers = data.buyers
    .filter(({ id }) => accounts.has(id))
    .map(({ id, name }) => ({ value: id, label: name }));
  const summary = element('section', undefined, 'balance-overview');
  summary.setAttribute('aria-label', '到账账户余额');
  summary.hidden = true;
  if (!writable) return [formCard('只读预览', element('p', '到账登记在可写的课堂实例中办理。'))];
  let snapshot = data;
  const form = buildForm(
    [
      selectField('买家企业', 'buyerId', buyers, '请选择买家企业'),
      inputField('付款单号', 'paymentRef', { maxLength: 80, required: true }),
      inputField('实际到账金额（元）', 'amount', { inputMode: 'decimal', required: true }),
    ],
    '登记到账',
    {
      unavailable: buyers.length === 0,
      run(fields) {
        const paymentRef = fields.get('paymentRef').trim();
        if (!paymentRef) throw new Error('请填写付款单号。');
        return tradeRequest(options, '/api/deposits', {
          buyerId: fields.get('buyerId'),
          paymentRef,
          amountFen: scaledInteger(fields.get('amount'), 2, '到账金额'),
        });
      },
      success: '到账记录已保存。',
      async onSaved() {
        snapshot = await tradeRequest(options, '/api/bootstrap');
        accountPreview(snapshot, form.elements.buyerId.value, summary);
      },
    },
  );
  form.elements.buyerId.addEventListener('change', (event) =>
    accountPreview(snapshot, event.target.value, summary),
  );
  const card = formCard('登记已核实的付款', form);
  if (buyers.length === 0) card.append(element('p', '暂无可收款的买家账户。', 'form-result'));
  return [card, summary];
}

function opsLedger(data, options) {
  const table = queryTable(
    '流水明细',
    [
      { key: 'created', label: '发生时间（北京时间）' },
      { key: 'buyer', label: '买家企业' },
      { key: 'type', label: '类型' },
      { key: 'reference', label: '关联单号' },
      { key: 'amount', label: '金额（元）', amount: true },
      { key: 'total', label: '变动后总额（元）', amount: true },
      { key: 'reserved', label: '变动后冻结（元）', amount: true },
      { key: 'available', label: '变动后可用（元）', amount: true },
    ],
    '输入付款单号或订单号查询。',
  );
  const buyerNames = new Map(data.buyers.map(({ id, name }) => [id, name]));
  const form = buildForm(
    [
      selectField(
        '单号类型',
        'referenceType',
        [
          { value: 'paymentRef', label: '付款单号' },
          { value: 'orderId', label: '订单号' },
        ],
        '请选择单号类型',
      ),
      inputField('关联单号', 'reference', { type: 'search', required: true, maxLength: 80 }),
    ],
    '查询流水',
    {
      run(fields) {
        const reference = fields.get('reference').trim();
        if (!reference) throw new Error('请输入单号。');
        const query = new URLSearchParams({ [fields.get('referenceType')]: reference });
        table.update([], '正在查询…');
        return tradeRequest(options, '/api/ledger?' + query).catch((error) => {
          table.update([], '查询失败，可重新查询。');
          throw error;
        });
      },
      success: '',
      onSaved({ entries }) {
        table.update(
          entries.map((item) => ({
            created: dateLabel(item.createdAt),
            buyer: buyerNames.get(item.buyerId) ?? item.buyerId,
            type: eventLabel[item.kind] ?? item.kind,
            reference: item.paymentRef ?? item.orderId,
            amount: money(item.amountFen),
            total: money(item.totalFen),
            reserved: money(item.reservedFen),
            available: money(item.totalFen - item.reservedFen),
          })),
          '没有符合该单号的流水。',
        );
      },
    },
  );
  form.elements.referenceType.value = 'paymentRef';
  return [formCard('按单号查账', form), table.panel];
}

function opsReset(options, writable) {
  const card = formCard('重置交易练习');
  card.append(
    element(
      'p',
      '清空报价、订单、配送凭证、到账及资金流水，并将买家账户余额归零。货源地、线路、收货地和合同保留。',
    ),
  );
  if (!writable) return [card];
  const control = button('重置测试数据', 'button', 'button primary');
  const result = statusLine();
  control.addEventListener('click', async () => {
    if (!window.confirm('确定清空当前课堂实例的全部交易练习记录并将账户余额归零？此操作无法撤销。'))
      return;
    control.disabled = true;
    showStatus(result, 'loading', '正在重置…');
    try {
      await tradeRequest(options, '/api/trade-reset', {});
      showStatus(result, 'success', '交易练习数据已重置，可以重新开始测试。');
    } catch (error) {
      showStatus(result, 'error', error.message);
    } finally {
      control.disabled = false;
    }
  });
  card.append(control, result);
  return [card];
}

function orderPath(id) {
  return '/api/orders/' + encodeURIComponent(id);
}

function orderBadge(status) {
  return element(
    'span',
    orderStatus[status] ?? '待核对',
    status === 'COMPLETE' ? 'badge positive' : 'badge',
  );
}

function proofField(label, name) {
  return inputField(label, name, { type: 'file', accept: proofTypes.join(','), required: true });
}

async function readProof(file, label) {
  if (!file?.size || file.size > proofLimitBytes || !proofTypes.includes(file.type)) {
    throw new Error(label + '请上传不超过 1 MiB 的 PNG、JPEG 或 PDF 文件。');
  }
  const content = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error(label + '无法读取，请重新选择文件。'));
    reader.readAsDataURL(file);
  });
  return { name: file.name, type: file.type, base64: content.slice(content.indexOf(',') + 1) };
}

function proofActions(order, options) {
  const wrapper = element('div', undefined, 'form-actions');
  const result = statusLine();
  for (const [type, label] of [
    ['loaded', '装货磅单'],
    ['unloaded', '卸货磅单'],
  ]) {
    const control = button('下载' + label);
    control.addEventListener('click', async () => {
      control.disabled = true;
      showStatus(result, 'loading', '正在读取' + label + '…');
      try {
        const response = await fetch(
          orderPath(order.id) + '/proofs/' + order.version + '/' + type,
          options,
        );
        if (!response.ok) throw new Error('读取失败');
        const blob = await response.blob();
        const extension = { 'image/png': 'png', 'image/jpeg': 'jpg', 'application/pdf': 'pdf' }[
          blob.type
        ];
        if (!extension) throw new Error('附件格式不支持');
        const url = URL.createObjectURL(blob);
        const link = element('a');
        link.href = url;
        link.download = label + '.' + extension;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
        showStatus(result, 'success', '已下载' + label + '。');
      } catch {
        showStatus(result, 'error', '暂时无法下载' + label + '，请重试。');
      } finally {
        control.disabled = false;
      }
    });
    wrapper.append(control);
  }
  return [wrapper, result];
}

function orderDetails(order, options) {
  const facts = [
    ['订单号', order.id],
    ['状态', orderBadge(order.status)],
    ['买家企业', order.buyerName],
    ['货源地', order.sourceSiteName],
    ['收货地', order.deliveryAddressName],
    ['配送地址', order.deliveryAddress],
    ['要求到站时间（北京时间）', dateLabel(order.arrivalAt)],
    ['采购量（吨）', tons(order.quantityKg)],
    ['出厂价（元/吨）', money(order.priceFenPerTon)],
    ['线路运费（元/吨）', money(order.freightFenPerTon)],
    ['到站价（元/吨）', money(order.deliveredFenPerTon)],
    ['预计货款（元）', money(order.expectedFen)],
    ['合同计量方式', settlementBasisLabel(order.settlementBasis)],
  ];
  if (order.rejectReason) facts.push(['拒单原因', order.rejectReason]);
  if (order.returnReason) facts.push(['退回原因', order.returnReason]);
  if (order.version > 0)
    facts.push(
      ['凭证版本', String(order.version)],
      ['实装量（吨）', tons(order.loadedKg)],
      ['实卸量（吨）', tons(order.unloadedKg)],
      ['结算量（吨）', tons(order.settlementKg)],
      ['结算货款（元）', money(order.settlementFen)],
    );
  if (order.shortfallFen > 0) facts.push(['待补款（元）', money(order.shortfallFen)]);
  const card = infoCard('订单明细', facts, 'truck');
  if (order.version > 0) card.append(...proofActions(order, options));
  return card;
}

function orderForms(order, options, reload) {
  const blocks = [];
  function action(actionName, title, label, fields, values, success) {
    const form = buildForm(fields, label, {
      run: async (input) =>
        tradeRequest(options, orderPath(order.id) + '/' + actionName, await values(input)),
      success,
      onSaved: reload,
    });
    blocks.push(formCard(title, form));
  }
  if (order.status === 'PENDING') {
    action('accept', '核实供货及运力', '确认接单', [], () => ({}), '订单已接单。');
    action(
      'reject',
      '无法按约配送',
      '拒单并解冻',
      [inputField('拒单原因', 'reason', { required: true, maxLength: 200 })],
      (fields) => {
        const reason = fields.get('reason').trim();
        if (!reason) throw new Error('请填写拒单原因。');
        return { reason };
      },
      '订单已拒绝，已释放本单冻结。',
    );
  }
  if (order.status === 'ACCEPTED')
    action('start', '配送操作', '开始配送', [], () => ({}), '配送已开始。');
  if (order.status === 'IN_TRANSIT') {
    action(
      'fulfill',
      '交货资料',
      '提交买家复核',
      [
        inputField('实装量（吨）', 'loaded', { inputMode: 'decimal', required: true }),
        inputField('实卸量（吨）', 'unloaded', { inputMode: 'decimal', required: true }),
        proofField('装货磅单', 'loadedProof'),
        proofField('卸货磅单', 'unloadedProof'),
      ],
      async (fields) => ({
        loadedKg: scaledInteger(fields.get('loaded'), 3, '实装量'),
        unloadedKg: scaledInteger(fields.get('unloaded'), 3, '实卸量'),
        loadedProof: await readProof(fields.get('loadedProof'), '装货磅单'),
        unloadedProof: await readProof(fields.get('unloadedProof'), '卸货磅单'),
      }),
      '交货资料已提交，等待买家确认。',
    );
  }
  if (order.status === 'SELLER_CONFIRM') {
    action(
      'confirm',
      '确认实际结算货款',
      '确认结算',
      [],
      () => ({ version: order.version }),
      '订单已完成结算。',
    );
  }
  if (blocks.length > 1) {
    const actions = element('div', undefined, 'detail-card');
    actions.append(...blocks);
    return [actions];
  }
  return blocks;
}

async function sellerOrders(options, writable) {
  const workspace = element('div', undefined, 'detail-layout');
  const list = queryTable(
    '配送订单',
    [
      { key: 'id', label: '订单号' },
      { key: 'buyerName', label: '买家企业' },
      { key: 'deliveryAddressName', label: '收货站' },
      { key: 'quantity', label: '采购量（吨）', amount: true },
      { key: 'arrival', label: '要求到站（北京时间）' },
      { key: 'state', label: '状态' },
      { key: 'view', label: '详情' },
    ],
    '暂无配送订单。',
  );
  const requested = new URLSearchParams(location.search).get('id');
  const result = statusLine();

  async function reload() {
    const { orders } = await tradeRequest(options, '/api/orders');
    if (!requested) {
      list.update(
        orders.map((item) => ({
          ...item,
          quantity: tons(item.quantityKg),
          arrival: dateLabel(item.arrivalAt),
          state: orderBadge(item.status),
          view: directoryLink('seller-orders', item.id, '查看详情', '查看订单 ' + item.id),
        })),
      );
      return;
    }
    const order = orders.find(({ id }) => id === requested);
    if (!order) {
      workspace.replaceChildren(element('p', '当前订单不存在或无法访问。'));
      return;
    }
    workspace.replaceChildren(
      orderDetails(order, options),
      ...(writable
        ? orderForms(order, options, async () => {
            await reload();
            showStatus(result, 'success', '订单状态已更新。');
            workspace.querySelector('h2')?.focus();
          })
        : []),
    );
    const heading = workspace.querySelector('h2');
    if (heading) heading.tabIndex = -1;
  }

  await reload();
  if (!requested) return [list.panel];
  const back = directoryLink('seller-orders', null, '返回配送订单');
  return [back, result, workspace];
}

export async function renderBackofficeTrade(page, data, options) {
  const writable = data.tradeWritable !== false && !options.readOnly;
  switch (page) {
    case 'seller-quotes':
      return sellerQuotes(data, options, writable);
    case 'seller-orders':
      return sellerOrders(options, writable);
    case 'ops-deposits':
      return opsDeposits(data, options, writable);
    case 'ops-ledger':
      return opsLedger(data, options);
    case 'ops-reset':
      return opsReset(options, writable);
    default:
      throw new Error('无法打开该交易页面。');
  }
}
