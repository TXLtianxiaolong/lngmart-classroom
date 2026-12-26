import { button, choice, element, formField, formatYuan, searchableList } from './ui.js';
import { auditPanel } from './audit.js';
import { proofEditor, proofLinks } from './proofs.js';

async function trade(options, payload) {
  const response = await fetch(
    '/api/trade',
    payload
      ? {
          ...options,
          method: 'POST',
          headers: { ...options.headers, 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        }
      : options,
  );
  const data = await response.json().catch(() => null);
  if (!response.ok || !data)
    throw new Error(data?.error?.message || '交易服务未返回结果，请刷新核对。');
  return data;
}

function field(name, label, attributes = {}) {
  return formField(label, element('input'), { name, required: true, ...attributes });
}

function decimal(name, label, places = 2, value = '') {
  return field(name, label, {
    inputMode: 'decimal',
    value,
    pattern: '[0-9]+([.][0-9]{1,' + places + '})?',
    title: '请输入正数，最多 ' + places + ' 位小数',
  });
}

function units(value, places = 2) {
  const [whole, part = ''] = value.split('.');
  const amount = Number(whole + part.padEnd(places, '0'));
  if (!Number.isSafeInteger(amount) || amount <= 0)
    throw new Error('请检查金额或重量，应为正数且不能超过安全范围。');
  return amount;
}

function dateTime(value) {
  return new Date(value).toLocaleString('zh-CN', { hour12: false });
}

function panel(title, description) {
  const box = element('section', undefined, 'panel edit-form trade-panel');
  box.append(element('h2', title));
  if (description) box.append(element('p', description, 'trade-note'));
  return box;
}

function editor(options, reload, fields, actions, build, disabled = false) {
  const form = element('form');
  const grid = element('div', undefined, 'form-grid');
  grid.append(...fields);
  const controls = element('div', undefined, 'form-actions');
  for (const [action, label] of actions) {
    const submit = button(label, 'submit', controls.children.length ? 'button' : 'button primary');
    submit.value = action;
    submit.disabled = disabled;
    controls.append(submit);
  }
  const result = element('p', undefined, 'form-result');
  result.setAttribute('role', 'status');
  form.append(grid, controls, result);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const panel = form.closest('.trade-panel');
    if (!event.submitter || disabled || panel.inert) return;
    const action = event.submitter.value;
    const values = Object.fromEntries(new FormData(form));
    result.dataset.kind = 'loading';
    result.textContent = '正在提交…';
    panel.inert = true;
    try {
      await trade(options, { action, ...build(values) });
      if (!options.signal.aborted) await reload(event.submitter.textContent + '成功，已更新记录。');
    } catch (error) {
      if (options.signal.aborted) return;
      result.dataset.kind = 'error';
      result.textContent =
        error instanceof TypeError ? '连接中断，请先刷新核对是否已提交。' : error.message;
      panel.inert = false;
    }
  });
  return form;
}

export async function showQuotes({ sourceSites }, options, record, reload) {
  const { quotes } = await trade(options);
  const box = panel(
    '新报价',
    sourceSites.length
      ? '按本地时间填写截止时间，买家查价时另计线路运费。'
      : '暂无可用货源，请先启用货源地。',
  );
  const source = choice(
    sourceSites.map((site) => ({ label: site.name, value: site.id })),
    '请选择货源地',
    'sourceId',
  );
  box.append(
    editor(
      options,
      reload,
      [
        formField('货源地', source),
        decimal('price', '出厂价（元/吨）'),
        field('expiresAt', '有效期至', { type: 'datetime-local' }),
      ],
      [['quote', '发布报价']],
      ({ sourceId, price, expiresAt }) => ({
        sourceId,
        priceFenPerTon: units(price),
        expiresAt: new Date(expiresAt).toISOString(),
      }),
      !sourceSites.length,
    ),
  );
  return [
    box,
    ...searchableList({
      label: '已发布报价',
      placeholder: '货源地或报价编号',
      emptyMessage: '暂无报价，请先发布。',
      searchValue: (row) => row.sourceName + ' ' + row.id,
      columns: [
        { key: 'id', label: '报价编号' },
        { key: 'sourceName', label: '货源地' },
        { key: 'price', label: '出厂价（元/吨）', amount: true },
        { key: 'expiry', label: '有效期至' },
        { key: 'state', label: '状态' },
      ],
      rows: quotes.map((q) => ({
        ...q,
        price: formatYuan(q.priceFenPerTon),
        expiry: dateTime(q.expiresAt),
        state:
          Date.parse(q.expiresAt) <= Date.now()
            ? '已到期'
            : sourceSites.some((s) => s.id === q.sourceId)
              ? '有效期内'
              : '货源已停用',
      })),
    }),
  ];
}

function ledgerList(ledger, label) {
  return searchableList({
    label,
    placeholder: '付款单号或订单号',
    persistFilters: true,
    emptyMessage: '暂无流水，登记到账后可在此核对。',
    searchValue: (row) => [row.paymentNo, row.orderId, row.buyerName].join(' '),
    columns: [
      { key: 'time', label: '发生时间' },
      { key: 'buyerName', label: '买家企业' },
      { key: 'type', label: '类型' },
      { key: 'amount', label: '金额（元）', amount: true },
      { key: 'paymentNo', label: '付款单号' },
      { key: 'orderId', label: '订单号' },
      { key: 'revision', label: '版本' },
    ],
    rows: ledger.map((row) => ({
      ...row,
      time: dateTime(row.createdAt),
      amount: formatYuan(row.amountFen),
      revision: row.version ? 'V' + row.version : null,
    })),
  });
}

export async function showLedger(data, options, record, reload) {
  const snapshot = await trade(options);
  return [auditPanel(snapshot, options, reload), ...ledgerList(snapshot.ledger, '全部流水')];
}

export async function showDeposits({ accounts }, options, record, reload) {
  const { orders, ledger } = await trade(options);
  const box = panel(
    '核对收款凭据',
    accounts.length
      ? '普通到账无需关联订单。指定补款请选择凭据原版本，按当前有效确认版本的差额补冻。'
      : '暂无买家账户，请先核实开户情况。',
  );
  const buyer = choice(
    accounts.map((a) => ({ label: a.buyerName, value: a.buyerId })),
    '请选择买家企业',
    'buyerId',
  );
  const association = element('select');
  association.name = 'association';
  const reference = element('p', undefined, 'trade-note');
  reference.setAttribute('role', 'status');
  association.addEventListener('change', () => {
    reference.textContent = association.value ? association.selectedOptions[0].text : '';
  });
  const balance = element('p', undefined, 'trade-note');
  function syncBuyer() {
    association.replaceChildren(new Option('普通到账', ''));
    reference.textContent = '';
    for (const order of orders.filter((o) => o.buyerId === buyer.value)) {
      for (const r of order.records.filter((r) => r.buyerConfirmed)) {
        association.add(
          new Option(
            '补款 V' + r.version + ' · ' + order.id + ' · ' + order.status,
            JSON.stringify({ orderId: order.id, version: r.version }),
          ),
        );
      }
    }
    const account = accounts.find((a) => a.buyerId === buyer.value);
    balance.textContent = account
      ? '总余额 ' +
        formatYuan(account.totalFen) +
        ' 元 · 冻结 ' +
        formatYuan(account.reservedFen) +
        ' 元 · 可用 ' +
        formatYuan(account.availableFen) +
        ' 元'
      : '';
  }
  syncBuyer();
  buyer.addEventListener('change', syncBuyer);
  const form = editor(
    options,
    reload,
    [
      formField('买家企业', buyer),
      formField('款项归属', association),
      field('paymentNo', '付款单号'),
      decimal('amount', '实收金额（元）'),
    ],
    [['deposit', '登记到账']],
    (values) => ({
      buyerId: values.buyerId,
      paymentNo: values.paymentNo.trim(),
      amountFen: units(values.amount),
      ...JSON.parse(values.association || '{}'),
    }),
    !accounts.length,
  );
  form.querySelector('.form-grid').after(balance, reference);
  box.append(form);
  return [
    box,
    ...ledgerList(
      ledger.filter((row) => row.type === '到账'),
      '到账记录',
    ),
  ];
}

function recordDetails(r, current, order) {
  const byUnload = order.settlementBasis === 'UNLOADED_WEIGHT';
  const details = element('details', undefined, 'trade-record');
  details.open = current;
  const state = r.reason
    ? r.buyerConfirmed
      ? '买家确认已失效'
      : '已退回'
    : r.sellerConfirmed
      ? '双方已确认 · 结算依据'
      : r.buyerConfirmed
        ? '买家已确认'
        : '待买家确认';
  details.append(
    element('summary', 'V' + r.version + ' · ' + state + ' · ' + formatYuan(r.amountFen) + ' 元'),
    element(
      'p',
      '车次 ' +
        r.trip +
        ' · 实装 ' +
        r.loadedKg / 1000 +
        ' 吨 · 实收 ' +
        r.unloadedKg / 1000 +
        ' 吨',
    ),
    element(
      'p',
      '合同计量：' +
        (byUnload ? '按卸' : '按装') +
        '结算 · 结算量 ' +
        (byUnload ? r.unloadedKg : r.loadedKg) / 1000 +
        ' 吨',
    ),
    element('p', '装货凭证原件：' + r.loadProof),
    element('p', '卸货凭证原件：' + r.unloadProof),
  );
  if (r.reason) details.append(element('p', '退回原因：' + r.reason, 'trade-warning'));
  proofLinks(details, order.id, r.version, 'seller');
  return details;
}

function orderPanel(order, options, reload) {
  const { id, version, status, cancelBy, records } = order;
  const byUnload = order.settlementBasis === 'UNLOADED_WEIGHT';
  const basis = byUnload ? '按卸结算' : '按装结算';
  const box = panel(
    order.sourceName + ' → ' + order.addressName,
    order.buyerName + ' · ' + id + ' · 要求到站 ' + dateTime(order.arrivalAt),
  );
  box.querySelector('h2').append(element('span', status, 'badge positive'));
  const stats = element('dl', undefined, 'trade-stats');
  for (const [label, value] of [
    ['采购量（吨）', order.weightKg / 1000],
    ['到站价（元/吨）', formatYuan(order.deliveredFenPerTon)],
    ['预计货款（元）', formatYuan(order.estimatedFen)],
    ['本单冻结（元）', formatYuan(order.reservedFen)],
  ]) {
    const item = element('div');
    item.append(element('dt', label), element('dd', value));
    stats.append(item);
  }
  box.append(stats);
  const latest = records.find((r) => r.version === version);
  for (const r of [...records].sort((a, b) => b.version - a.version))
    box.append(recordDetails(r, r === latest, order));
  const actionForm = (actions, fields = [], extra = () => ({})) =>
    editor(options, reload, fields, actions, (values) => ({
      orderId: id,
      version,
      ...extra(values),
    }));
  if (status === '待接单') {
    box.append(
      element('p', '请核实货源与运力。拒单后终止履约并释放本单冻结。', 'trade-note'),
      actionForm([
        ['accept', '接单'],
        ['reject', '拒单'],
      ]),
    );
  } else if (status === '已接单') {
    const actions = [['dispatch', '开始配送']];
    if (cancelBy !== 'seller')
      actions.push(['cancel', cancelBy === 'buyer' ? '同意取消' : '申请取消']);
    box.append(
      element(
        'p',
        cancelBy === 'buyer'
          ? '买家已申请取消。'
          : cancelBy === 'seller'
            ? '已申请取消，等待买家同意。'
            : '发车前双方同意可取消订单。',
        'trade-note',
      ),
      actionForm(actions),
    );
  } else if (['待更正', '履约中'].includes(status)) {
    box.append(
      element(
        'p',
        basis + '，以' + (byUnload ? '实收量' : '实装量') + '为准。请按订单号与车次核对两地原件。',
        'trade-note',
      ),
      actionForm(
        [['submit', latest ? '重提交货资料' : '提交交货资料']],
        [
          field('trip', '车次', { value: latest?.trip ?? '' }),
          decimal('loaded', '实装量（吨）', 3, latest ? latest.loadedKg / 1000 : ''),
          decimal('unloaded', '实收量（吨）', 3, latest ? latest.unloadedKg / 1000 : ''),
          field('loadProof', '装货凭证原件引用', { value: latest?.loadProof ?? '' }),
          field('unloadProof', '卸货凭证原件引用', { value: latest?.unloadProof ?? '' }),
        ],
        (values) => ({
          trip: values.trip.trim(),
          loadedKg: units(values.loaded, 3),
          unloadedKg: units(values.unloaded, 3),
          loadProof: values.loadProof.trim(),
          unloadProof: values.unloadProof.trim(),
          ...(values.loadFileId ? { loadFileId: values.loadFileId } : {}),
          ...(values.unloadFileId ? { unloadFileId: values.unloadFileId } : {}),
        }),
      ),
    );
    proofEditor(box.querySelector('form'), order, options);
  } else if (status === '待卖家确认') {
    const correction = element('details', undefined, 'trade-record');
    correction.append(
      element('summary', '资料有误，退回更正'),
      actionForm([['return', '退回更正']], [field('reason', '退回原因')], (values) => ({
        reason: values.reason.trim(),
      })),
    );
    box.append(
      element(
        'strong',
        basis +
          ' · ' +
          (byUnload ? latest.unloadedKg : latest.loadedKg) / 1000 +
          ' 吨 · 应收 ' +
          formatYuan(latest.amountFen) +
          ' 元',
      ),
      actionForm([['confirm', '最终确认并扣款']]),
      correction,
    );
  } else if (status === '已完成') {
    box.append(element('strong', basis + ' · 已扣款 ' + formatYuan(order.settledFen) + ' 元'));
  } else if (status === '已拒单' || status === '已取消') {
    box.append(element('p', '本单已解冻，未扣款。', 'trade-note'));
  }
  return box;
}

export async function showOrders(data, options, record, reload) {
  const { orders } = await trade(options);
  const url = new URL(location.href);
  const id = url.searchParams.get('id');
  const selected = orders.find((order) => order.id === id);
  if (id !== null) {
    const back = element('a', '返回订单列表', 'button');
    url.searchParams.delete('id');
    back.href = url.href;
    const box = selected
      ? orderPanel(selected, options, reload)
      : panel('无法查看该订单', '订单不存在或不在当前卖家的可见范围内。请返回订单列表核对。');
    box.append(back);
    return [box];
  }
  return searchableList({
    label: '配送订单',
    placeholder: '订单号或买家',
    persistFilters: true,
    searchValue: (row) => [row.id, row.buyerName, row.addressName].join(' '),
    emptyMessage: '暂无订单。发布报价后，买家下单的记录会显示在这里。',
    columns: [
      { key: 'id', label: '订单号' },
      { key: 'buyerName', label: '买家企业' },
      { key: 'addressName', label: '收货地' },
      { key: 'tons', label: '采购量（吨）', amount: true },
      { key: 'status', label: '状态' },
      { key: 'action', label: '操作' },
    ],
    rows: orders.map((order) => {
      const action = button('查看订单');
      action.addEventListener('click', () => {
        const target = new URL(location.href);
        target.searchParams.set('id', order.id);
        location.assign(target.href);
      });
      return { ...order, tons: order.weightKg / 1000, action };
    }),
  });
}
