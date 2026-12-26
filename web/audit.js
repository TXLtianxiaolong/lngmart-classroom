import { button, choice, element, formField, formatYuan, settlementBasisLabel } from './ui.js';

function money(fen) {
  return formatYuan(fen) + ' 元';
}
function time(value) {
  return new Date(value).toLocaleString('zh-CN', { hour12: false });
}

function timeline(orders, ledger) {
  const section = element('section');
  section.append(element('h2', '订单资金时间线'));
  if (!orders.length) {
    section.append(element('p', '暂无订单。下单后可在此追溯冻结、解冻及扣款。', 'trade-note'));
    return section;
  }
  const select = choice(
    orders.map((o) => ({ label: o.status + ' · ' + o.buyerName + ' · ' + o.id, value: o.id })),
    '选择订单',
    'timelineOrder',
  );
  select.value = orders[0].id;
  const output = element('div');
  output.setAttribute('aria-live', 'polite');
  function update() {
    const order = orders.find((o) => o.id === select.value);
    const list = element('ol');
    list.style.cssText = 'list-style:none;padding:0;margin:12px 0 0 8px;';
    let held = 0;
    for (const row of ledger.filter((row) => row.orderId === order.id).reverse()) {
      const debit = row.type === '扣款' || row.type === '冲正';
      if (row.type === '解冻') held -= row.amountFen;
      if (row.type === '冻结' || row.type === '补冻') held += row.amountFen;
      const item = element('li');
      item.style.cssText =
        'border-inline-start:2px solid var(--color-border);padding:0 0 16px 18px;position:relative';
      const marker = element('span');
      marker.style.cssText =
        'position:absolute;left:-6px;top:5px;border-radius:50%;width:10px;height:10px;background:var(--color-accent)';
      if (debit) marker.style.background = 'var(--color-danger)';
      if (row.type === '解冻') marker.style.background = 'var(--color-success)';
      const line = element('div');
      line.style.cssText =
        'display:flex;flex-wrap:wrap;justify-content:space-between;gap:4px 12px;font-variant-numeric:tabular-nums';
      line.append(
        element('strong', row.type + ' ' + money(row.amountFen)),
        element('span', '本单冻结 ' + money(held), 'trade-note'),
      );
      const details = [
        time(row.createdAt),
        row.version ? 'V' + row.version : '',
        row.paymentNo,
      ].filter(Boolean);
      item.append(marker, line, element('span', details.join(' · '), 'trade-note'));
      list.append(item);
    }
    output.replaceChildren(
      element(
        'p',
        order.id + ' · ' + settlementBasisLabel(order.settlementBasis) + ' · ' + order.status,
        'trade-note',
      ),
      list,
      element(
        'strong',
        '剩余冻结 ' +
          money(order.reservedFen) +
          (order.settledFen == null ? '' : ' · 已结算 ' + money(order.settledFen)),
      ),
    );
  }
  select.addEventListener('change', update);
  section.append(formField('选择订单', select), output);
  update();
  return section;
}

function corrections(ledger, reversals, options, reload) {
  const details = element('details', undefined, 'trade-record');
  details.append(element('summary', '到账冲正与记录'));
  const blocked = new Set(
    ledger.filter((row) => ['冲正', '补冻'].includes(row.type)).map((row) => row.paymentNo),
  );
  const eligible = ledger.filter((row) => row.type === '到账' && !blocked.has(row.paymentNo));
  details.append(
    element(
      'p',
      '全额冲正将减少企业总额和可用余额，原流水保留。已补冻、已冲正或可用不足的款项不能冲正。',
      'trade-note',
    ),
  );
  if (eligible.length) {
    const form = element('form');
    const select = choice(
      eligible.map((r) => ({
        label: r.paymentNo + ' · ' + r.buyerName + ' · ' + money(r.amountFen),
        value: r.paymentNo,
      })),
      '选择原到账',
      'paymentNo',
    );
    const reason = element('input');
    const result = element('p', undefined, 'form-result');
    result.setAttribute('role', 'status');
    const submit = button('全额冲正', 'submit');
    const grid = element('div', undefined, 'form-grid');
    grid.append(
      formField('原付款单', select),
      formField('冲正原因', reason, { required: true, name: 'reason', maxLength: 200 }),
    );
    const actions = element('div', undefined, 'form-actions');
    actions.append(submit);
    form.append(grid, actions, result);
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (form.inert) return;
      const original = eligible.find((r) => r.paymentNo === select.value);
      if (!reason.value.trim()) {
        result.textContent = '请填写冲正原因。';
        return;
      }
      if (
        !window.confirm(
          '确认冲正 ' +
            original.buyerName +
            ' 的付款单 ' +
            original.paymentNo +
            '？\n将从可用余额中扣回 ' +
            money(original.amountFen) +
            '。',
        )
      )
        return;
      form.inert = true;
      result.textContent = '正在冲正…';
      try {
        const response = await fetch('/api/trade', {
          ...options,
          method: 'POST',
          headers: { ...options.headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'reverse',
            paymentNo: original.paymentNo,
            reason: reason.value.trim(),
          }),
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error?.message || '冲正失败，请刷新核对。');
        if (!options.signal.aborted) await reload('冲正成功，已更新账户及流水。');
      } catch (error) {
        if (options.signal.aborted) return;
        result.dataset.kind = 'error';
        result.textContent =
          error instanceof TypeError || error instanceof SyntaxError
            ? '结果未知，请刷新核对后再操作。'
            : error.message;
        form.inert = false;
      }
    });
    details.append(form);
  } else details.append(element('p', '暂无可冲正的到账。'));
  for (const row of reversals)
    details.append(
      element(
        'p',
        [row.paymentNo, row.operatorName, time(row.createdAt), row.reason].join(' · '),
        'trade-note',
      ),
    );
  return details;
}

export function auditPanel({ orders, ledger, audit }, options, reload) {
  const box = element('section', undefined, 'panel edit-form trade-panel');
  const { issues, reversals, accountCount, orderCount } = audit;
  box.append(element('h2', '自动对账'));
  const summary = element(
    'p',
    '已核对 ' +
      accountCount +
      ' 个账户、' +
      orderCount +
      ' 笔订单 · ' +
      (issues.length ? issues.length + ' 项待核查' : '余额、冻结与扣款未见差异'),
    issues.length ? 'trade-warning' : 'trade-notice',
  );
  box.append(summary);
  if (issues.length) {
    const list = element('ul');
    for (const issue of issues)
      list.append(
        element(
          'li',
          [issue.buyerId, issue.orderId, issue.paymentNo, issue.message]
            .filter(Boolean)
            .join(' · '),
        ),
      );
    box.append(list, element('p', '请对照原始凭据核实，系统未自动修改账目。', 'trade-note'));
  }
  box.append(corrections(ledger, reversals, options, reload), timeline(orders, ledger));
  return box;
}
