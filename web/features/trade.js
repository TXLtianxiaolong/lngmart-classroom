import { button, element, formField, formatYuan, settlementBasisLabel } from '../ui.js';

export const yuan = (fen) => formatYuan(fen) + ' 元';
export const beijing = (stamp) =>
  new Intl.DateTimeFormat('zh-CN', {
    dateStyle: 'medium',
    timeStyle: 'medium',
    timeZone: 'Asia/Shanghai',
  }).format(stamp) + '（北京时间）';
export function units(value, digits = 3) {
  const [whole, fraction = ''] = value.trim().split('.');
  const n = Number(whole + fraction.padEnd(digits, '0'));
  if (
    !/^\d+(\.\d+)?$/.test(value.trim()) ||
    fraction.length > digits ||
    !Number.isSafeInteger(n) ||
    n <= 0
  )
    throw new Error('请输入大于零的有效数值，最多保留' + digits + '位小数。');
  return n;
}
export function total(kg, price) {
  const fen = Number((BigInt(kg) * BigInt(price) + 500n) / 1000n);
  if (!Number.isSafeInteger(fen) || fen < 1) throw new Error('货款须至少一分且在可计算范围内。');
  return fen;
}
export function facts(fields) {
  const dl = element('dl', undefined, 'trade-facts');
  for (const [key, value] of fields) {
    const item = element('div');
    item.append(element('dt', key), element('dd', value));
    dl.append(item);
  }
  return dl;
}
export function notice() {
  const box = element('div', undefined, 'trade-notice');
  box.setAttribute('role', 'status');
  return box;
}
export function showTradeError(message, signal, title = '操作未完成') {
  if (signal?.aborted) return;
  const dialog = element('dialog', undefined, 'trade-error');
  dialog.setAttribute('role', 'alertdialog');
  dialog.setAttribute('aria-labelledby', 'trade-error-title');
  dialog.setAttribute('aria-describedby', 'trade-error-message');
  const heading = element('h2', title);
  heading.id = 'trade-error-title';
  const description = element('p', message);
  description.id = 'trade-error-message';
  const dismiss = button('我知道了', 'button', 'button primary');
  const close = () => dialog.close();
  dismiss.onclick = close;
  dialog.onclose = () => {
    signal?.removeEventListener('abort', close);
    dialog.remove();
  };
  dialog.append(heading, description, dismiss);
  document.body.append(dialog);
  signal?.addEventListener('abort', close, { once: true });
  dialog.showModal();
}

export function link(label, href) {
  const a = element('a', label, 'text-link');
  a.href = href;
  return a;
}
export async function api(path, options, body) {
  let response, data;
  try {
    response = await fetch(
      '/api/' + path,
      body
        ? {
            ...options,
            method: 'POST',
            headers: { ...options.headers, 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }
        : options,
    );
    data = await response.json();
  } catch {
    throw Object.assign(
      new Error(body ? '提交结果未知，请刷新核对后重试。' : '无法连接课堂服务，请重试。'),
      { uncertain: !!body },
    );
  }
  if (!response.ok)
    throw Object.assign(new Error(data.error?.message || '服务暂时不可用，请重试。'), data.error, {
      status: response.status,
    });
  return data;
}

export const tons = (kg) =>
  BigInt(kg) / 1000n + '.' + String(BigInt(kg) % 1000n).padStart(3, '0') + ' 吨';
export const priceFields = (o) => [
  ['出厂价', yuan(o.factoryFenPerTon) + '/吨'],
  ['运费', yuan(o.freightFenPerTon) + '/吨'],
  ['到站价', yuan(o.deliveredFenPerTon) + '/吨'],
];
const states = {
  PENDING: '待接单',
  ACCEPTED: '已接单',
  DELIVERING: '履约中',
  PENDING_BUYER: '待买家确认',
  PENDING_SELLER: '待卖家确认',
  COMPLETED: '已完成',
  CANCELLED: '已取消',
  REJECTED: '已拒单',
};
const badge = (o) =>
  element(
    'span',
    states[o.status] + (o.paused ? ' · 争议暂停' : ''),
    o.paused || o.closedAt ? 'badge' : 'badge positive',
  );

export async function showOrders(view, options) {
  const buyer = !!view.buyerId;
  const listUrl = buyer ? '/buyer/?page=orders' : '/?page=seller-orders';
  const id = new URLSearchParams(location.search).get('id');
  const root = element('div', undefined, 'trade-list');
  if (buyer && view.account)
    root.append(
      element(
        'strong',
        '可用余额 ' + view.account.available + ' 元 · 冻结金额 ' + view.account.reserved + ' 元',
      ),
    );
  if (!id) {
    const { orders } = await api('orders', options);
    if (!orders.length)
      root.append(
        element(
          'p',
          buyer ? '暂无订单，请前往报价页选择货源。' : '暂无订单，发布有效报价后等待买家采购。',
          'status-panel',
        ),
      );
    for (const o of orders) {
      const row = element('article', undefined, 'panel trade-block');
      row.append(
        badge(o),
        element('h2', o.sourceName + ' → ' + o.deliveryAddressName),
        element('small', o.orderNo),
        facts([
          ['采购量', tons(o.quantityKg)],
          ['预计货款', yuan(o.estimatedFen)],
          ['要求到站', beijing(o.arrivalAt)],
        ]),
        link('查看订单', listUrl + '&id=' + encodeURIComponent(o.id)),
      );
      root.append(row);
    }
    return [root];
  }
  const path = 'orders/' + encodeURIComponent(id);
  const { order: o } = await api(path, options);
  const panel = element('article', undefined, 'panel trade-block');
  root.append(link('返回订单列表', listUrl), panel);
  panel.append(
    badge(o),
    element('h2', o.sourceName + ' → ' + o.deliveryAddressName),
    element('small', '订单号 ' + o.orderNo),
    facts([
      [buyer ? '卖家' : '买家', buyer ? o.sellerName : o.buyerName],
      ['下单时间', beijing(o.createdAt)],
      ['要求到站', beijing(o.arrivalAt)],
      ...priceFields(o),
      ['采购量', tons(o.quantityKg)],
      ['预计货款', yuan(o.estimatedFen)],
      ['本单冻结', yuan(o.reservedFen)],
      ['合同计量', settlementBasisLabel(o.settlementBasis)],
    ]),
  );
  const feedback = notice(),
    actions = element('div', undefined, 'trade-actions');
  let busy = false;
  async function send(action, makeBody) {
    if (busy) return;
    busy = true;
    const controls = [...panel.querySelectorAll('button,input')];
    controls.forEach((c) => (c.disabled = true));
    feedback.textContent = '正在提交…';
    try {
      const body = await makeBody();
      await api(path + '/' + action, options, body);
      if (!options.signal.aborted) location.reload();
    } catch (error) {
      if (options.signal.aborted) return;
      feedback.textContent = error.message;
      if (error.currentStatus && states[error.currentStatus])
        feedback.textContent =
          '订单已变为「' + states[error.currentStatus] + '」，本次操作未生效。';
      if (error.shortfallFen)
        feedback.textContent = '可用余额不足，尚需补款 ' + yuan(error.shortfallFen) + '。';
      showTradeError(
        feedback.textContent,
        options.signal,
        error.uncertain ? '提交结果待核对' : undefined,
      );
      if (error.uncertain || error.status >= 500 || error.status === 409) {
        feedback.append(link('刷新核对', location.href));
        if (error.uncertain || ['cancel', 'reject', 'accept'].includes(action)) return;
      }
      controls.forEach((c) => (c.disabled = false));
      busy = false;
    }
  }
  function action(label, name, body = {}, primary = true) {
    const control = button(label, 'button', primary ? 'button primary' : 'button');
    control.onclick = () => send(name, () => body);
    actions.append(control);
  }
  const waiting = ['PENDING_BUYER', 'PENDING_SELLER'].includes(o.status);
  const canPause = waiting && !o.paused && view.catalogWritable;
  if (o.evidence) panel.append(receipt(o.evidence, path, options, canPause));
  for (const previous of o.history || []) {
    if (previous.version === o.evidence?.version) continue;
    const details = element('details');
    details.append(
      element('summary', '历史版本 ' + previous.version + ' · ' + previous.returnReason),
      receipt(previous, path, options),
    );
    panel.append(details);
  }
  const guard = { version: o.version, pauseRound: o.pauseRound, status: o.status };
  if (o.paused) {
    panel.append(
      element(
        'strong',
        '争议暂停 · ' + (o.pauseReason || '等待双方核对') + '，本单继续冻结。',
        'warning',
      ),
      facts([
        ['买家', o.buyerResumed ? '同意恢复' : '待同意'],
        ['卖家', o.sellerResumed ? '同意恢复' : '待同意'],
      ]),
    );
  } else if (o.status === 'PENDING_SELLER') {
    panel.append(
      element(
        'strong',
        '尚需补款 ' +
          yuan(o.shortfallFen) +
          (o.shortfallFen
            ? ' · 请联系运营登记到账后刷新。'
            : ' · 资金已足，请卖家核对后最终确认。'),
        o.shortfallFen ? 'warning' : 'trade-price',
      ),
    );
  }
  if (o.closedAt) {
    panel.append(
      element('h2', '终止记录'),
      facts([
        ['操作人', (o.status === 'CANCELLED' ? '买家 · ' : '卖家 · ') + o.closedBy],
        ['操作时间', beijing(o.closedAt)],
        ['原因', o.closeReason],
      ]),
      element('p', '已解除本单冻结，未扣款。'),
    );
  }
  if (view.catalogWritable) {
    if (o.status === 'PENDING') {
      const label = buyer ? '取消采购' : '拒绝接单';
      const close = element('details');
      close.append(
        element('summary', label),
        element('p', '确认后将解除本单冻结 ' + yuan(o.reservedFen) + '，订单无法继续履约。'),
        reasonForm(label, buyer ? 'cancel' : 'reject', {}, send, '确认' + label),
      );
      panel.append(close);
    }
    if (!buyer && o.status === 'PENDING') action('确认接单', 'accept');
    if (!buyer && o.status === 'ACCEPTED') action('开始配送', 'start');
    if (!buyer && o.status === 'DELIVERING') panel.append(fulfillment(o, send));
    if (waiting && o.paused) {
      if (!(buyer ? o.buyerResumed : o.sellerResumed)) action('同意恢复', 'resume', guard);
    } else if (waiting) {
      if (buyer && o.status === 'PENDING_BUYER') {
        panel.append(reasonForm('退回资料', 'return-evidence', guard, send));
        action('确认收货', 'buyer-confirm', guard);
      }
      if (!buyer && o.status === 'PENDING_SELLER') action('最终确认扣款', 'confirm', guard);
      action('争议暂停', 'pause', { ...guard, reason: '核对交货资料与结算金额' }, false);
    }
  }
  panel.append(actions, feedback);
  return [root];
}

function dataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('图片读取失败，请重新选择。'));
    reader.readAsDataURL(file);
  });
}

function fulfillment(o, send) {
  const section = element('section', undefined, 'trade-list');
  const form = element('form', undefined, 'quote-form');
  form.noValidate = true;
  const preview = element('strong', undefined, 'trade-price');
  section.append(
    element('h2', '交货资料'),
    element('small', '装卸磅单分别上传 JPG 或 PNG，每张不超过 5 MB。'),
    form,
  );
  const weights = [
    ['loaded', '装货'],
    ['unloaded', '卸货'],
  ];
  for (const [kind, title] of weights) {
    form.append(
      formField(title + '磅单编号', element('input'), { name: kind + 'No', required: true }),
      formField(title + '净重（吨）', element('input'), {
        name: kind,
        inputMode: 'decimal',
        required: true,
      }),
      formField(title + '磅单图片', element('input'), {
        name: kind + 'Image',
        type: 'file',
        accept: 'image/jpeg,image/png',
        required: true,
      }),
    );
  }
  form.append(
    formField('铅封编号（选填）', element('input'), { name: 'sealNo' }),
    formField('配送备注（选填）', element('input'), { name: 'note' }),
  );
  const input = (name) => form.elements.namedItem(name);
  form.oninput = () => {
    const value = input(o.settlementBasis === 'LOADED_WEIGHT' ? 'loaded' : 'unloaded').value;
    try {
      const kg = units(value);
      preview.textContent =
        settlementBasisLabel(o.settlementBasis) +
        ' · ' +
        tons(kg) +
        ' · ' +
        yuan(total(kg, o.deliveredFenPerTon));
    } catch {
      preview.textContent = '请核对结算重量，精确至 0.001 吨。';
    }
  };
  const submit = button('提交交货资料', 'submit', 'button primary');
  form.append(preview, submit);
  form.onsubmit = (e) => {
    e.preventDefault();
    send('fulfill', async () => {
      const body = {
        version: o.version,
        sealNo: input('sealNo').value.trim(),
        note: input('note').value.trim(),
      };
      for (const [kind, title] of weights) {
        const no = input(kind + 'No').value.trim();
        if (!no) throw new Error('请填写' + title + '磅单编号。');
        body[kind + 'No'] = no;
        try {
          body[kind + 'Kg'] = units(input(kind).value);
        } catch (error) {
          throw new Error(title + '净重：' + error.message);
        }
        const file = input(kind + 'Image').files[0];
        if (!file) throw new Error('请上传' + title + '磅单图片。');
        if (!['image/jpeg', 'image/png'].includes(file.type) || file.size > 5 * 1024 * 1024)
          throw new Error(title + '磅单仅支持不超过 5 MB 的 JPG 或 PNG。');
        body[kind + 'Image'] = await dataUrl(file);
      }
      return body;
    });
  };
  return section;
}

function receipt(record, path, options, canPause = false) {
  const block = element('section', undefined, 'trade-list');
  block.append(
    element('h2', '交货资料 · 第 ' + record.version + ' 版'),
    element('small', beijing(record.createdAt)),
    facts([
      ['装货磅单', record.loadedNo],
      ['装货净重', tons(record.loadedKg)],
      ['卸货磅单', record.unloadedNo],
      ['卸货净重', tons(record.unloadedKg)],
      ['磅差', tons(Math.abs(record.differenceKg))],
      ['差异率', Math.abs(record.differencePercent).toFixed(2) + '%'],
      ['铅封编号', record.sealNo || '未填写'],
      ['配送备注', record.note || '未填写'],
    ]),
  );
  if (canPause && record.differenceKg)
    block.append(element('p', '装卸重量有差异，请核对两张磅单。有争议时请暂停交割。', 'warning'));
  block.append(
    element(
      'strong',
      '结算量 ' + tons(record.settlementKg) + ' · 结算金额 ' + yuan(record.settlementFen),
      'trade-price',
    ),
  );
  for (const [kind, label] of [
    ['loaded', '装货磅单图片'],
    ['unloaded', '卸货磅单图片'],
  ]) {
    const details = element('details'),
      summary = element('summary', label),
      preview = element('div');
    details.append(summary, preview);
    details.ontoggle = async () => {
      if (!details.open || preview.querySelector('img')) return;
      preview.textContent = '正在读取磅单…';
      try {
        const result = await fetch(
          '/api/' + path + '/evidence/' + kind + '?version=' + record.version,
          options,
        );
        if (!result.ok) throw new Error();
        const img = element('img');
        img.alt = label;
        img.src = await dataUrl(await result.blob());
        await img.decode();
        preview.replaceChildren(img);
      } catch {
        preview.textContent = '无法读取磅单，请收起后重新展开。';
        if (details.open) showTradeError(preview.textContent, options.signal);
      }
    };
    block.append(details);
  }
  if (record.returnReason)
    block.append(element('p', beijing(record.returnedAt) + ' · 退回原因：' + record.returnReason));
  return block;
}

function reasonForm(label, name, body, send, submitLabel = label) {
  const form = element('form', undefined, 'quote-form');
  const reason = element('input');
  form.append(
    formField(label + '原因', reason, { name: 'reason', required: true, pattern: '.*\\S.*' }),
    button(submitLabel, 'submit'),
  );
  form.onsubmit = (e) => {
    e.preventDefault();
    send(name, () => ({ ...body, reason: reason.value.trim() }));
  };
  return form;
}
