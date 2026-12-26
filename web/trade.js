import { element as el, formatYuan, settlementBasisLabel } from './ui.js';

const money = (n) => formatYuan(n) + ' 元';
const tons = (n) => (n / 1000).toFixed(3) + ' 吨';
const date = (s) => new Date(s).toLocaleString('zh-CN', { hour12: false });
const states = {
  pending: '待接单',
  accepted: '已接单',
  delivering: '履约中',
  received: '待买家确认',
  confirmed: '待卖家确认',
  completed: '已完成',
};
const actions = {
  pending: ['accept', '接单'],
  accepted: ['start', '开始配送'],
  delivering: ['fulfill', '提交交货记录'],
  received: ['receive', '确认收货'],
  confirmed: ['settle', '确认交割并扣款'],
};
const kinds = { deposit: '到账', reserve: '冻结', debit: '扣款' };

function field(parent, label, type = 'text', choices) {
  const wrap = el('label', label);
  const control = el(choices ? 'select' : 'input');
  if (choices) for (const item of choices) control.add(new Option(item.name, item.id));
  else control.type = type;
  control.required = true;
  if (type === 'file') control.accept = 'image/png,image/jpeg';
  if (type === 'dateTime-local')
    control.min = new Date(Date.now() - new Date().getTimezoneOffset() * 60000)
      .toISOString()
      .slice(0, 16);
  wrap.append(control);
  parent.append(wrap);
  return control;
}
function decimal(parent, label, scale = 2) {
  const input = field(parent, label);
  input.inputMode = 'decimal';
  input.pattern = '[0-9]+([.][0-9]{1,' + scale + '})?';
  input.placeholder = '最多 ' + scale + ' 位小数';
  return () => {
    const [whole, part = ''] = input.value.split('.');
    const value = Number(whole + part.padEnd(scale, '0'));
    if (!input.validity.valid || !Number.isSafeInteger(value) || value <= 0)
      throw new Error('请检查' + label + '，须大于零且最多 ' + scale + ' 位小数。');
    return value;
  };
}
function upload(input) {
  const file = input.files[0];
  if (!file || file.size > 2097152) throw new Error('请选择不超过 2 MiB 的图片。');
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('图片读取失败，请重新选择。'));
    reader.readAsDataURL(file);
  });
}
function card(root, title, badge) {
  const box = el('section', undefined, 'trade-card');
  const heading = el('h2', title);
  if (badge) heading.append(el('span', badge, 'trade-tag'));
  box.append(heading);
  root.append(box);
  return box;
}
function fact(box, label, value, important = false) {
  const row = el('div', undefined, 'trade-row');
  row.append(el('span', label), el(important ? 'strong' : 'b', value));
  box.append(row);
}
function form(box, title) {
  const f = el('form');
  if (title) f.append(el('h3', title));
  box.append(f);
  return f;
}
function empty(root, text) {
  root.append(el('p', text, 'trade-empty'));
}
function choose(name, value) {
  const url = new URL(location.href);
  if (value) url.searchParams.set(name, value);
  else url.searchParams.delete(name);
  location.assign(url);
}

export async function tradePage(page, role, options) {
  const root = el('div', undefined, 'trade');
  const params = new URLSearchParams(location.search);
  async function api(path, data) {
    const response = await fetch('/api/trade/' + path, {
      ...options,
      ...(data
        ? {
            method: 'POST',
            body: JSON.stringify(data),
            headers: { ...options.headers, 'Content-Type': 'application/json' },
          }
        : {}),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error?.message || '操作失败，请重试。');
    return result;
  }
  function submit(f, label, path, values) {
    const button = el('button', label, 'button primary');
    const message = el('div', undefined, 'trade-error');
    message.setAttribute('role', 'alert');
    f.append(button, message);
    f.onsubmit = async (event) => {
      event.preventDefault();
      if (button.disabled) return;
      button.disabled = true;
      button.textContent = '正在提交…';
      message.textContent = '';
      try {
        const result = await api(path, await values());
        if (options.signal.aborted) return;
        const next = new URL(location.href);
        if (result.orderId) next.searchParams.set('page', 'orders');
        sessionStorage.setItem('tradeNotice', JSON.stringify({ url: next.href, path }));
        location.replace(next);
      } catch (error) {
        button.disabled = false;
        button.textContent = label;
        message.textContent = error.message + ' 可核对后重试。';
      }
    };
  }
  const notice = JSON.parse(sessionStorage.getItem('tradeNotice') || 'null');
  sessionStorage.removeItem('tradeNotice');
  const done = notice?.url === location.href ? notice.path : null;
  const notices = {
    quotes: '报价已发布',
    orders: '下单成功，预计货款已冻结',
    deposits: '到账已登记',
    accept: '已接单',
    start: '已开始配送',
    fulfill: '交货记录已提交',
    receive: '已确认收货，等待卖家确认',
    settle: '已完成交割和扣款',
  };
  if (Object.hasOwn(notices, done)) {
    root.append(el('div', notices[done], 'trade-notice'));
  }
  if (page === 'quotes') {
    const address = params.get('addressId');
    const data = await api('quotes' + (address ? '?addressId=' + encodeURIComponent(address) : ''));
    if (role === 'seller') {
      const box = card(root, '新建报价');
      if (data.sources.length) {
        const f = form(box);
        const source = field(f, '货源地', 'select', data.sources);
        const price = decimal(f, '出厂价（元/吨）');
        const expires = field(f, '有效期至', 'dateTime-local');
        submit(f, '发布报价', 'quotes', () => ({
          sourceId: source.value,
          factoryFenPerTon: price(),
          expiresAt: new Date(expires.value).toISOString(),
        }));
      } else empty(box, '请先启用货源地。');
    } else if (data.addresses.length) {
      const select = field(card(root, '配送至'), '收货地', 'select', data.addresses);
      select.value = data.addressId;
      select.onchange = () => choose('addressId', select.value);
    } else empty(root, '请先在资料页添加收货地。');
    if (!data.quotes.length)
      empty(
        root,
        role === 'buyer'
          ? '本站暂无有效报价，请切换收货地或稍后刷新。'
          : '暂无报价，发布后可在此核对。',
      );
    for (const q of data.quotes) {
      const box = card(
        root,
        q.sourceName,
        Date.parse(q.expiresAt) <= Date.now()
          ? '已过期'
          : q.status === 'DISABLED'
            ? '已停用'
            : '有效',
      );
      fact(box, '有效期至', date(q.expiresAt));
      fact(box, '出厂价', money(q.factoryFenPerTon) + '/吨');
      if (role === 'seller') continue;
      fact(box, '运费', money(q.freightFenPerTon) + '/吨');
      fact(box, '到站价', money(q.priceFenPerTon) + '/吨', true);
      const details = el('details');
      details.append(el('summary', '选价下单'));
      box.append(details);
      const f = form(details);
      const qty = decimal(f, '采购量（吨）', 3);
      const arrival = field(f, '要求到站时间', 'dateTime-local');
      const preview = el('strong', '预计货款 —');
      f.append(preview);
      f.oninput = () => {
        try {
          preview.textContent =
            '预计货款 ' + money(Number((BigInt(qty()) * BigInt(q.priceFenPerTon) + 500n) / 1000n));
        } catch {
          preview.textContent = '请填写有效采购量';
        }
      };
      const requestId = crypto.randomUUID();
      submit(f, '提交订单并冻结货款', 'orders', () => ({
        requestId,
        quoteId: q.id,
        addressId: data.addressId,
        quantityKg: qty(),
        priceFenPerTon: q.priceFenPerTon,
        arrivalAt: new Date(arrival.value).toISOString(),
      }));
    }
  } else if (page === 'orders') {
    const orders = await api('orders');
    if (!orders.length)
      empty(
        root,
        role === 'buyer' ? '暂无订单，请前往报价页选价下单。' : '暂无订单，买家下单后可在此接单。',
      );
    for (const o of orders) {
      const box = card(root, o.sourceName, states[o.status]);
      fact(box, '订单号', o.id);
      fact(box, '送达', o.destination);
      fact(box, '要求到站', date(o.arrivalAt));
      fact(box, '到站价', money(o.priceFenPerTon) + '/吨');
      fact(box, '采购量', tons(o.quantityKg));
      fact(box, '预计货款', money(o.reservedFen));
      fact(box, '计量方式', settlementBasisLabel(o.basis));
      if (o.settlementKg) {
        fact(box, '装货 / 卸货', tons(o.loadedKg) + ' / ' + tons(o.unloadedKg));
        fact(box, '结算量', tons(o.settlementKg));
        fact(box, role === 'seller' ? '应收货款' : '结算金额', money(o.settlementFen), true);
        const proofs = el('details');
        proofs.append(el('summary', '查看装卸凭证'));
        const body = el('div');
        proofs.append(body);
        box.append(proofs);
        proofs.ontoggle = async () => {
          if (!proofs.open || body.querySelector('img')) return;
          body.textContent = '正在读取…';
          try {
            const images = await api('proofs?orderId=' + o.id);
            body.replaceChildren();
            for (const [label, src] of [
              ['装货凭证', images.loadedImage],
              ['卸货凭证', images.unloadedImage],
            ]) {
              const img = el('img');
              img.alt = label;
              img.src = src;
              body.append(el('p', label), img);
            }
          } catch {
            body.textContent = '读取失败，请收起后重新打开。';
          }
        };
      }
      if (!actions[o.status] || (o.status === 'received') !== (role === 'buyer')) continue;
      const [path, label] = actions[o.status];
      const f = form(box, path === 'fulfill' ? '交货记录 · 每张 PNG 或 JPEG 不超过 2 MiB' : '');
      const ref = { orderId: o.id };
      if (path === 'fulfill') {
        const loaded = decimal(f, '装货净重（吨）', 3);
        const unloaded = decimal(f, '卸货净重（吨）', 3);
        const a = field(f, '装货凭证', 'file');
        const b = field(f, '卸货凭证', 'file');
        submit(f, label, path, async () => ({
          ...ref,
          loadedKg: loaded(),
          unloadedKg: unloaded(),
          loadedImage: await upload(a),
          unloadedImage: await upload(b),
        }));
      } else submit(f, label, path, () => ref);
    }
  } else {
    const ref = params.get('reference') || '';
    const { accounts, entries } = await api('ledger?reference=' + encodeURIComponent(ref));
    if (page === 'deposits' && accounts.length) {
      const f = form(card(root, '登记实际到账'));
      const company = field(f, '买家企业', 'select', accounts);
      const balance = el('p');
      f.append(balance);
      company.onchange = () => {
        const a = accounts[company.selectedIndex];
        balance.textContent =
          '总余额 ' + money(a.totalFen) + ' · 可用 ' + money(a.totalFen - a.reservedFen);
      };
      company.onchange();
      const payment = field(f, '付款单号');
      payment.maxLength = 64;
      const amount = decimal(f, '到账金额（元）');
      submit(f, '确认登记', 'deposits', () => ({
        buyerId: company.value,
        paymentNo: payment.value.trim(),
        amountFen: amount(),
      }));
    } else if (page === 'ledger') {
      const f = form(card(root, '按单号核对'));
      const input = field(f, '付款单号或订单号');
      input.required = false;
      input.value = ref;
      input.placeholder = '留空查看全部';
      f.append(el('button', '查询流水', 'button primary'));
      f.onsubmit = (e) => {
        e.preventDefault();
        choose('reference', input.value.trim());
      };
    }
    const rows = entries.filter((e) => page === 'ledger' || e.kind === 'deposit');
    if (!rows.length)
      empty(root, ref ? '未找到流水，请核对单号或清空查询。' : '暂无流水，登记到账后可在此核对。');
    for (const e of rows) {
      const box = card(root, e.name, kinds[e.kind]);
      fact(box, e.kind === 'deposit' ? '付款单号' : '订单号', e.reference);
      fact(box, '发生时间', date(e.createdAt));
      fact(box, kinds[e.kind] + '金额', money(e.amountFen), true);
    }
  }
  return [root];
}
