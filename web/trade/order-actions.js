import { button, element, formField } from '../ui.js';
import { amount, api, dateTime, parseTons, parseYuan, tons, yuan } from './client.js';
import {
  activeAdjustment,
  dialogShell,
  differenceText,
  facts,
  massDifference,
  note,
  originalDebitFen,
  paidFen,
  roles,
} from './order-ui.js';

export const actionTitle = {
  create: '提交订单',
  accept: '接单',
  reject: '拒单',
  cancel: '取消订单',
  expire: '超时关闭',
  restrict: '发起核实',
  'verify-funds': '核实本单金额',
  'close-review': '完成复核',
  'request-cancellation': '申请取消',
  'answer-cancellation': '答复取消申请',
  start: '开始装货',
  load: '提交装货磅单',
  'approve-extra': '同意多装并冻结差额',
  dispatch: '发车',
  fulfill: '提交交货资料',
  'return-delivery': '退回更正',
  'report-issue': '报告异常',
  'request-help': '申请运营协调',
  'agree-resume': '同意继续履约',
  'buyer-confirm': '确认收货',
  confirm: '最终确认',
  'propose-termination': '提交异常结算方案',
  'return-termination': '退回方案',
  'approve-termination': '同意终止方案',
  'confirm-termination': '确认终止并结清',
  adjustments: '申请结算调整',
  'return-adjustment': '退回调整单',
  'approve-adjustment': '确认调整单',
  'resubmit-adjustment': '重提调整单',
  'approve-reviewed-amount': '确认本单金额',
  'confirm-reviewed-settlement': '最终确认本单结算',
};

function resumeExtra({ order, role }) {
  if (role !== 'buyer' || !order.dispatchedAt || !order.load) return 0;
  return Math.max(0, order.load.payableFen - order.heldFen);
}

function actionLabel(action, ctx) {
  const { order, role } = ctx;
  if (action === 'load' && order.load) return '更正装货磅单';
  if (action === 'fulfill' && order.status === 'CORRECTING') return '更正并重新提交';
  if (
    action === 'report-issue' &&
    role === 'buyer' &&
    order.progress === 'EXTRA' &&
    order.status !== 'ISSUE'
  )
    return '拒收多装或报告争议';
  if (action === 'agree-resume' && resumeExtra(ctx)) return '同意继续并冻结差额';
  if (action === 'approve-reviewed-amount')
    return order.review.kind === 'normal' ? '核实收货并确认金额' : '核实费用并确认金额';
  if (action === 'approve-termination' && order.termination.payableFen > order.heldFen)
    return '同意方案并冻结差额';
  if (action === 'propose-termination' && order.termination) return '重提异常结算方案';
  return actionTitle[action];
}

function impact({ order, role }, action, agree) {
  const { load, delivery, termination: plan, review } = order;
  const adjustment = activeAdjustment(order);
  const held = yuan(order.heldFen);
  const price = yuan(order.priceFenPerTon) + '/吨';
  const route = [
    ['收货地', order.station.name],
    ['详细地址', order.station.address],
    ['要求到站', dateTime(order.arrivalDueAt)],
    ['采购量', tons(order.orderedKg)],
  ];
  const shipment = () => [
    ['车牌 / 车次', load.vehicleNo + ' / ' + load.tripNo],
    ['装货净重', tons(load.loadedKg) + ' · ' + massDifference(order)],
    ['装货依据', '第 ' + load.version + ' 版磅单'],
    ['卸货净重', delivery && tons(delivery.unloadedKg)],
    ['交货记录', delivery && '第 ' + delivery.version + ' 版'],
    ['到站价', price],
    ['按装应付', yuan(load.payableFen)],
  ];
  const fees = () => [
    ['异常结算方案', '第 ' + plan.version + ' 版'],
    ['已交付', tons(plan.deliveredKg)],
    ['计费量', tons(plan.billedKg)],
    ['计费依据', plan.basis],
    ['货款', yuan(plan.cargoFen)],
    ['买家额外承担', yuan(plan.buyerFeeFen)],
    ['卖家自行承担', yuan(plan.sellerFeeFen)],
    ['费用说明', plan.feeReason],
    ['买家应付合计', yuan(plan.payableFen)],
  ];
  function freeze(due) {
    const extra = Math.max(0, due - order.heldFen);
    const available = order.account?.availableFen;
    return [
      ['本单已冻结', held],
      ['本次需追加冻结', yuan(extra)],
      ['可用余额', Number.isSafeInteger(available) ? yuan(available) : '暂不可查'],
      ['还需补款', extra > available ? yuan(extra - available) + '，到账后请重新确认' : null],
    ];
  }
  switch (action) {
    case 'accept':
      return [route, '请核对配送位置和时间。接单后可查看本单收货联系人。'];
    case 'start':
      return [route, '实际开始装货后，双方将无法再申请取消。如遇问题，可报告履约异常。'];
    case 'reject':
    case 'cancel':
      return [[['本单冻结', held]], '订单将关闭并解除本单冻结，不能恢复。'];
    case 'request-cancellation':
      return [[], '申请提交后暂停装货，保留冻结。对方同意后取消订单。'];
    case 'answer-cancellation':
      return [
        [
          ['申请方', roles[order.cancellation.role]],
          ['原因', order.cancellation.reason],
        ],
        agree ? '同意后将取消本单并解除冻结。' : '拒绝后保留本单冻结，订单回到已接单。',
      ];
    case 'load':
      return [
        [
          ['采购量', tons(order.orderedKg)],
          ['到站价', price],
        ],
        order.dispatchedAt
          ? '发车后变更磅单须进入异常核实，原发车时间保留。'
          : order.load
            ? '更正后需重新核对本版磅单。多装仍须买家主动同意，之前的冻结保留。'
            : '请按磅单填写净重。超过采购量时，须等买家同意后再发车。',
      ];
    case 'dispatch':
      return [
        [...shipment(), ['收货地', order.station.name]],
        '请确认车辆即将出站。系统会记录发车时间，到站后再提交交货资料。',
      ];
    case 'fulfill':
      return [
        shipment().filter(([key]) => !['卸货净重', '交货记录'].includes(key)),
        '请核对本车次两地凭证。卸货量用于验收，按装货磅单净重结算。',
      ];
    case 'approve-extra':
      return [
        [['接收站', order.station.name], ...shipment(), ...freeze(load.payableFen)],
        '请确认收货站能接收本次实装量。同意后仅冻结差额，到站后还需单独确认收货。',
      ];
    case 'buyer-confirm':
      return [
        [...shipment(), ['本单已冻结', held]],
        '请先核对装卸凭证。确认收货后继续保留冻结，卖家最终确认时按实扣款。',
      ];
    case 'confirm':
      return [
        [...shipment(), ['本单已冻结', held]],
        '确认后本单结清，解除本单全部冻结并扣除上述应付金额。',
      ];
    case 'return-delivery':
      return [[], '请指出凭证或重量问题。卖家更正后需重新核对，本单冻结保留。'];
    case 'report-issue':
      return [[], '系统保留已有进度和冻结，暂停普通交割。请如实记录现场情况。'];
    case 'request-help':
      return [[], '提交后，运营可查看本单未解决异常的凭证并记录意见。确认权仍由买卖双方保留。'];
    case 'agree-resume':
      return [
        resumeExtra({ order, role }) ? [...shipment(), ...freeze(load.payableFen)] : [],
        '请确认阻碍已消除，认可当前凭证和实际进度。双方同意后继续履约。',
      ];
    case 'propose-termination':
      return [
        [['到站价', price]],
        '到站价已含运费，请勿重复计收。仅买家另行承担的费用计入买家应付。',
      ];
    case 'approve-termination':
      return [
        [...fees(), ...freeze(plan.payableFen)],
        '确认后锁定本版费用，保留本单冻结，待卖家最终确认。',
      ];
    case 'confirm-termination':
      return [fees(), '确认后按本方案结清并终止订单。零应付只解除本单冻结。'];
    case 'return-termination':
      return [fees(), '请说明不同意的内容。卖家修改后需重新核对。'];
    case 'approve-reviewed-amount':
    case 'confirm-reviewed-settlement':
      return [
        [
          ...(review.kind === 'normal' ? shipment() : fees()),
          ['本次核实金额', yuan(review.amountFen)],
        ],
        role === 'buyer'
          ? '请核对此版收货或费用依据。本次不追加冻结，卖家最终确认后同时纠正到账并结清。'
          : '请核对双方认可的同一版交付依据。最终确认仅结清本单一次。',
      ];
    case 'adjustments':
    case 'resubmit-adjustment':
      return [
        [
          ['原始扣款', yuan(originalDebitFen(order))],
          ['累计实付', yuan(paidFen(order))],
        ],
        '填写修正后的应付总额。双方确认后仅处理差额，原结算记录保留。',
      ];
    case 'approve-adjustment':
    case 'return-adjustment':
      return [
        [
          ['调整单号', adjustment.id],
          ['调整版本', '第 ' + adjustment.version + ' 版'],
          ['原因', adjustment.reason],
          ['累计实付', yuan(adjustment.paidFen)],
          ['正确应付', yuan(adjustment.correctFen)],
          ['本次差额', differenceText(adjustment.deltaFen)],
        ],
        action === 'return-adjustment'
          ? '退回后不改变账户，重提后双方都需重新确认。'
          : '双方确认本版后仅退补差额。可用资金不足时，补足后双方需重新确认。',
      ];
    default:
      return [[], '请核对操作。'];
  }
}

function decimalText(value, digits) {
  const padded = String(value).padStart(digits + 1, '0');
  const fraction = padded.slice(-digits).replace(/0+$/, '');
  return padded.slice(0, -digits) + (fraction ? '.' + fraction : '');
}

function fieldsFor(grid, ctx, action) {
  const { order, role } = ctx;
  const item = activeAdjustment(order);
  const prior = action === 'propose-termination' ? order.termination : null;
  const parsers = {};
  const controls = {};
  let upload;
  function input(name, label, settings = {}) {
    const { full, parse, ...attrs } = settings;
    const control = element('input');
    const field = formField(label, control, { name, required: true, maxLength: 80, ...attrs });
    if (full) field.classList.add('full-field');
    grid.append(field);
    controls[name] = control;
    parsers[name] = () => {
      const text = control.value.trim();
      if (!text && !control.required) return undefined;
      if (!text) throw new Error('请填写' + label + '。');
      return parse ? parse(text) : text;
    };
  }
  function weight(name, label, settings = {}) {
    input(name, label + '（吨）', {
      inputMode: 'decimal',
      parse: parseTons,
      placeholder: '最多三位小数',
      value: prior ? decimalText(prior[name], 3) : '',
      ...settings,
    });
  }
  function fee(name, label) {
    input(name, label + '（元）', {
      inputMode: 'decimal',
      parse: parseYuan,
      value: prior ? decimalText(prior[name], 2) : '0',
    });
  }
  function reason(label = '原因', required = true, value = '') {
    input('reason', label, {
      required,
      value,
      full: true,
      maxLength: 200,
      placeholder: required ? '请填写具体原因' : '选填',
    });
  }
  function proof(kind, label, required = true) {
    const input = element('input');
    const field = formField(label, input, {
      name: 'evidence',
      type: 'file',
      required,
      accept: 'image/jpeg,image/png,application/pdf',
    });
    field.classList.add('full-field');
    field.append(element('small', '仅使用虚构材料，支持 PNG、JPEG 或 PDF，最大 2 MiB。'));
    grid.append(field);
    let uploaded;
    input.addEventListener('change', () => {
      uploaded = null;
    });
    upload = async () => {
      const file = input.files[0];
      if (!file) return;
      if (uploaded) return uploaded.id;
      if (file.size > 2 * 1024 * 1024) throw new Error('凭证最大 2 MiB，请压缩后重新选择。');
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.addEventListener('load', () => resolve(reader.result));
        reader.addEventListener('error', () => reject(new Error('无法读取文件，请重新选择。')));
        reader.readAsDataURL(file);
      });
      uploaded = await api(ctx.options, ctx.path + '/evidence', { kind, name: file.name, dataUrl });
      return uploaded.id;
    };
  }
  switch (action) {
    case 'reject':
      reason('拒单原因');
      break;
    case 'cancel':
      reason('取消原因（选填）', false);
      break;
    case 'request-cancellation':
      reason(role === 'seller' ? '取消原因' : '取消原因（选填）', role === 'seller');
      break;
    case 'load':
      input('vehicleNo', '车牌号', { value: order.load?.vehicleNo ?? '', maxLength: 32 });
      input('tripNo', '车次', { value: order.load?.tripNo ?? '', maxLength: 50 });
      weight('loadedKg', '磅单净重', { full: true });
      proof('load', '装货磅单');
      break;
    case 'fulfill':
      weight('unloadedKg', '卸货净重', { full: true });
      proof('unload', '卸货凭证');
      break;
    case 'return-delivery':
    case 'return-termination':
    case 'return-adjustment':
      reason('退回原因');
      break;
    case 'request-help':
      reason('需要协调的问题');
      break;
    case 'report-issue':
      reason('异常原因');
      weight('deliveredKg', '已交付量', {
        required: false,
        full: true,
        placeholder: '未交付填 0，待核实可留空',
      });
      proof('issue', '现场凭证（选填）', false);
      break;
    case 'propose-termination':
      weight('deliveredKg', '实际交付量');
      weight('billedKg', '协商计费量');
      input('basis', '计费依据', { full: true, maxLength: 500, value: prior?.basis ?? '' });
      fee('buyerFeeFen', '买家额外承担');
      fee('sellerFeeFen', '卖家自行承担');
      input('feeReason', '费用说明', {
        required: false,
        full: true,
        placeholder: '有额外费用时必填',
        value: prior?.feeReason ?? '',
        maxLength: 200,
      });
      proof('termination', '协商方案凭证');
      break;
    case 'adjustments':
    case 'resubmit-adjustment':
      input('correctFen', '正确应付总额（元）', {
        inputMode: 'decimal',
        parse: parseYuan,
        full: true,
        placeholder: '请输入修正后的总额',
        value: item ? decimalText(item.correctFen, 2) : '',
      });
      reason('调整原因', true, item?.reason);
      proof('adjustment', '调整依据');
      break;
  }
  function values() {
    const result = {};
    for (const [id, parse] of Object.entries(parsers)) {
      try {
        const value = parse();
        if (value !== undefined) result[id] = value;
      } catch (error) {
        error.field = id;
        throw error;
      }
    }
    return result;
  }
  const preview = element('p', undefined, 'order-calculate full-field');
  preview.setAttribute('role', 'status');
  function calculate() {
    let message = '';
    if (action === 'load' && controls.loadedKg.value) {
      const kg = parseTons(controls.loadedKg.value.trim());
      message = '结算量 ' + tons(kg) + '，按装应付 ' + yuan(amount(order.priceFenPerTon, kg));
    }
    if (action === 'propose-termination' && controls.billedKg.value) {
      const cargo = amount(order.priceFenPerTon, parseTons(controls.billedKg.value.trim()));
      const extra = parseYuan(controls.buyerFeeFen.value.trim());
      if (!Number.isSafeInteger(cargo + extra)) throw new Error('合计金额过大，请核对。');
      message = '货款 ' + yuan(cargo) + '，买家应付合计 ' + yuan(cargo + extra);
    }
    if (controls.correctFen?.value)
      message = differenceText(parseYuan(controls.correctFen.value.trim()) - paidFen(order));
    preview.textContent = message;
  }
  grid.addEventListener('input', (event) => {
    event.target.removeAttribute('aria-invalid');
    try {
      calculate();
    } catch {
      preview.textContent = '';
    }
  });
  calculate();
  grid.append(preview);
  return async () => {
    const body = values();
    calculate();
    if (action === 'load') body.settlementKg = body.loadedKg;
    if (body.loadedKg === 0 || body.unloadedKg === 0) {
      throw Object.assign(new Error('净重须大于 0 吨。未交付时请报告异常。'), {
        field: action === 'load' ? 'loadedKg' : 'unloadedKg',
      });
    }
    if ((body.buyerFeeFen || body.sellerFeeFen) && !body.feeReason) {
      throw Object.assign(new Error('请说明额外费用的项目与归属。'), { field: 'feeReason' });
    }
    if (action.endsWith('-adjustment')) body.adjustmentId = item.id;
    if (action === 'answer-cancellation') body.cancellationId = order.cancellation.id;
    if (upload) body.evidenceId = await upload();
    return body;
  };
}

function showAction(ctx, action, title, agree) {
  const { options, order, path, read } = ctx;
  const { dialog, close } = dialogShell(title, options.signal);
  const form = element('form');
  const grid = element('div', undefined, 'form-grid');
  const [entries, description] = impact(ctx, action, agree);
  if (entries.length) {
    const recap = facts(entries);
    recap.classList.add('full-field');
    grid.append(recap);
  }
  const notice = note(description);
  notice.classList.add('full-field');
  grid.append(notice);
  const getBody = fieldsFor(grid, ctx, action);
  const footer = element('footer');
  const back = button('返回');
  const submit = button(title, 'submit', 'button primary');
  const status = element('p', undefined, 'form-result');
  status.setAttribute('role', 'alert');
  footer.append(back, submit);
  form.append(grid, status, footer);
  dialog.append(form);
  back.addEventListener('click', () => dialog.close());
  let submitting = false;
  let refresh = false;
  // 提交结果不明或订单过期时，关闭弹窗也要先回查，避免继续操作旧版本。
  dialog.addEventListener(
    'close',
    () => {
      if (refresh && !options.signal.aborted) read();
    },
    { once: true },
  );
  dialog.addEventListener('cancel', (e) => {
    if (submitting) e.preventDefault();
  });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submitting) return;
    if (refresh) {
      dialog.close();
      return;
    }
    submitting = true;
    submit.disabled = back.disabled = close.disabled = true;
    grid.inert = true;
    submit.textContent = '正在提交…';
    status.textContent = '';
    try {
      const body = await getBody();
      if (options.signal.aborted || !dialog.open) return;
      await api(options, path + '/' + action, { ...body, expectedVersion: order.version, agree });
      if (options.signal.aborted) return;
      dialog.close();
      await read('已提交“' + title + '”，请核对最新进度。');
    } catch (error) {
      if (options.signal.aborted) return;
      submitting = false;
      grid.inert = false;
      submit.disabled = back.disabled = close.disabled = false;
      status.dataset.kind = 'error';
      status.textContent = error.message;
      refresh =
        ['UNKNOWN_RESULT', 'STALE', 'INVALID_STATE'].includes(error.code) ||
        [403, 404].includes(error.status);
      if (refresh) {
        grid.hidden = true;
        form.noValidate = true;
        back.hidden = true;
      }
      submit.textContent = refresh ? '回查订单' : title;
      const target = form.elements.namedItem(error.field);
      if (target) {
        target.setAttribute('aria-invalid', 'true');
        target.focus();
      } else submit.focus();
    }
  });
  dialog.showModal();
}

export function actionBar(ctx) {
  const { order } = ctx;
  const bar = element('div', undefined, 'order-actions');
  const actions = order.actions;
  const priority = [
    'accept',
    'start',
    'answer-cancellation',
    'approve-extra',
    'dispatch',
    'fulfill',
    'approve-reviewed-amount',
    'confirm-reviewed-settlement',
    'buyer-confirm',
    'confirm',
    'approve-termination',
    'confirm-termination',
    'approve-adjustment',
    'resubmit-adjustment',
    'agree-resume',
    'propose-termination',
    'load',
  ];
  const sorted = [
    ...priority.filter((key) => actions.includes(key)),
    ...actions.filter((key) => !priority.includes(key)),
  ];
  function add(action, title, agree) {
    const primary = !bar.childElementCount && priority.includes(action);
    const control = button(title, 'button', primary ? 'button primary' : 'button');
    control.addEventListener('click', () => showAction(ctx, action, title, agree));
    bar.append(control);
  }
  for (const action of sorted) {
    if (action === 'answer-cancellation') {
      add(action, '同意取消', true);
      add(action, '不同意取消', false);
    } else if (actionTitle[action]) {
      add(action, actionLabel(action, ctx));
    }
  }
  return bar;
}
