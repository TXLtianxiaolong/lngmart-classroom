import { element as el } from '../ui.js';
import { api, dateTime, parseYuan, yuan } from './client.js';
import {
  badge,
  empty,
  facts,
  field,
  group,
  link,
  review,
  select,
  submit,
  title,
} from './components.js';
import { statuses } from './order-ui.js';

const state = {
  POSTED: '已到账',
  REVERSED: '已冲正 · 待重登',
  REPOSTED: '已重登',
  OPEN: '待核实',
  VERIFIED: '已核实 · 受限',
  CORRECTED: '已纠错 · 待复核',
  CLOSED: '已解除限制',
};
function entryLabel(deposit) {
  return state[deposit.review?.status ?? deposit.status];
}
function paymentLink(no) {
  return '/?' + new URLSearchParams({ page: 'ops-deposits', paymentNo: no });
}
function positive(value) {
  const money = parseYuan(value);
  if (!money) throw new Error('金额必须大于零。');
  return money;
}
function depositForm({ accounts, tradeWritable }, options) {
  const box = group('panel tx-panel', title('登记到账', 'deposit'));
  if (!tradeWritable || !accounts.length)
    return group('panel', empty(tradeWritable ? '暂无企业资金账户。' : '当前实例仅可查看。'));
  const form = el('form', undefined, 'tx-form');
  const wallet = group('tx-wallet');
  const owners = select(
    '买家企业',
    'buyerId',
    accounts.map((a) => [a.buyerId, a.buyerName]),
  );
  form.append(
    owners,
    wallet,
    field('付款单号', 'paymentNo', {
      placeholder: '与到账凭据一致',
      maxLength: 80,
      autocomplete: 'off',
    }),
    field('到账金额（元）', 'amount', { inputMode: 'decimal', placeholder: '输入实际到账金额' }),
  );
  const chosen = () => accounts.find((a) => a.buyerId === form.elements.buyerId.value);
  function balance() {
    const value = chosen();
    wallet.replaceChildren(
      group('tx-stack', el('small', '当前可用余额'), el('strong', yuan(value.availableFen))),
      link('企业账户', '/?page=ops-accounts'),
    );
  }
  balance();
  owners.addEventListener('change', balance);
  submit(form, '核对到账', options, async (values) => {
    const paymentNo = values.paymentNo.trim();
    if (!paymentNo) throw new Error('请填写付款单号。');
    const amountFen = positive(values.amount);
    if (
      !(await review(
        '确认到账登记',
        [
          ['企业', chosen().buyerName],
          ['付款单号', paymentNo],
          ['到账金额', yuan(amountFen)],
        ],
        '确认登记',
        options.signal,
      ))
    )
      return;
    const posted = await api(options, '/deposits', {
      amountFen,
      paymentNo,
      buyerId: values.buyerId,
    });
    location.assign(paymentLink(posted.paymentNo));
    return '登记已保存，正在回查…';
  });
  box.append(form);
  return box;
}
function fixForm(dep, options, label, fields, path, payload, extra = () => []) {
  const form = el('form', undefined, 'tx-form');
  form.append(...fields);
  submit(form, label, options, async (values) => {
    const body = payload(values);
    const rows = [
      ['企业', dep.buyerName],
      ['付款单号', dep.paymentNo],
      ['原登记', yuan(dep.amountFen)],
      ...extra(body),
    ];
    if (body.reason) rows.push(['依据', body.reason]);
    if (!(await review(label, rows, '确认' + label, options.signal))) return;
    await api(options, path, body);
    location.assign(paymentLink(dep.paymentNo));
    return '已保存，正在回查原单…';
  });
  return form;
}
function corrections(dep, options) {
  const base = '/deposits/' + dep.id;
  const review = dep.review;
  if (!review) {
    if (dep.status === 'REPOSTED') return [];
    if (dep.status === 'REVERSED')
      return [
        fixForm(
          dep,
          options,
          '关联重登',
          [field('实际到账（元）', 'amount', { inputMode: 'decimal' })],
          base + '/repost',
          (v) => ({ amountFen: positive(v.amount) }),
          (b) => [['重登金额', yuan(b.amountFen)]],
        ),
      ];
    return [
      group(
        'tx-box',
        el('h3', '未占用错款'),
        el('small', '全额冲正后，在原付款单上登记正确金额。'),
        fixForm(
          dep,
          options,
          '全额冲正',
          [field('冲正原因', 'reason')],
          base + '/reverse',
          (v) => v,
          () => [['本次冲正', yuan(-dep.amountFen)]],
        ),
      ),
      group(
        'tx-box',
        el('h3', '已占用或占用情况不明'),
        el('small', '暂停新增资金占用，保留已有冻结和履约进度。'),
        fixForm(
          dep,
          options,
          '限制并核实',
          [field('核实原因', 'reason')],
          '/fund-reviews',
          (v) => ({ ...v, depositId: dep.id }),
        ),
      ),
    ];
  }
  const endpoint = '/fund-reviews/' + review.id;
  const version = { expectedVersion: review.version };
  const v = review.verification;
  const items = [
    facts([
      ['发起人', review.createdBy],
      ['核实原因', review.reason],
    ]),
  ];
  if (v) {
    const rows = [
      ['实际到账', yuan(v.actualFen)],
      ['纠错后总额', yuan(v.realTotalFen)],
      ['核实时冻结', yuan(v.reservedFen)],
      ['核实人', v.by],
      ['核实依据', v.reason],
    ];
    if (v.orderId)
      rows.push(
        ['关联订单', v.orderId],
        ['本单应付', yuan(v.payableFen)],
        ['其他冻结', yuan(v.otherHeldFen)],
        ['买家确认', dateTime(v.buyerConfirmedAt)],
        ['卖家确认', dateTime(v.sellerConfirmedAt)],
      );
    items.push(facts(rows));
  }
  if (review.status === 'CLOSED') {
    items.push(
      facts([
        ['复核人', review.resolution.by],
        ['解除依据', review.resolution.reason],
      ]),
    );
  } else if (review.status === 'CORRECTED') {
    items.push(
      el('p', '请核对资金流水与剩余冻结，确认账实一致后解除本次限制。', 'tx-help'),
      fixForm(
        dep,
        options,
        '复核解除',
        [field('解除依据', 'reason')],
        endpoint + '/close',
        (values) => ({ ...version, ...values }),
      ),
    );
  } else {
    if (v) {
      const msg = {
        WAIT:
          '不能保留全部冻结。选择已有结算依据的订单核实，或补足保留全部冻结所需的 ' +
          yuan(v.shortfallFen) +
          '。',
        SHORT: '还需补入 ' + yuan(v.shortfallFen) + '，到账后请重新核实。',
        COMBINED: v.buyerConfirmedAt ? '等待卖家最终确认。' : '已提交双方核对，先由买家确认。',
        KEEP: '可保留全部冻结，纠错后仍需复核解除。',
      };
      items.push(
        el(
          'p',
          v.stale ? '核实依据已变化，请重新核实。' : msg[v.mode],
          v.stale || v.mode === 'SHORT' ? 'error' : 'tx-help',
        ),
      );
      if (!v.stale && v.mode === 'KEEP')
        items.push(
          fixForm(
            dep,
            options,
            '冲正并重登',
            [],
            endpoint + '/correct',
            () => version,
            () => [
              ['实际到账', yuan(v.actualFen)],
              ['纠错后总额', yuan(v.realTotalFen)],
            ],
          ),
        );
    }
    const eligible = review.orders.filter((o) => o.eligible);
    for (const o of review.orders)
      items.push(
        facts([
          [o.id, statuses[o.status]],
          ['本单冻结', yuan(o.heldFen)],
        ]),
      );
    const candidates = select('核对方式', 'orderId', [
      ['', '保留全部冻结'],
      ...eligible.map((o) => [o.id, '同时结清 ' + o.id + ' · ' + yuan(o.payableFen)]),
    ]);
    candidates.querySelector('select').required = false;
    items.push(
      fixForm(
        dep,
        options,
        v ? '重新核实' : '核实到账',
        [
          field('实际到账（元）', 'amount', {
            inputMode: 'decimal',
            value: v ? String(v.actualFen / 100) : '',
          }),
          candidates,
          field('核实依据', 'reason'),
        ],
        endpoint + '/verify',
        (values) => ({
          ...version,
          actualFen: positive(values.amount),
          orderId: values.orderId,
          reason: values.reason,
        }),
        (b) => [
          ['实际到账', yuan(b.actualFen)],
          ['同时结清', b.orderId || '未选择'],
        ],
      ),
    );
  }
  return [group('tx-box', ...items)];
}
function record(dep, options, editable, open) {
  const details = el('details', undefined, 'tx-record');
  details.open = open;
  const head = el('summary', undefined, 'tx-toggle');
  head.append(
    group(
      'tx-stack',
      el('strong', dep.paymentNo),
      el('small', dep.buyerName + ' · ' + dateTime(dep.createdAt)),
    ),
    group(
      'tx-stack tx-end',
      el('strong', yuan(dep.netFen)),
      badge(
        entryLabel(dep),
        dep.review?.status === 'CLOSED' || (!dep.review && dep.status === 'POSTED'),
      ),
    ),
  );
  const rows = group(
    'tx-stack',
    facts([
      ['登记号', dep.id],
      ['有效净额', yuan(dep.netFen)],
    ]),
  );
  const labels = { DEPOSIT: '原登记', REVERSE: '全额冲正', REPOST: '正确重登' };
  for (const item of dep.history) {
    const operator =
      item.orderId && item.reviewId && item.createdBy === 'user-seller'
        ? '卖家确认触发'
        : item.createdBy;
    rows.append(
      group(
        'tx-row',
        group(
          'tx-stack',
          el('strong', labels[item.type]),
          el(
            'small',
            dateTime(item.createdAt) + ' · ' + operator + (item.reason ? ' · ' + item.reason : ''),
          ),
        ),
        el('strong', yuan(item.amountFen)),
      ),
    );
  }
  rows.append(
    link(
      '按付款单查看流水',
      '/?' + new URLSearchParams({ page: 'ops-ledger', paymentNo: dep.paymentNo }),
    ),
  );
  if (editable) {
    const controls = corrections(dep, options);
    if (controls.length && dep.status === 'POSTED' && !dep.review) {
      const fold = el('details', undefined, 'tx-record');
      fold.append(el('summary', '处理错款', 'tx-toggle'), group('tx-stack', ...controls));
      rows.append(fold);
    } else rows.append(...controls);
  }
  details.append(head, rows);
  return details;
}
export async function deposits(data, options) {
  const no = new URLSearchParams(location.search).get('paymentNo') || '';
  const { deposits: records } = await api(
    options,
    '/deposits?' + new URLSearchParams({ paymentNo: no }),
  );
  const form = el('form', undefined, 'tx-search');
  form.append(el('input'), el('input'), el('button', '查询', 'button'));
  Object.assign(form.children[0], { name: 'page', type: 'hidden', value: 'ops-deposits' });
  Object.assign(form.children[1], {
    name: 'paymentNo',
    type: 'search',
    value: no,
    placeholder: '输入付款单号',
    ariaLabel: '按付款单号查询',
  });
  if (no) form.append(link('查看全部', '/?page=ops-deposits'));
  const list = group(
    'panel tx-panel',
    title('到账记录', 'receipt', el('small', records.length + ' 笔')),
    form,
  );
  for (const dep of records) list.append(record(dep, options, data.tradeWritable, !!no));
  if (!records.length)
    list.append(
      empty(no ? '未查到该付款单，请核对单号。' : '尚未登记到账，请先核对企业和付款凭据。'),
    );
  return [group('tx-split', depositForm(data, options), list)];
}
