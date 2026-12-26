import { showTradeError, yuan, api, beijing, facts, notice, link, units } from './trade.js';
import {
  choice,
  button,
  dataTable,
  formField,
  showBalance,
  element,
  searchableList,
  formatYuan,
  settlementBasisLabel,
  stateBadge,
} from '../ui.js';

function renderBalance(summary, rows) {
  summary.replaceChildren();
  const customer = rows.length === 1 ? rows[0] : null;
  summary.hidden = !customer?.account;
  if (summary.hidden) return;
  showBalance(
    summary,
    customer.name,
    stateBadge(customer.account.status, 'ACTIVE', '正常'),
    customer,
  );
}

function contractBadge(status) {
  if (!status) return '未签订';
  if (status === 'EXPIRED') return element('span', '已过期', 'badge');
  return stateBadge(status, 'ACTIVE', '生效中');
}

export function showOpsAccounts({ buyers, accounts }) {
  const accountsByBuyer = new Map(accounts.map((account) => [account.buyerId, account]));
  const summary = element('section', undefined, 'balance-overview');
  summary.setAttribute('aria-label', '账户余额');
  const list = searchableList({
    label: '买家企业与账户',
    title: '账户明细',
    onResults: (rows) => renderBalance(summary, rows),
    persistFilters: true,
    columns: [
      { key: 'name', label: '买家企业' },
      { key: 'review', label: '企业审核' },
      { key: 'contract', label: '购销合同' },
      { key: 'settlementBasis', label: '结算方式' },
      { key: 'status', label: '账户状态' },
      { key: 'total', label: '总余额（元）', amount: true },
      { key: 'reserved', label: '冻结金额（元）', amount: true },
      { key: 'available', label: '可用余额（元）', amount: true },
    ],
    rows: buyers.map((buyer) => {
      const account = accountsByBuyer.get(buyer.id);
      return {
        account,
        name: buyer.name,
        review: stateBadge(buyer.status, 'APPROVED', '已审核'),
        contract: contractBadge(buyer.contractStatus),
        settlementBasis: buyer.contractStatus ? settlementBasisLabel(buyer.settlementBasis) : null,
        status: account ? stateBadge(account.status, 'ACTIVE', '正常') : '未开立',
        total: account ? formatYuan(account.totalFen) : null,
        reserved: account ? formatYuan(account.reservedFen) : null,
        available: account ? formatYuan(account.availableFen) : null,
      };
    }),
    placeholder: '搜索买家企业',
    searchValue: ({ name }) => name,
    emptyMessage: '当前暂无买家企业。',
  });
  return [summary, ...list];
}

function enterprise(buyers, optional = false) {
  const select = choice(
    buyers.map((b) => ({ value: b.id, label: b.name })),
    optional ? '全部企业' : '请选择买家企业',
    'buyerId',
  );
  if (optional) {
    select.required = false;
    select.options[0].disabled = false;
  }
  return select;
}
export function deposits({ buyers, accounts, tradeWritable }, options) {
  if (tradeWritable === false) return [element('p', '当前为只读课堂，不能登记到账。')];
  const eligible = buyers.filter((b) =>
    accounts.some((a) => a.buyerId === b.id && a.status === 'ACTIVE'),
  );
  if (!eligible.length) return [element('p', '暂无可登记的买家，请核对企业账户。')];
  const form = element('form', undefined, 'panel quote-form');
  const buyer = enterprise(eligible);
  const payment = element('input'),
    amount = element('input');
  const check = button('核对到账', 'submit', 'button primary');
  const info = notice();
  form.append(
    formField('买家企业', buyer),
    formField('付款单号', payment, { name: 'paymentNo', required: true }),
    formField('实际到账金额（元）', amount, {
      name: 'amount',
      inputMode: 'decimal',
      required: true,
    }),
    check,
    info,
  );
  form.oninput = () => info.replaceChildren();
  form.onsubmit = (e) => {
    e.preventDefault();
    if (check.disabled) return;
    try {
      const paymentNo = payment.value.trim();
      if (!paymentNo) throw new Error('请填写付款单号。');
      const amountFen = units(amount.value, 2);
      const buyerId = buyer.value,
        name = buyer.selectedOptions[0].text;
      const submit = button('确认登记', 'button', 'button primary');
      info.replaceChildren(
        element('strong', '请核对实际收款凭据'),
        facts([
          ['买家企业', name],
          ['付款单号', paymentNo],
          ['到账金额', yuan(amountFen)],
        ]),
        submit,
      );
      submit.focus();
      submit.onclick = async () => {
        const controls = [buyer, payment, amount, check, submit];
        controls.forEach((c) => (c.disabled = true));
        info.textContent = '正在登记…';
        try {
          const result = await api('deposits', options, { buyerId, paymentNo, amountFen });
          const a = result.account;
          info.replaceChildren(
            element('strong', '已登记 · ' + name),
            facts([
              ['付款单号', result.paymentNo],
              ['到账金额', yuan(result.amountFen)],
              ['总余额', yuan(a.totalFen)],
              ['冻结金额', yuan(a.reservedFen)],
              ['可用余额', yuan(a.availableFen)],
            ]),
            link(
              '核对资金流水',
              '/?page=ops-ledger&paymentNo=' + encodeURIComponent(result.paymentNo),
            ),
          );
        } catch (error) {
          if (error.code === 'READ_ONLY')
            form.replaceChildren(element('p', '当前为只读课堂，不能登记到账。'));
          else info.textContent = error.message;
          showTradeError(
            error.message,
            options.signal,
            error.uncertain ? '登记结果待核对' : undefined,
          );
        } finally {
          controls.forEach((c) => (c.disabled = false));
        }
      };
    } catch (error) {
      info.textContent = error.message;
      showTradeError(error.message, options.signal);
    }
  };
  return [form];
}

function settlementSummary(s, released) {
  const section = element('section', undefined, 'panel trade-block');
  if (released && s.payableFen == null && s.debitedFen == null) {
    section.append(element('h2', '解冻记录 · ' + s.orderNo), element('p', '本单已解冻，未扣款。'));
    return section;
  }
  const value = (fen) => (fen == null ? '记录缺失' : yuan(fen));
  section.append(
    element('h2', '结算摘要 · ' + s.orderNo),
    facts([
      ['应付', value(s.payableFen)],
      ['实扣', value(s.debitedFen)],
      [
        '差额（实扣 − 应付）',
        s.differenceFen == null
          ? '依据不足'
          : (s.differenceFen > 0 ? '+' : '') + yuan(s.differenceFen),
      ],
      ['本单冻结', value(s.reservedFen)],
    ]),
  );
  return section;
}
export async function ledger({ buyers }, options) {
  const form = element('form', undefined, 'panel quote-form');
  const buyer = enterprise(buyers, true);
  const params = new URLSearchParams(location.search);
  const payment = element('input'),
    order = element('input');
  const page = element('input');
  Object.assign(page, { type: 'hidden', name: 'page', value: 'ops-ledger' });
  buyer.value = params.get('buyerId') || '';
  form.append(
    page,
    formField('买家企业', buyer),
    formField('付款单号', payment, { name: 'paymentNo', value: params.get('paymentNo') || '' }),
    formField('订单号', order, { name: 'orderNo', value: params.get('orderNo') || '' }),
    button('查询', 'submit', 'button primary'),
    link('清空条件', '/?page=ops-ledger'),
  );
  const query = new URLSearchParams();
  for (const field of [buyer, payment, order])
    if (field.value.trim()) query.set(field.name, field.value.trim());
  const { entries, summary } = await api('ledger?' + query, options);
  const types = { DEPOSIT: '到账', FREEZE: '冻结', DEBIT: '扣款', RELEASE: '解冻' };
  const { panel } = dataTable({
    label: '资金流水',
    columns: [
      { key: 'buyerName', label: '买家企业' },
      { key: 'date', label: '发生时间' },
      { key: 'kind', label: '业务类型' },
      { key: 'reference', label: '关联单号' },
      { key: 'amount', label: '金额（元）', amount: true },
    ],
    rows: entries.map((r) => ({
      ...r,
      date: beijing(r.createdAt),
      kind: types[r.type] || r.type,
      reference: r.orderNo
        ? link(r.orderNo, '/?page=ops-ledger&orderNo=' + encodeURIComponent(r.orderNo))
        : r.paymentNo,
      amount: formatYuan(r.amountFen),
    })),
    emptyMessage: '未找到流水，请核对企业与单号或先登记到账。',
  });
  return summary
    ? [
        form,
        settlementSummary(
          summary,
          entries.some((r) => r.type === 'RELEASE'),
        ),
        panel,
      ]
    : [form, panel];
}
