import { dataTable, element, exerciseHint, formActions, formField } from '../ui.js';

function handleFulfillmentSubmit(event, result) {
  event.preventDefault();

  // 课堂练习拿到待处理订单后，在这里接入履约资料校验和提交。
  result.textContent = '履约资料校验通过，提交接口待接入。';
  result.dataset.kind = 'pending';
}

function fulfillmentExample() {
  const details = element('details', undefined, 'panel sample-panel');
  details.append(element('summary', '查看履约表单', 'sample-toggle'));

  const form = element('form', undefined, 'edit-form');
  const fields = element('div', undefined, 'form-grid');
  const material = formField('装卸资料', element('textarea'), {
    name: 'materialNotes',
    rows: 3,
    maxLength: 800,
    required: true,
  });
  material.classList.add('full-field');
  fields.append(
    formField('实际装车时间', element('input'), {
      type: 'datetime-local',
      name: 'loadedAt',
      required: true,
    }),
    formField('结算吨位（吨）', element('input'), {
      type: 'number',
      name: 'settlementTons',
      min: '0.01',
      step: '0.01',
      required: true,
    }),
    material,
  );
  const { actions, result } = formActions({
    checkLabel: '检查履约资料',
    submitLabel: '提交履约',
  });
  form.append(fields, actions, result);
  form.addEventListener('input', () => {
    result.textContent = '';
  });
  form.addEventListener('submit', (event) => handleFulfillmentSubmit(event, result));
  details.append(form);
  return details;
}

function renderOrders(orders) {
  return dataTable({
    label: '待处理订单',
    columns: [
      { key: 'orderNumber', label: '订单号' },
      { key: 'buyerName', label: '买家企业' },
      { key: 'plannedTons', label: '计划吨位（吨）', amount: true },
      { key: 'status', label: '订单状态' },
      { key: 'actions', label: '操作' },
    ],
    rows: orders,
    emptyMessage: '暂无订单。买家下单后，可在此处理履约。',
  }).panel;
}

export function showSellerOrders() {
  const stages = element('section', undefined, 'panel stages-panel');
  stages.append(element('h2', '卖家处理顺序'));
  const steps = element('ol');
  for (const [action, condition] of [
    ['接单', '待接单'],
    ['开始履约', '已接单'],
    ['提交履约', '履约中'],
    ['卖家最终确认', '待卖家确认'],
  ]) {
    const step = element('li');
    step.append(element('strong', action), element('span', condition));
    steps.append(step);
  }
  stages.append(steps);

  // 课堂练习读取真实订单，按订单状态在“操作”列接入四个动作。
  return [
    renderOrders([]),
    stages,
    fulfillmentExample(),
    exerciseHint(
      '接入订单列表及四个状态动作，履约表单接入提交接口。',
      'web/features/seller-orders.js',
      'showSellerOrders / handleFulfillmentSubmit',
    ),
  ];
}
