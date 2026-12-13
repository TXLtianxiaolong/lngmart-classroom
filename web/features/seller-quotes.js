import { choice, element, exerciseHint, formActions, formField } from '../ui.js';

function handleQuoteSubmit(event, result) {
  event.preventDefault();
  const form = event.currentTarget;
  const values = new FormData(form);
  if (values.get('validUntil') <= values.get('validFrom')) {
    result.textContent = '结束时间须晚于开始时间。';
    result.dataset.kind = 'error';
    form.elements.validUntil.focus();
    return;
  }

  // 课堂练习在这里把出厂价转换为整数分，并接入报价写入接口。
  result.textContent = '报价信息校验通过，发布接口待接入。';
  result.dataset.kind = 'pending';
}

export function showSellerQuotes({ sourceSites }) {
  const form = element('form', undefined, 'panel edit-form');
  const fields = element('div', undefined, 'form-grid');
  const sourceSite = choice(
    sourceSites.map((site) => ({ value: site.id, label: site.name })),
    '请选择货源地',
    'sourceSiteId',
  );
  const { actions, result } = formActions({
    checkLabel: '检查报价信息',
    submitLabel: '发布报价',
    disabled: !sourceSites.length,
  });

  fields.append(
    formField('货源地', sourceSite),
    formField('出厂价（元/吨）', element('input'), {
      type: 'number',
      name: 'priceYuanPerTon',
      min: '0.01',
      step: '0.01',
      required: true,
    }),
    formField('开始时间', element('input'), {
      type: 'datetime-local',
      name: 'validFrom',
      required: true,
    }),
    formField('结束时间', element('input'), {
      type: 'datetime-local',
      name: 'validUntil',
      required: true,
    }),
  );
  form.append(fields, actions, result);
  if (!sourceSites.length) result.textContent = '暂无可选货源地。';
  form.addEventListener('input', () => {
    result.textContent = '';
  });
  form.addEventListener('submit', (event) => handleQuoteSubmit(event, result));

  return [
    form,
    exerciseHint(
      '当前可填写并校验报价。发布操作由学员接入。',
      'web/features/seller-quotes.js',
      'handleQuoteSubmit',
    ),
  ];
}
