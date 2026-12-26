import { button, choice, dataTable, element, formField, settlementBasisLabel } from '../ui.js';
import {
  action,
  api,
  confirmAction,
  evidencePanel,
  fileData,
  money,
  statusTag,
  tons,
} from '../trade.js';
import { dateLabel } from './location-display.js';

function group(className, ...children) {
  const block = element('div', undefined, className);
  block.append(...children);
  return block;
}

function hint(text) {
  return element('p', text, 'tr-muted');
}

function primary(text) {
  return button(text, 'submit', 'button primary');
}

function decimalInput(name, placeholder) {
  return Object.assign(element('input'), {
    name,
    placeholder,
    required: true,
    inputMode: 'decimal',
    autocomplete: 'off',
    spellcheck: false,
  });
}

// 直接拼接小数位，避免浮点运算把金额或重量截断。
function scaled(input, digits, label) {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(input.value.trim());
  const fraction = match?.[2] ?? '';
  const amount = match && Number(match[1] + fraction.padEnd(digits, '0'));
  if (!Number.isSafeInteger(amount) || amount <= 0 || fraction.length > digits) {
    throw new Error(`${label}须为正数，最多保留 ${digits} 位小数。`);
  }
  return amount;
}

// 写入成功后，即使回读失败也只允许重试查询，不把已提交的动作重复发出。
function transactionView(root, read, render, initial) {
  const content = element('div', undefined, 'trade');
  const notice = element('div', undefined, 'tr-feedback');
  notice.setAttribute('role', 'status');
  notice.setAttribute('aria-live', 'polite');
  notice.tabIndex = -1;
  notice.hidden = true;
  root.append(notice, content);
  let pending = false;

  async function run(write, success = '') {
    if (pending || !root.contains(content)) return;
    pending = true;
    content.inert = true;
    notice.hidden = false;
    notice.dataset.kind = 'info';
    notice.textContent = write ? '正在提交…' : '正在读取…';
    let reading = !write;
    try {
      if (write) {
        await write();
        reading = true;
        notice.textContent = '操作成功，正在更新记录…';
      }
      const value = await read();
      if (!root.contains(content)) return;
      content.replaceChildren(...render(value, run));
      content.inert = false;
      notice.textContent = success;
      notice.dataset.kind = 'success';
      notice.hidden = !success;
      if (success) notice.focus();
    } catch (error) {
      const denied = [401, 403].includes(error.status);
      const refresh = reading || error.status === 409;
      content.inert = denied || refresh;
      const prefix = reading && success ? '操作已提交，读取最新记录失败。' : '';
      notice.dataset.kind = 'error';
      notice.textContent = prefix + error.message;
      if (denied) {
        content.replaceChildren();
        notice.append(' 请重新选择身份。');
      } else if (refresh) {
        const retry = button(reading ? '重新读取' : '刷新最新记录');
        retry.onclick = () => run(null, reading ? success : '已更新，请重新核对。');
        notice.append(retry);
      }
      notice.focus();
    } finally {
      pending = false;
    }
  }
  if (initial) content.replaceChildren(...render(initial, run));
  else return run();
}

function quoteHistory(quotes) {
  const { panel } = dataTable({
    label: '报价记录',
    columns: [
      { key: 'sourceName', label: '货源地' },
      { key: 'price', label: '出厂价（元/吨）', amount: true },
      { key: 'expiry', label: '有效期至（北京时间）' },
      { key: 'state', label: '状态' },
    ],
    rows: quotes.map((quote) => ({
      sourceName: quote.sourceName,
      price: money(quote.factoryFenPerTon),
      expiry: dateLabel(quote.expiresAt),
      state: quote.active
        ? element('span', '有效', 'badge positive')
        : element('span', Date.parse(quote.expiresAt) <= Date.now() ? '已过期' : '已失效', 'badge'),
    })),
    emptyMessage: '暂无报价。选择启用的货源地，填写价格和截止时间后发布。',
  });
  return panel;
}

export async function showSellerQuotes(root, data) {
  const sites = data.sourceSites.map((site) => ({ value: site.id, label: site.name }));
  return transactionView(
    root,
    () => api('seller', '/quotes'),
    (quotes, run) => {
      const form = element('form', undefined, 'tr-card');
      const source = choice(sites, '请选择货源地', 'sourceSiteId');
      const price = decimalInput('factoryPrice', '例如 3800.00…');
      const expires = Object.assign(element('input'), {
        type: 'datetime-local',
        name: 'expiresAt',
        required: true,
        autocomplete: 'off',
      });
      const publish = primary('发布报价');
      publish.disabled = !sites.length;
      form.append(
        element('h2', '供货条件'),
        group(
          'tr-grid',
          formField('货源地', source),
          formField('出厂价（元/吨）', price),
          formField('报价截止时间（北京时间）', expires),
        ),
        group(
          'tr-row',
          publish,
          hint(
            sites.length
              ? '买家按收货地匹配运费，已下单的成交价保持不变。'
              : '暂无启用的货源地，请先在货源地目录中启用。',
          ),
        ),
      );
      form.onsubmit = (event) => {
        event.preventDefault();
        run(() => {
          const factoryFenPerTon = scaled(price, 2, '出厂价');
          const deadline = new Date(expires.value + '+08:00');
          if (!(deadline.getTime() > Date.now())) throw new Error('报价截止时间须晚于当前时间。');
          return api('seller', '/quotes', {
            sourceSiteId: source.value,
            factoryFenPerTon,
            expiresAt: deadline.toISOString(),
          });
        }, '报价已发布。');
      };
      return [form, element('h2', '报价记录'), quoteHistory(quotes)];
    },
  );
}

function fact(label, value, highlight = false) {
  return group(
    '',
    element('div', label, 'tr-muted'),
    element('strong', value, highlight ? 'tr-price' : ''),
  );
}

function amount(fen) {
  return fen == null ? '—' : money(fen) + ' 元';
}

function weight(kg) {
  return kg == null ? '待上传' : tons(kg) + ' 吨';
}

function rejectForm(order, send) {
  const details = element('details');
  const reason = Object.assign(element('textarea'), {
    name: 'reason',
    maxLength: 500,
    required: true,
    rows: 2,
    placeholder: '请说明无法供货的原因…',
    autocomplete: 'off',
  });
  const form = element('form');
  form.append(
    formField('拒单原因', reason),
    group(
      'tr-row',
      button('确认拒单', 'submit', 'button danger'),
      hint('拒单将关闭订单并释放本单冻结，买家可查看原因。'),
    ),
  );
  reason.oninput = () => reason.setCustomValidity('');
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (!reason.value.trim()) {
      reason.setCustomValidity('请填写拒单原因。');
      reason.reportValidity();
      return;
    }
    const text = reason.value.trim();
    const confirmed = await confirmAction({
      title: '确认拒单并关闭订单？',
      description: order.orderNo + ' · ' + order.sourceName + ' → ' + order.addressName,
      details: [
        ['拒单原因', text],
        ['释放本单冻结', amount(order.reservedFen) + ' 元', true],
        ['订单结果', '已关闭；买家可查看原因，订单不可恢复'],
      ],
      confirmLabel: '确认拒单并关闭',
    });
    if (confirmed) send('reject', '订单已关闭，本单冻结已释放。', { reason: text });
  };
  details.append(element('summary', '拒单'), form);
  return details;
}

function loadingForm(order, run) {
  const form = element('form');
  const kg = decimalInput('loadedTons', '例如 20.000…');
  const file = Object.assign(element('input'), {
    type: 'file',
    name: 'loading',
    accept: 'image/png,image/jpeg,application/pdf',
    required: true,
  });
  form.append(
    group('tr-grid', formField('实装量（吨）', kg), formField('装货磅单原件', file)),
    group(
      'tr-row',
      primary(order.loadedKg == null ? '上传装货磅单' : '更新装货磅单'),
      hint('PNG、JPEG 或 PDF，最大 3 MiB。'),
    ),
  );
  form.onsubmit = (event) => {
    event.preventDefault();
    run(async () => {
      const weightKg = scaled(kg, 3, '实装量');
      const original = await fileData(file.files[0]);
      if (!form.isConnected) return;
      await action('seller', order, 'loading', { weightKg, fileData: original });
    }, '装货磅单已上传。');
  };
  return form;
}

function sellerNextStep(order, correction, corrected) {
  const gap = order.shortfallFen;
  switch (order.status) {
    case 'PENDING_ACCEPTANCE':
      return {
        tone: 'warning',
        text: '请核对采购量、到站时间和目的站，确认供货后接单；无法供货请说明原因拒单。',
      };
    case 'ACCEPTED':
      return { tone: 'info', text: '已接单。请在实际发车时点击“开始配送”，让买家看到进度。' };
    case 'IN_TRANSIT':
      if (order.loadedKg == null && order.unloadedKg == null)
        return {
          tone: 'warning',
          text: '请上传装货磅单并填写实装量，同时等待买家提交卸货磅单。',
        };
      if (order.loadedKg == null)
        return { tone: 'warning', text: '买家卸货资料已到，请上传装货磅单和实装量。' };
      if (order.unloadedKg == null)
        return { tone: 'info', text: '装货资料已保存。请等待买家上传卸货磅单，再汇总提交。' };
      return { tone: 'warning', text: '双方资料已齐，请核对重量后汇总提交，等待买家确认。' };
    case 'CORRECTION_REQUIRED':
      return corrected
        ? { tone: 'warning', text: '补正材料已更新，请核对后重新提交给买家确认。' }
        : {
            tone: 'danger',
            text: '买家已退回。请由原提交方补正有误的装货或卸货磅单，上传新的原件后再重提。',
          };
    case 'PENDING_BUYER':
      return {
        tone: 'info',
        text: '第 ' + order.revision + ' 版资料已提交，正在等待买家核对；退回后再修改本方凭证。',
      };
    case 'PENDING_SELLER':
      return {
        tone: 'warning',
        text:
          '买家已确认第 ' +
          order.revision +
          ' 版。请核对结算量与应收金额，最终确认后将扣款并释放本单冻结。',
      };
    case 'AWAITING_FUNDS':
      return gap > 0
        ? {
            tone: 'danger',
            text:
              '应结金额超过本单冻结与可用余额，还缺 ' +
              money(gap) +
              ' 元。请买家补款，到账后本单会等额锁定专款。',
          }
        : {
            tone: 'warning',
            text: '资金已足额，请再次确认结算。系统将扣款并释放本单全部冻结。',
          };
    case 'COMPLETED':
      return {
        tone: 'success',
        text: '订单已完成，实际扣款 ' + money(order.settlementFen) + ' 元，本单冻结已全部释放。',
      };
    case 'CLOSED':
      return {
        tone: 'neutral',
        text: '订单已关闭，本单冻结 ' + money(order.estimatedFen) + ' 元已释放，未扣款。',
      };
    default:
      return { tone: 'info', text: '请核对订单状态后继续操作。' };
  }
}

function renderOrder(order, run) {
  const allowed = (verb) => order.allowedActions.includes(verb);
  const correction = order.status === 'CORRECTION_REQUIRED';
  const lastVersion = order.history.at(-1);
  const currentEvidenceIds = ['loading', 'unloading'].map(
    (kind) => order.evidence.findLast((item) => item.kind === kind)?.evidenceId,
  );
  const corrected =
    !correction ||
    !lastVersion ||
    lastVersion.evidenceIds.some((id, index) => id !== currentEvidenceIds[index]);
  const needsCorrection = correction && !corrected;
  const next = sellerNextStep(order, correction, corrected);
  const send = (verb, message, extra) => run(() => action('seller', order, verb, extra), message);
  const card = element('article', undefined, 'tr-card');
  card.append(
    group('tr-row', element('h2', order.orderNo), statusTag(order.status)),
    element('strong', order.sourceName + ' → ' + order.addressName),
    hint([order.buyerName, order.address].filter(Boolean).join(' · ')),
  );
  if (order.reason)
    card.append(
      element(
        'strong',
        (order.status === 'CLOSED' ? '拒单原因：' : '退回原因：') + order.reason,
        'tr-reason',
      ),
    );
  card.append(
    element('p', next.text, 'tr-next tr-next--' + next.tone),
    group(
      'tr-grid',
      fact('要求到站（北京时间）', dateLabel(order.requiredArrivalAt)),
      fact('采购量', weight(order.plannedKg)),
      fact('成交到站价', money(order.deliveredFenPerTon) + ' 元/吨'),
      fact('本单冻结（含专款）', amount(order.reservedFen)),
    ),
  );
  if (allowed('accept')) {
    const accept = button('接单', 'button', 'button primary');
    accept.onclick = () => send('accept', '已接单，请在实际发车时开始配送。');
    card.append(group('tr-row', accept));
  }
  if (allowed('reject')) card.append(rejectForm(order, send));
  if (allowed('dispatch')) {
    const dispatch = button('开始配送', 'button', 'button primary');
    dispatch.onclick = () => send('dispatch', '已开始配送。');
    card.append(group('tr-row', dispatch));
  }
  if (
    allowed('loading') ||
    order.evidence.length ||
    order.history.length ||
    order.settlementKg != null
  ) {
    card.append(
      group(
        'tr-grid',
        fact('实装量', weight(order.loadedKg)),
        fact('实卸量', weight(order.unloadedKg)),
        fact(
          settlementBasisLabel(order.settlementBasis) + ' · 结算量',
          correction
            ? '待重新提交'
            : order.settlementKg == null
              ? '待汇总'
              : weight(order.settlementKg),
        ),
        fact(
          order.status === 'COMPLETED' ? '实际扣款' : '应收金额',
          correction ? '待重新汇总' : amount(order.settlementFen),
          !correction,
        ),
      ),
    );
    if (order.evidence.length || order.history.length) card.append(evidencePanel('seller', order));
  }
  const upload = allowed('loading') ? loadingForm(order, run) : null;
  if (upload) card.append(upload);
  const missing = [];
  if (order.loadedKg == null) missing.push('请上传装货磅单和实装量。');
  if (order.unloadedKg == null) missing.push('等待买家上传卸货磅单和实卸量，上传后刷新即可。');
  if (missing.length && (allowed('loading') || allowed('submit')))
    card.append(hint(missing.join('')));
  if (needsCorrection)
    card.append(hint('退回后尚未补正：请重新上传有误的装货或卸货磅单，上传成功后再汇总提交。'));
  if (allowed('submit')) {
    const submit = button(correction ? '补正重提' : '汇总提交', 'button', 'button primary');
    submit.disabled = missing.length > 0 || needsCorrection;
    if (upload && !missing.length) {
      const reminder = hint('请先上传新装货磅单，再汇总提交。');
      reminder.hidden = true;
      upload.oninput = () => {
        const editing = Boolean(
          upload.elements.loadedTons.value || upload.elements.loading.files.length,
        );
        submit.disabled = editing || needsCorrection;
        reminder.hidden = !editing;
      };
      card.append(reminder);
    }
    submit.onclick = () => send('submit', '交货资料已提交，等待买家确认。');
    card.append(group('tr-row', submit));
  }
  const awaiting = order.status === 'AWAITING_FUNDS';
  if (awaiting)
    card.append(
      group(
        'tr-row',
        fact('补款缺口', amount(order.shortfallFen), order.shortfallFen > 0),
        hint(
          order.shortfallFen === 0
            ? '资金已补足，请再次确认结算。'
            : '请等待运营按本单登记专款，再重新核对缺口。',
        ),
      ),
    );
  if (allowed('settle')) {
    const checkingGap = awaiting && order.shortfallFen > 0;
    const settle = button(
      checkingGap ? '重新核对缺口' : awaiting ? '再次确认结算' : '最终确认',
      'button',
      checkingGap ? 'button' : 'button primary',
    );
    if (checkingGap) {
      settle.onclick = () => send('settle', '已重新核对补款缺口。');
    } else {
      settle.onclick = async () => {
        const confirmed = await confirmAction({
          title: awaiting ? '确认再次结算？' : '确认最终结算？',
          description: order.orderNo + ' · ' + order.sourceName + ' → ' + order.addressName,
          details: [
            [
              '结算公式',
              weight(order.settlementKg) + ' 吨 × ' + money(order.deliveredFenPerTon) + ' 元/吨',
            ],
            ['本次扣款', amount(order.settlementFen) + ' 元', true],
            ['释放本单冻结', amount(order.reservedFen) + ' 元'],
            ['完成后状态', '已完成，操作不可撤销'],
          ],
          confirmLabel: '确认扣款并完成',
        });
        if (confirmed)
          send('settle', '已完成结算，实际扣款 ' + amount(order.settlementFen) + ' 元。');
      };
    }
    card.append(
      group(
        'tr-row',
        settle,
        hint(
          checkingGap
            ? '补款到账后点击“重新核对缺口”；缺口为 0 时即可再次确认结算。'
            : '确认后将按订单到站价和结算量扣款，并释放本单全部冻结。',
        ),
      ),
    );
  }
  return [card];
}

const sellerFilters = [
  {
    key: 'todo',
    label: '待我处理',
    match: (order) =>
      order.allowedActions.length > 0 &&
      !(order.status === 'AWAITING_FUNDS' && order.shortfallFen > 0),
    empty: '目前没有需要你处理的订单',
    next: '新的待接单、补正或确认任务会显示在这里，也可以查看其他状态。',
  },
  {
    key: 'topup',
    label: '待补款',
    match: (order) => order.status === 'AWAITING_FUNDS' && order.shortfallFen > 0,
    empty: '目前没有等待补款的订单',
    next: '应结金额超过冻结和可用余额的订单会显示在这里。',
  },
  {
    key: 'waiting',
    label: '等待买家',
    match: (order) => order.status === 'PENDING_BUYER',
    empty: '目前没有等待买家确认的订单',
    next: '已提交磅单、等待买家核对的新版本会显示在这里。',
  },
  {
    key: 'completed',
    label: '已完成',
    match: (order) => order.status === 'COMPLETED',
    empty: '目前没有已完成订单',
    next: '双方确认并完成扣款的订单会归档在这里。',
  },
  {
    key: 'closed',
    label: '已关闭',
    match: (order) => order.status === 'CLOSED',
    empty: '目前没有被关闭的订单',
    next: '卖家拒单并释放冻结的订单会显示在这里。',
  },
  { key: 'all', label: '全部', match: () => true, empty: '', next: '' },
];

export async function showSellerOrders(root, data) {
  if (data.identity.role !== 'seller') return;
  const requestedFilter = new URLSearchParams(location.search).get('filter');
  let filter = sellerFilters.some((item) => item.key === requestedFilter)
    ? requestedFilter
    : 'todo';
  const syncFilter = () => {
    const url = new URL(location.href);
    if (filter === 'todo') url.searchParams.delete('filter');
    else url.searchParams.set('filter', filter);
    history.replaceState(history.state, '', url);
  };
  return transactionView(
    root,
    () => api('seller', '/orders'),
    (orders, run) => {
      if (!orders.length)
        return [
          group(
            'tr-card',
            element('h2', '暂无配送订单'),
            hint('发布报价后，买家下单的配送任务将在这里显示。'),
          ),
        ];
      const stats = element('div', undefined, 'tr-stats');
      stats.setAttribute('role', 'group');
      stats.setAttribute('aria-label', '按状态筛选订单');
      for (const item of sellerFilters) {
        const count = orders.filter(item.match).length;
        const control = button('', 'button', 'tr-stat' + (filter === item.key ? ' is-active' : ''));
        control.setAttribute('aria-pressed', String(filter === item.key));
        control.append(
          element('span', item.label, 'tr-stat-label'),
          element('strong', String(count), 'tr-stat-count'),
        );
        control.onclick = () => {
          if (filter === item.key) return;
          filter = item.key;
          syncFilter();
          run(null, '');
        };
        stats.append(control);
      }
      const selected = sellerFilters.find((item) => item.key === filter);
      const shown = orders.filter(selected.match);
      const blocks = [stats];
      if (!shown.length) {
        const card = group('tr-card', element('h2', selected.empty), hint(selected.next));
        if (filter !== 'all') {
          const all = button('查看全部订单');
          all.onclick = () => {
            filter = 'all';
            syncFilter();
            run(null, '');
          };
          card.append(group('tr-row', all));
        }
        blocks.push(card);
      } else blocks.push(...shown.map((order) => renderOrder(order, run)[0]));
      return blocks;
    },
  );
}
