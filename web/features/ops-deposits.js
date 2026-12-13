import { choice, element, exerciseHint, formActions, formField } from '../ui.js';

function handleDepositSubmit(event, result) {
  event.preventDefault();

  // 课堂练习在这里校验账户和付款单号，接入到账写入接口。
  result.textContent = '到账信息校验通过，登记接口待接入。';
  result.dataset.kind = 'pending';
}

export function showOpsDeposits({ accounts }) {
  const form = element('form', undefined, 'panel edit-form');
  const fields = element('div', undefined, 'form-grid');
  const activeAccounts = accounts.filter((account) => account.status === 'ACTIVE');
  const account = choice(
    activeAccounts.map((item) => ({ value: item.id, label: item.buyerName })),
    '请选择有效账户',
    'accountId',
  );
  const { actions, result } = formActions({
    checkLabel: '检查到账信息',
    submitLabel: '登记到账',
    disabled: !activeAccounts.length,
  });

  fields.append(
    formField('买家账户', account),
    formField('到账金额（元）', element('input'), {
      type: 'number',
      name: 'amountYuan',
      min: '0.01',
      step: '0.01',
      required: true,
    }),
    formField('付款单号', element('input'), {
      name: 'paymentReference',
      maxLength: 80,
      required: true,
    }),
    formField('到账时间', element('input'), {
      type: 'datetime-local',
      name: 'receivedAt',
      required: true,
    }),
  );
  form.append(fields, actions, result);
  if (!activeAccounts.length) result.textContent = '暂无可选的有效账户。';
  form.addEventListener('input', () => {
    result.textContent = '';
  });
  form.addEventListener('submit', (event) => handleDepositSubmit(event, result));

  return [
    form,
    exerciseHint(
      '当前可填写并校验到账信息。账户变动和到账流水由学员接入。',
      'web/features/ops-deposits.js',
      'handleDepositSubmit',
    ),
  ];
}
