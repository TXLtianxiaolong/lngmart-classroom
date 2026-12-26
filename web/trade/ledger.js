import { element as el, button, settlementBasisLabel } from '../ui.js';
import { api, dateTime, tons, yuan } from './client.js';
import { action, badge, empty, facts, field, group, link, submit, title } from './components.js';
import { roles, statuses } from './order-ui.js';

const kinds = {
  DEPOSIT: '登记到账',
  REVERSE: '全额冲正',
  REPOST: '关联重登',
  FREEZE: '下单冻结',
  EXTRA_FREEZE: '多装补冻',
  TERMINATION_FREEZE: '异常补冻',
  RELEASE: '本单解冻',
  DEBIT: '结算扣款',
  REFUND: '调整退回',
  ADJUSTMENT: '调整补扣',
};
const base = '/?page=ops-ledger';
const url = (values) => base + '&' + new URLSearchParams(values);
function filters(params) {
  const form = el('form', undefined, 'tx-search');
  const page = el('input');
  Object.assign(page, { type: 'hidden', name: 'page', value: 'ops-ledger' });
  const kind = el('select');
  kind.ariaLabel = '筛选类型';
  const query = el('input');
  const labels = { orderId: '订单号', paymentNo: '付款单号', adjustmentId: '调整单号' };
  for (const [key, label] of Object.entries(labels))
    kind.add(new Option(label, key, false, params.has(key)));
  function sync() {
    query.placeholder = '输入' + labels[kind.value];
    query.name = kind.value;
    query.ariaLabel = query.placeholder;
    query.value = params.get(kind.value) || '';
  }
  kind.addEventListener('change', sync);
  sync();
  form.append(
    page,
    kind,
    query,
    button('查询', 'submit', 'button primary'),
    link('重置', base, 'button'),
  );
  return form;
}
function signed(value) {
  return (value > 0 ? '+' : '') + yuan(value);
}
function entryRow(entry, params) {
  const refs = group('tx-stack');
  if (entry.orderId) {
    const to = new URLSearchParams(params);
    to.set('summary', entry.orderId);
    refs.append(link(entry.orderId, url(to)));
  }
  if (entry.paymentNo) refs.append(link(entry.paymentNo, url({ paymentNo: entry.paymentNo })));
  if (entry.adjustmentId)
    refs.append(link(entry.adjustmentId, url({ adjustmentId: entry.adjustmentId })));
  return group(
    'tx-entry',
    group('tx-stack', el('strong', kinds[entry.type]), el('small', entry.buyerName)),
    refs,
    group('tx-stack', el('span', dateTime(entry.createdAt)), el('small', entry.createdBy)),
    group(
      'tx-stack tx-end',
      el('strong', signed(entry.amountFen), entry.totalDeltaFen > 0 ? 'tx-good' : ''),
      el('small', entry.reservedDeltaFen ? '冻结变动' : '总额变动'),
    ),
  );
}
function summary(data, params) {
  const prev = new URLSearchParams(params);
  prev.delete('summary');
  const success = data.result === 'MATCH';
  const state = { MATCH: '核对一致', PENDING: '未结算', MISMATCH: '存在差异' };
  const box = group(
    'panel tx-panel',
    title('订单核对', 'receipt', link('返回流水', url(prev))),
    group('tx-heading', el('h3', data.orderId), badge(state[data.result], success)),
  );
  if (data.differences.length) box.append(el('p', data.differences.join(' · '), 'error'));
  const s = data;
  const groups = group(
    'tx-summary',
    group(
      'tx-stack',
      el('h3', '交易依据'),
      facts([
        ['买家', s.buyerName],
        ['卖家', s.sellerName],
        ['订单状态', statuses[s.status]],
        ['计量方式', settlementBasisLabel(s.settlementBasis)],
        ['到站价', yuan(s.priceFenPerTon) + '/吨'],
        ['采购量', tons(s.orderedKg)],
        ['实装 / 实卸', tons(s.loadedKg) + ' / ' + tons(s.unloadedKg)],
        ['结算量', tons(s.settlementKg)],
      ]),
    ),
    group(
      'tx-stack',
      el('h3', '资金复核'),
      facts([
        ['首次冻结', yuan(s.initialFen)],
        ['多装 / 异常补冻', yuan(s.extraFen) + ' / ' + yuan(s.terminationExtraFen)],
        ['本单剩余冻结', yuan(s.heldFen)],
        ['复算应扣', yuan(s.expectedFen)],
        ['原始实扣', yuan(s.debitedFen) + ' · ' + s.debitCount + ' 次'],
        [
          '原始差额',
          s.differenceFen
            ? (s.differenceFen > 0 ? '多扣 ' : '少扣 ') + yuan(Math.abs(s.differenceFen))
            : yuan(s.differenceFen),
        ],
        ['累计实付', el('strong', yuan(s.paidFen))],
      ]),
    ),
    group(
      'tx-stack',
      el('h3', '履约时间'),
      facts([
        ['发车装货版本', s.dispatchLoadVersion],
        ['多装授权', dateTime(s.approvedAt)],
        ['发车', dateTime(s.dispatchedAt)],
        ['交货', dateTime(s.deliveredAt)],
        ['买家确认', dateTime(s.buyerConfirmedAt)],
        ['卖家确认', dateTime(s.sellerConfirmedAt)],
      ]),
    ),
  );
  box.append(groups);
  const p = s.termination;
  if (p)
    groups.append(
      group(
        'tx-stack',
        el('h3', '异常终止 · 第 ' + p.version + ' 版'),
        facts([
          ['计价依据', p.basis],
          ['货款', yuan(p.cargoFen)],
          ['买家额外承担', yuan(p.buyerFeeFen)],
          ['卖家承担', yuan(p.sellerFeeFen)],
          ['费用说明', p.feeReason],
        ]),
      ),
    );
  const v = s.review?.verification;
  if (v)
    groups.append(
      group(
        'tx-stack',
        el('h3', '到账纠错'),
        facts([
          ['核实人', v.by],
          ['依据', v.reason],
          ['正确到账', yuan(v.actualFen)],
          ['双方确认版本', v.version],
          ['买家确认', dateTime(v.buyerConfirmedAt)],
          ['卖家确认', dateTime(v.sellerConfirmedAt)],
        ]),
      ),
    );
  for (const a of s.adjustments)
    box.append(
      group(
        'tx-row',
        link(a.id, url({ adjustmentId: a.id })),
        el('span', a.status === 'DONE' ? '已完成' : '处理中'),
        el('span', '正确应付 ' + yuan(a.correctFen)),
        el('strong', '应付变动 ' + signed(a.deltaFen)),
      ),
    );
  box.append(link('查询本单全部流水', url({ orderId: s.orderId })));
  return box;
}
function material(id, order, options) {
  const box = group('tx-stack');
  const show = action('查看授权材料', async () => {
    show.disabled = true;
    try {
      const data = await api(options, '/orders/' + order + '/evidence/' + id);
      const linkNode = link('下载 ' + data.name, data.dataUrl);
      linkNode.download = data.name;
      box.replaceChildren(linkNode);
      if (data.dataUrl.startsWith('data:image/')) {
        const img = el('img', undefined, 'tx-preview');
        img.src = data.dataUrl;
        img.alt = '协调材料';
        box.prepend(img);
      }
    } catch (e) {
      show.disabled = false;
      show.textContent = '重新读取材料';
      box.append(el('span', e.message, 'error'));
    }
  });
  box.append(show);
  return box;
}
function coordination(list, options, writable) {
  const items = group('tx-stack');
  if (!list.length) items.append(empty('暂无协调事项。双方申请帮助或订单超时后可在此查看。'));
  for (const item of list) {
    const details = el('details', undefined, 'panel tx-panel');
    const toggle = el('summary', undefined, 'tx-toggle');
    toggle.append(
      group(
        'tx-stack',
        el('strong', item.id),
        el('small', item.buyerName + ' · ' + item.sellerName),
      ),
      badge(statuses[item.status]),
    );
    const body = group('tx-stack');
    for (const note of [...item.notes, ...item.notices].sort((a, b) => a.at.localeCompare(b.at)))
      body.append(
        group(
          'tx-box',
          el('small', (roles[note.role] || '系统') + ' · ' + dateTime(note.at)),
          el('p', note.message),
        ),
      );
    for (const id of item.evidenceIds) body.append(material(id, item.id, options));
    if (writable) {
      const form = el('form', undefined, 'tx-form');
      form.append(
        field('协调意见', 'message', { placeholder: '买卖双方可见，不会更改订单或资金状态' }),
      );
      submit(form, '记录意见', options, async (values) => {
        await api(options, '/coordination/' + item.id + '/notes', values);
        location.reload();
        return '已记录';
      });
      body.append(form);
    }
    details.append(toggle, body);
    items.append(details);
  }
  return items;
}
export async function ledger(data, options) {
  const params = new URLSearchParams(location.search);
  const help = params.get('tab') === 'help';
  const tabs = group(
    'tx-tabs',
    link('资金明细', base, ''),
    link('运营协调', url({ tab: 'help' }), ''),
  );
  tabs.children[help ? 1 : 0].setAttribute('aria-current', 'page');
  if (help)
    return [
      tabs,
      coordination((await api(options, '/coordination')).items, options, data.tradeWritable),
    ];
  const id = params.get('summary');
  if (id)
    return [
      tabs,
      summary(await api(options, '/settlements/' + encodeURIComponent(id) + '/summary'), params),
    ];
  const search = new URLSearchParams();
  for (const key of ['paymentNo', 'orderId', 'adjustmentId'])
    if (params.get(key)) search.set(key, params.get(key));
  const { entries } = await api(options, '/ledger?' + search);
  const panel = group(
    'panel tx-panel',
    title('流水明细', 'receipt', link('查看企业账户', '/?page=ops-accounts')),
    filters(params),
  );
  if (!entries.length)
    panel.append(
      empty(
        search.size ? '没有符合条件的流水。' : '暂无资金流水，登记到账后在这里查看。',
        search.size ? link('清除筛选', base) : link('到账登记', '/?page=ops-deposits'),
      ),
    );
  else {
    if (search.has('paymentNo')) {
      const net = entries
        .filter((e) => ['DEPOSIT', 'REVERSE', 'REPOST'].includes(e.type))
        .reduce((sum, e) => sum + e.totalDeltaFen, 0);
      panel.append(
        group(
          'tx-price',
          el('span', '付款单有效净额'),
          el('strong', yuan(net)),
          link('查看原登记', '/?page=ops-deposits&' + search),
        ),
      );
    }
    const table = group(
      'tx-table',
      group(
        'tx-entry head',
        el('span', '业务 / 企业'),
        el('span', '关联单号'),
        el('span', '时间 / 操作人'),
        el('strong', '变动金额'),
      ),
    );
    for (const entry of entries) table.append(entryRow(entry, params));
    panel.append(table, el('small', '共 ' + entries.length + ' 条 · 冻结与解冻只影响可用余额'));
  }
  return [tabs, panel];
}
