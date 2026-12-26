import { element, button, settlementBasisLabel } from '../ui.js';
import { icon } from '../icons.js';
import { mapPoint, copyCoordinates } from '../features/location-display.js';
import { locationMap } from '../location-map.js';
import { api, dateTime, tons, yuan } from './client.js';
import {
  activeAdjustment,
  amountLabel,
  card,
  closed,
  dialogShell,
  differenceText,
  disclosure,
  facts,
  massDifference,
  note,
  originalDebitFen,
  payable,
  paidFen,
  roles,
  stateBadge,
} from './order-ui.js';
import { actionBar, actionTitle } from './order-actions.js';

function steps(order) {
  const labels = ['下单', '接单', '装货', '发车', '交货', '结算'];
  const timeline = element('ol', undefined, 'order-steps');
  timeline.setAttribute('aria-label', '配送进度');
  const reached = [
    order.createdAt,
    order.acceptedAt,
    order.load,
    order.dispatchedAt,
    order.delivery,
    order.settlement,
  ].filter(Boolean).length;
  for (const [i, label] of labels.entries()) {
    const done = i < reached;
    const step = element('li', label, done ? 'done' : '');
    const mark = element('span');
    if (done) mark.append(icon('check', 13));
    else mark.textContent = String(i + 1);
    mark.setAttribute('aria-hidden', 'true');
    step.prepend(mark);
    if (done) step.append(element('span', '已完成', 'sr-only'));
    else if (i === reached) step.setAttribute('aria-current', 'step');
    timeline.append(step);
  }
  return timeline;
}

function handoff({ order, role }) {
  const adjustment = activeAdjustment(order);
  const next = order.nextRole;
  if (order.readOnly) return '当前实例仅供查看';
  if (adjustment) {
    if (adjustment.status === 'RETURNED')
      return '调整单已退回，待' + roles[adjustment.role] + '重提';
    return adjustment.approvals.includes(role) ? '等待对方确认调整单' : '请核对调整单与退补差额';
  }
  if (order.settlement)
    return order.settlement.kind === 'termination'
      ? '双方已按终止方案结清'
      : '交割完成，本单已结清';
  if (closed(order)) return '本单冻结已解除，未扣款';
  if (order.review?.stale) return '核对依据有变化，等待运营重新核实';
  if (order.review)
    return order.review.buyerConfirmedAt ? '待卖家最终核对本单金额' : '待买家核对交付依据及金额';
  if (order.paused && ['ACCEPTED', 'ISSUE'].includes(order.status)) return '本单暂停，等待运营核实';
  if (order.status === 'ISSUE') {
    if (order.termination && !order.termination.returnedAt) return '待买家核对异常结算方案';
    if (order.resumeApprovals?.includes(role)) return '等待对方同意恢复履约';
    return '请双方核实情况，协商继续履约或终止';
  }
  if (order.status === 'FULFILLING')
    return {
      LOADING: role === 'seller' ? '请提交装货磅单' : '等待卖家提交装货磅单',
      EXTRA: role === 'buyer' ? '请核对多装量及接收条件' : '等待买家同意多装',
      READY: role === 'seller' ? '请核对磅单并发车' : '等待卖家发车',
      DISPATCHED: role === 'seller' ? '到站后请提交交货资料' : '等待卖家到站交货',
    }[order.progress];
  if (order.status === 'CANCELLING') return '等待' + roles[next] + '答复，暂时不能开始装货';
  return (
    {
      PENDING: role === 'seller' ? '请核对配送条件' : '等待卖家接单',
      ACCEPTED: role === 'seller' ? '请按采购量安排装货' : '等待卖家开始装货',
      CORRECTING: role === 'seller' ? '请按退回原因更正交货资料' : '等待卖家更正交货资料',
      BUYER_CONFIRM: role === 'buyer' ? '请核对交货资料并确认收货' : '等待买家核对交货资料',
      SELLER_CONFIRM: role === 'seller' ? '请核对金额并结清本单' : '已确认收货，等待卖家结清',
      TERMINATION_CONFIRM: '买家已同意方案，待卖家最终确认',
    }[order.status] ?? '等待处理'
  );
}

function summary(ctx) {
  const { order } = ctx;
  const panel = element('section', undefined, 'panel order-summary');
  const heading = element('div', undefined, 'order-now');
  const title = element('h2', handoff(ctx));
  heading.append(stateBadge(order), title);
  const main = element('div', undefined, 'order-main');
  const text = element('div', undefined, 'order-hand-off');
  text.append(heading);
  let message = '';
  if (order.status === 'PENDING')
    message = '接单截止 ' + dateTime(order.acceptDueAt) + '，逾期自动关闭';
  else if (order.waitDueAt) message = '提醒时间 ' + dateTime(order.waitDueAt) + '，逾期可申请协调';
  else if (!closed(order)) message = '要求到站 ' + dateTime(order.arrivalDueAt);
  else message = '更新于 ' + dateTime(order.updatedAt);
  const time = element('p', message);
  time.prepend(icon('clock', 15));
  text.append(time);
  text.append(
    element(
      'p',
      '采购 ' + tons(order.orderedKg) + ' · 到站价 ' + yuan(order.priceFenPerTon) + '/吨',
    ),
  );
  main.append(text);
  const total = payable(order);
  if (total != null) {
    const amount = element('div', undefined, 'order-main-amount');
    amount.append(element('span', amountLabel(order)), element('strong', yuan(total)));
    main.append(amount);
  }
  panel.append(main);
  if (
    (!closed(order) && !['ISSUE', 'TERMINATION_CONFIRM'].includes(order.status)) ||
    order.status === 'COMPLETED'
  )
    panel.append(steps(order));
  if (closed(order) && !order.settlement && order.reason) panel.append(note(order.reason));
  if (order.status === 'CANCELLING')
    panel.append(
      note(
        roles[order.cancellation.role] +
          '申请取消' +
          (order.cancellation.reason ? ' · ' + order.cancellation.reason : ''),
      ),
    );
  if (order.status === 'CORRECTING' && order.delivery?.returnReason)
    panel.append(note('买家退回 · ' + order.delivery.returnReason, 'warning'));
  if (order.status === 'ISSUE' && order.termination?.returnReason)
    panel.append(note('买家退回方案 · ' + order.termination.returnReason, 'warning'));
  if (order.review?.shortfallFen > 0 && !order.review.stale && ctx.role === 'buyer')
    panel.append(
      note(
        '实际还差 ' + yuan(order.review.shortfallFen) + '，请在补款到账后联系运营重新核实。',
        'warning',
      ),
    );
  else if (order.restricted && ctx.role === 'buyer')
    panel.append(note('运营正在核实到账记录，账户暂停新增冻结及调整补扣。', 'warning'));
  if (order.termination?.duplicateFreight && !order.termination.returnedAt)
    panel.append(note('方案可能重复收取运费，请买家退回并由卖家核实。', 'warning'));
  if (activeAdjustment(order)?.retryRequired)
    panel.append(note('本次补扣尚未生效。待资金条件满足后，请双方重新确认。', 'warning'));
  const lastStep = order.events.findLast((e) => e.action !== 'request-help');
  if (order.notices?.[0]?.at >= lastStep?.at && (!closed(order) || activeAdjustment(order)))
    panel.append(note(order.notices[0].message, 'warning'));
  const actions = actionBar(ctx);
  if (actions.childElementCount) panel.append(actions);
  return panel;
}

function routeCard({ order, options }) {
  const panel = card('配送信息', 'route');
  const route = element('div', undefined, 'order-route');
  for (const [label, name] of [
    ['发', order.sourceSiteName],
    ['收', order.station.name],
  ]) {
    const stop = element('div');
    stop.append(element('span', label), element('strong', name));
    route.append(stop);
  }
  const point = mapPoint(order.station);
  const phone = order.contactPhone ? element('a', order.contactPhone, 'text-link') : null;
  if (phone) phone.href = 'tel:' + order.contactPhone;
  panel.append(
    route,
    facts([
      ['收货地地址', order.station.address],
      ['要求到站', dateTime(order.arrivalDueAt)],
      ['联系人', order.contactName],
      ['联系电话', phone],
      [
        'WGS84 坐标',
        point ? point.latitude.toFixed(6) + ', ' + point.longitude.toFixed(6) : '未录入',
      ],
    ]),
  );
  copyCoordinates(panel, point);
  panel.append(locationMap({ points: [point], signal: options.signal }));
  return panel;
}

function receipt({ order, role }) {
  const panel = card('订单金额', 'wallet');
  const { load, settlement, estimatedFen, heldFen } = order;
  panel.append(
    facts([
      ['交易对方', role === 'buyer' ? order.sellerName : order.buyerName],
      ['采购量', tons(order.orderedKg)],
      ['到站价', yuan(order.priceFenPerTon) + '/吨'],
      ['计量方式', settlementBasisLabel(order.settlementBasis)],
      ['下单冻结', yuan(estimatedFen)],
      ['累计补冻', !closed(order) && heldFen > estimatedFen ? yuan(heldFen - estimatedFen) : null],
      ['本单当前冻结', yuan(heldFen)],
      [
        '正常结算量',
        load &&
        settlement?.kind !== 'termination' &&
        (!order.termination || order.termination.returnedAt)
          ? tons(load.settlementKg)
          : null,
      ],
      ['结算应付', settlement && yuan(settlement.amountFen)],
      ['初次实扣', settlement && yuan(originalDebitFen(order))],
      ['累计实付', settlement && order.adjustments?.length ? yuan(paidFen(order)) : null],
      ['买家可用余额', role === 'buyer' && order.account ? yuan(order.account.availableFen) : null],
    ]),
  );
  if (settlement) {
    const gap = originalDebitFen(order) - settlement.amountFen;
    if (gap)
      panel.append(
        note(
          '原始扣款比结算应付' +
            (gap > 0 ? '多 ' : '少 ') +
            yuan(Math.abs(gap)) +
            '，后续退补单独记录。',
          'warning',
        ),
      );
  } else if (order.review && !order.review.stale) {
    panel.append(
      note(
        (order.review.kind === 'termination' ? '终止方案' : '交货记录') +
          '第 ' +
          order.review.version +
          ' 版 · 核对应付 ' +
          yuan(order.review.amountFen),
      ),
    );
  } else if (order.status === 'FULFILLING' && order.progress === 'EXTRA' && role === 'buyer') {
    const extra = Math.max(0, load.payableFen - heldFen);
    panel.append(note('本次还需冻结 ' + yuan(extra) + '，请先核实收货站能否接收。'));
  } else if (
    !settlement &&
    !closed(order) &&
    load &&
    heldFen > load.payableFen &&
    !order.termination
  ) {
    panel.append(
      note('按当前磅单结算后，剩余 ' + yuan(heldFen - load.payableFen) + ' 将恢复可用。'),
    );
  }
  return panel;
}

function evidenceLink({ path, options }, id, title) {
  if (!id) return null;
  const link = button(title, 'button', 'order-proof');
  link.prepend(icon('receipt', 16));
  link.addEventListener('click', () => {
    const { dialog } = dialogShell(title, options.signal);
    const body = element('div', undefined, 'order-preview');
    dialog.append(body);
    dialog.showModal();
    async function preview() {
      body.replaceChildren(element('p', '正在读取凭证…'));
      try {
        const file = await api(options, path + '/evidence/' + encodeURIComponent(id));
        if (!dialog.open || options.signal.aborted) return;
        const image = /^data:image\/(png|jpeg);base64,/.test(file.dataUrl);
        if (!image && !file.dataUrl.startsWith('data:application/pdf;base64,'))
          throw new Error('不支持该凭证类型。');
        const download = element('a', '下载凭证', 'button');
        download.href = file.dataUrl;
        download.download = file.name;
        const preview = element(image ? 'img' : 'iframe');
        preview.title = file.name;
        if (image) preview.alt = file.name;
        preview.src = file.dataUrl;
        body.replaceChildren(element('p', file.name), preview, download);
      } catch (error) {
        if (!dialog.open || options.signal.aborted) return;
        const retry = button('重试');
        retry.addEventListener('click', preview);
        body.replaceChildren(note(error.message, 'warning'), retry);
      }
    }
    preview();
  });
  return link;
}

function loadInfo(ctx, load) {
  return facts([
    ['装货版本', '第 ' + load.version + ' 版 · ' + dateTime(load.at)],
    ['车牌 / 车次', load.vehicleNo + ' / ' + load.tripNo],
    [
      '装货净重',
      tons(load.loadedKg) + ' · ' + massDifference({ load, orderedKg: ctx.order.orderedKg }),
    ],
    ['按装结算量', tons(load.settlementKg)],
    ['按装应付', yuan(load.payableFen)],
    ['装货凭证', evidenceLink(ctx, load.evidenceId, '查看装货磅单')],
    ['同意多装', load.approvedAt && dateTime(load.approvedAt)],
    ['多装补冻', Number.isSafeInteger(load.extraFrozenFen) ? yuan(load.extraFrozenFen) : null],
    ['发车后复核', load.reconfirmedAt && dateTime(load.reconfirmedAt)],
    ['复核补冻', Number.isSafeInteger(load.resumedFrozenFen) ? yuan(load.resumedFrozenFen) : null],
  ]);
}

function deliveryInfo(ctx, delivery) {
  return facts([
    ['交货版本', '第 ' + delivery.version + ' 版 · ' + dateTime(delivery.at)],
    ['对应装货', '第 ' + delivery.loadVersion + ' 版'],
    ['卸货净重', tons(delivery.unloadedKg)],
    ['卸货凭证', evidenceLink(ctx, delivery.evidenceId, '查看卸货凭证')],
    ['退回原因', delivery.returnReason],
  ]);
}

function planInfo(ctx, plan) {
  return facts([
    ['方案版本', '第 ' + plan.version + ' 版 · ' + dateTime(plan.at)],
    ['实际交付', tons(plan.deliveredKg)],
    ['协商计费量', tons(plan.billedKg)],
    ['计费依据', plan.basis],
    ['货款', yuan(plan.cargoFen)],
    ['买家额外承担', yuan(plan.buyerFeeFen)],
    ['卖家自行承担', yuan(plan.sellerFeeFen)],
    ['费用说明', plan.feeReason],
    ['买家应付合计', yuan(plan.payableFen)],
    ['协商依据', evidenceLink(ctx, plan.evidenceId, '查看方案凭证')],
    ['退回原因', plan.returnReason],
    ['方案补冻', Number.isSafeInteger(plan.extraFrozenFen) ? yuan(plan.extraFrozenFen) : null],
  ]);
}

function addHistory(panel, ctx, key, label, render) {
  const previous = ctx.order[key];
  if (previous?.length)
    panel.append(
      disclosure(
        '历史' + label + '（' + previous.length + '）',
        ...previous.map((item) => render(ctx, item)),
      ),
    );
}

function shipment(ctx) {
  const { order } = ctx;
  const panel = card('装卸与交货', 'truck');
  panel.append(loadInfo(ctx, order.load));
  addHistory(panel, ctx, 'loads', '磅单', loadInfo);
  if (order.dispatchedAt) panel.append(facts([['发车时间', dateTime(order.dispatchedAt)]]));
  if (order.delivery) {
    panel.append(deliveryInfo(ctx, order.delivery));
    addHistory(panel, ctx, 'deliveries', '交货', deliveryInfo);
  }
  if (order.buyerConfirmation?.kind === 'normal')
    panel.append(facts([['买家确认', dateTime(order.buyerConfirmedAt)]]));
  return panel;
}

function termination(ctx) {
  const panel = card('异常结算方案', 'receipt');
  panel.append(planInfo(ctx, ctx.order.termination));
  if (ctx.order.buyerConfirmation?.kind === 'termination')
    panel.append(facts([['买家确认', dateTime(ctx.order.buyerConfirmedAt)]]));
  addHistory(panel, ctx, 'terminations', '方案', planInfo);
  return panel;
}

function adjustmentInfo(ctx, item) {
  return facts([
    ['版本', '第 ' + item.version + ' 版 · ' + dateTime(item.at)],
    ['调整原因', item.reason],
    ['调整前实付', yuan(item.paidFen)],
    ['正确应付', yuan(item.correctFen)],
    ['本次差额', differenceText(item.deltaFen)],
    ['依据', evidenceLink(ctx, item.evidenceId, '查看调整凭证')],
    ['已确认', item.approvals?.map((role) => roles[role]).join('、') || '尚未确认'],
    ['退回原因', item.returnReason],
    ['生效时间', item.settledAt && dateTime(item.settledAt)],
  ]);
}

function adjustments(ctx) {
  const panel = card('结算调整单', 'receipt');
  for (const item of [...ctx.order.adjustments].reverse()) {
    const title = element('h3', item.id);
    title.append(
      element(
        'span',
        { PENDING: '待双方确认', RETURNED: '已退回', DONE: '已生效' }[item.status],
        'order-badge',
      ),
    );
    panel.append(title, adjustmentInfo(ctx, item));
    const previous = item.versions?.filter((v) => v.version !== item.version);
    if (previous?.length)
      panel.append(disclosure('调整单历史版本', ...previous.map((v) => adjustmentInfo(ctx, v))));
  }
  return panel;
}

function messages(ctx) {
  const { order } = ctx;
  const panel = card('异常与协调', 'info');
  for (const item of order.issues ?? []) {
    panel.append(
      facts([
        [item.resolvedAt ? '已解决' : '异常原因', item.reason],
        ['登记时间', dateTime(item.at)],
        ['已交付', Number.isSafeInteger(item.deliveredKg) ? tons(item.deliveredKg) : null],
        ['现场材料', evidenceLink(ctx, item.evidenceId, '查看异常凭证')],
      ]),
    );
  }
  if (order.status === 'ISSUE' && order.resumeApprovals?.length)
    panel.append(
      note(order.resumeApprovals.map((role) => roles[role]).join('、') + '已同意继续履约。'),
    );
  for (const entry of order.notes ?? [])
    panel.append(
      facts([
        [entry.role === 'ops' ? '运营意见' : roles[entry.role] + '申请协调', entry.message],
        ['记录时间', dateTime(entry.at)],
      ]),
    );
  for (const entry of order.notices ?? [])
    panel.append(
      facts([
        ['系统提醒', entry.message],
        ['提醒时间', dateTime(entry.at)],
      ]),
    );
  return panel;
}

function historyCard(order) {
  const panel = card('订单动态', 'clock');
  const events = element('ol', undefined, 'order-events');
  const cancellations = [...(order.cancellations ?? [])];
  for (const item of [...order.events].reverse()) {
    const entry = element('li');
    const title =
      item.action === 'answer-cancellation'
        ? cancellations.pop()?.agree
          ? '同意取消'
          : '不同意取消'
        : actionTitle[item.action];
    const label = (roles[item.role] || '系统') + ' · ' + (title || '更新订单');
    entry.append(element('strong', label), element('time', dateTime(item.at)));
    if (item.reason) entry.append(element('p', item.reason));
    events.append(entry);
  }
  panel.append(events);
  return panel;
}

export function renderDetail(ctx) {
  const { order } = ctx;
  const body = element('div', undefined, 'order-layout');
  const main = element('div', undefined, 'order-column');
  const side = element('div', undefined, 'order-column');
  if (order.adjustments?.length) main.append(adjustments(ctx));
  if (order.termination) main.append(termination(ctx));
  if (order.load) main.append(shipment(ctx));
  if (order.issues?.length || order.notes?.length || order.notices?.length)
    main.append(messages(ctx));
  if (main.childElementCount) {
    side.append(receipt(ctx), routeCard(ctx));
    main.append(historyCard(order));
  } else {
    main.append(routeCard(ctx));
    side.append(receipt(ctx), historyCard(order));
  }
  body.append(main, side);
  return [summary(ctx), body];
}
