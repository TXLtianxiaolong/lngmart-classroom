import { element } from '../ui.js';
import {
  CLOSE_REASON_LABELS,
  errorMessage,
  formatDateTime,
  formatDiffRate,
  formatSignedYuan,
  formatTons,
  formatYuan,
  orderStatusLabel,
  orderStatusTone,
  parseMoneyInput,
  parseTonsInput,
  settlementBasisLabel,
  tradeApi,
} from '../trading-common.js';
import {
  actionButton,
  badge,
  card,
  confirmDialog,
  emptyBlock,
  errorBlock,
  field,
  input,
  kv,
  ledgerBadge,
  loadingBlock,
  notice,
  orderBadge,
  pickupBadge,
  select,
  setNotice,
  stat,
  timeline,
  withBusy,
} from './trading-ui.js';

// Shown once after a successful ops fallback action re-reads the page.
let flash = null;

const ORDER_REFERENCE_TYPES = ['FREEZE', 'CHARGE', 'UNFREEZE'];
const CLOSABLE_STATUSES = ['PENDING_ACCEPT', 'ACCEPTED', 'IN_DELIVERY', 'PENDING_BUYER_CONFIRM'];

// ---------- Generic helpers ----------

function pick(source, ...keys) {
  if (!source || typeof source !== 'object') return undefined;
  for (const key of keys) {
    const value = source[key];
    if (value !== undefined && value !== null) return value;
  }
  return undefined;
}

function textOf(value) {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value);
    } catch {
      return '';
    }
  }
  return String(value);
}

function intValue(value) {
  return Number.isSafeInteger(value) ? value : null;
}

function toBool(value) {
  return value === true || value === 1 || value === '1' || value === 'true';
}

function entityName(value, fallback) {
  if (value && typeof value === 'object') return value.name ?? value.id ?? fallback ?? null;
  if (value !== undefined && value !== null && value !== '') return String(value);
  return fallback ?? null;
}

function kgValue(primary, tonsFallback) {
  const direct = intValue(primary);
  if (direct != null) return direct;
  if (tonsFallback == null || tonsFallback === '') return null;
  try {
    return Number(parseTonsInput(String(tonsFallback)));
  } catch {
    return null;
  }
}

function fenValue(primary, yuanFallback) {
  const direct = intValue(primary);
  if (direct != null) return direct;
  if (yuanFallback == null || yuanFallback === '') return null;
  try {
    return Number(parseMoneyInput(String(yuanFallback)));
  } catch {
    return null;
  }
}

function cell(label, value) {
  const node = element('div');
  node.append(element('span', label), element('b', value ?? '—'));
  return node;
}

function codeNode(text) {
  return element('code', text ?? '—', 'trade-code');
}

function validateReason(value, max, label = '原因') {
  const text = String(value ?? '').trim();
  if (text.length < 1) return `请填写${label}（1–${max} 字）。`;
  if (text.length > max) return `${label}不能超过 ${max} 字。`;
  return null;
}

export function opsOrderUrl(orderNo) {
  const search = new URLSearchParams({ page: 'ops-orders' });
  if (orderNo) search.set('order', orderNo);
  return '/?' + search.toString();
}

// ---------- Ops reconciliation summary (shared by ops-ledger and ops-orders) ----------

function normalizeSnapshot(raw) {
  const s = raw && typeof raw === 'object' ? raw : null;
  if (!s) return null;
  return {
    loadedTotalKg: intValue(pick(s, 'loadedTotalKg', 'loaded_total_kg')),
    unloadedTotalKg: intValue(pick(s, 'unloadedTotalKg', 'unloaded_total_kg')),
    settlementKg: intValue(pick(s, 'settlementKg', 'settlement_kg')),
    settlementFen: intValue(pick(s, 'settlementFen', 'settlement_fen')),
    orderDiffRate: pick(s, 'orderDiffRate', 'order_diff_rate') ?? null,
    overTolerance: toBool(pick(s, 'overTolerance', 'over_tolerance')),
    diffNote: textOf(pick(s, 'diffNote', 'diff_note')),
    hasSealIssue: toBool(pick(s, 'hasSealIssue', 'has_seal_issue')),
  };
}

export function normalizeOpsOrder(raw) {
  const o = raw && typeof raw === 'object' ? raw : {};
  const record = pick(o, 'returnRecord', 'return_record') ?? null;
  return {
    orderNo: textOf(pick(o, 'orderNo', 'order_no')) || '—',
    buyerName: entityName(
      pick(o, 'buyerName', 'buyer_name', 'buyer'),
      pick(o, 'buyerId', 'buyer_id'),
    ),
    sellerName: entityName(
      pick(o, 'sellerName', 'seller_name', 'seller'),
      pick(o, 'sellerId', 'seller_id'),
    ),
    status: textOf(pick(o, 'status')),
    pickupType: textOf(pick(o, 'pickupType', 'pickup_type')),
    settlementBasis: pick(o, 'settlementBasis', 'settlement_basis') ?? null,
    purchaseKg: kgValue(
      pick(o, 'purchaseKg', 'purchase_kg'),
      pick(o, 'purchaseTons', 'purchase_tons'),
    ),
    unitPriceFenPerTon: fenValue(
      pick(o, 'unitPriceFenPerTon', 'unit_price_fen_per_ton'),
      pick(o, 'unitPriceYuanPerTon', 'unit_price_yuan_per_ton'),
    ),
    estimatedFen: fenValue(
      pick(o, 'estimatedFen', 'estimated_fen'),
      pick(o, 'estimatedYuan', 'estimated_yuan'),
    ),
    latestVersion: intValue(pick(o, 'latestVersion', 'latest_version')),
    buyerConfirmedVersion: intValue(pick(o, 'buyerConfirmedVersion', 'buyer_confirmed_version')),
    loadedTotalKg: intValue(
      pick(o, 'loadedTotalKg', 'loaded_total_kg', 'totalLoadedKg', 'loadedKg', 'loaded_kg'),
    ),
    unloadedTotalKg: intValue(
      pick(
        o,
        'unloadedTotalKg',
        'unloaded_total_kg',
        'totalUnloadedKg',
        'unloadedKg',
        'unloaded_kg',
      ),
    ),
    settlementKg: intValue(pick(o, 'settlementKg', 'settlement_kg')),
    settlementFen: intValue(pick(o, 'settlementFen', 'settlement_fen')),
    orderDiffRate: pick(o, 'orderDiffRate', 'order_diff_rate', 'diffRate', 'diff_rate') ?? null,
    overTolerance: toBool(pick(o, 'overTolerance', 'over_tolerance', 'isOverTolerance')),
    hasSealIssue: toBool(pick(o, 'hasSealIssue', 'has_seal_issue')),
    diffNote: textOf(pick(o, 'diffNote', 'diff_note')),
    createdAt: pick(o, 'createdAt', 'created_at') ?? null,
    acceptedAt: pick(o, 'acceptedAt', 'accepted_at') ?? null,
    startedAt: pick(o, 'startedAt', 'started_at') ?? null,
    submittedAt: pick(o, 'submittedAt', 'submitted_at') ?? null,
    buyerConfirmedAt: pick(o, 'buyerConfirmedAt', 'buyer_confirmed_at') ?? null,
    completedAt: pick(o, 'completedAt', 'completed_at') ?? null,
    completedByRole: pick(o, 'completedByRole', 'completed_by_role') ?? null,
    completeReason: textOf(pick(o, 'completeReason', 'complete_reason')),
    closedAt: pick(o, 'closedAt', 'closed_at') ?? null,
    closeReason: pick(o, 'closeReason', 'close_reason') ?? null,
    closeReasonText: textOf(pick(o, 'closeReasonText', 'close_reason_text', 'closeReasonDetail')),
    updatedAt: pick(o, 'updatedAt', 'updated_at') ?? null,
    returnUsed: toBool(pick(o, 'returnUsed', 'return_used')),
    returnRecord:
      record && typeof record === 'object'
        ? {
            reason: textOf(pick(record, 'reason')),
            versionNumber: intValue(pick(record, 'versionNumber', 'version_number', 'version')),
            createdAt: pick(record, 'createdAt', 'created_at', 'returnedAt', 'returned_at') ?? null,
            snapshot: normalizeSnapshot(pick(record, 'snapshot', 'snapshotJson', 'snapshot_json')),
          }
        : null,
  };
}

export function multiplyKgPrice(kg, priceFenPerTon) {
  if (
    !Number.isSafeInteger(kg) ||
    !Number.isSafeInteger(priceFenPerTon) ||
    kg < 0 ||
    priceFenPerTon < 0
  ) {
    return null;
  }
  const value = (BigInt(kg) * BigInt(priceFenPerTon) + 500n) / 1000n;
  return value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : null;
}

export function recomputeSettlement(order) {
  if (order.settlementKg == null) {
    return {
      status: 'empty',
      expectedFen: null,
      text: '该订单尚未生成交割版本，暂无结算量可复算。',
    };
  }
  if (order.unitPriceFenPerTon == null) {
    return { status: 'unknown', expectedFen: null, text: '暂无法复算：缺少订单单价。' };
  }
  const expectedFen = multiplyKgPrice(order.settlementKg, order.unitPriceFenPerTon);
  if (expectedFen == null) {
    return { status: 'unknown', expectedFen: null, text: '暂无法复算：金额超出可处理范围。' };
  }
  const base = `复算：结算量 ${formatTons(order.settlementKg)} 吨 × 订单单价 ${formatYuan(order.unitPriceFenPerTon)} 元/吨 = ${formatYuan(expectedFen)} 元（四舍五入到分）`;
  if (order.settlementFen == null) {
    return { status: 'unknown', expectedFen, text: base + '；服务端未返回结算金额。' };
  }
  if (expectedFen === order.settlementFen) {
    return { status: 'ok', expectedFen, text: base + `，与服务端结算金额一致，复算一致。` };
  }
  return {
    status: 'mismatch',
    expectedFen,
    text:
      base +
      `；服务端结算金额为 ${formatYuan(order.settlementFen)} 元，与服务端结算金额不一致，请核对。`,
  };
}

function recomputeNode(order) {
  const result = recomputeSettlement(order);
  if (result.status === 'empty') return element('p', result.text, 'trade-small');
  return notice(
    result.status === 'ok' ? 'success' : result.status === 'mismatch' ? 'error' : 'warn',
    result.text,
  );
}

function buildOpsTimeline(order) {
  const items = [];
  const add = (label, time, desc = '', state = 'done') => {
    if (time) items.push({ label, time, desc, state });
  };
  add('下单', order.createdAt);
  add('卖家接单', order.acceptedAt);
  add('开始履约', order.startedAt);
  add(
    '提交交割资料',
    order.submittedAt,
    order.latestVersion ? `交割版本 v${order.latestVersion}` : '',
  );
  if (order.returnRecord?.createdAt) {
    items.push({
      label: '买家退回',
      time: order.returnRecord.createdAt,
      desc:
        `原因：${order.returnRecord.reason || '—'}` +
        (order.returnRecord.versionNumber
          ? `；被退回版本 v${order.returnRecord.versionNumber}`
          : ''),
      state: 'alert',
    });
  }
  add(
    '买家确认收货',
    order.buyerConfirmedAt,
    order.buyerConfirmedVersion ? `确认版本 v${order.buyerConfirmedVersion}` : '',
  );
  if (order.completedAt) {
    items.push({
      label: order.completedByRole === 'OPS' ? '运营代最终确认' : '卖家最终确认',
      time: order.completedAt,
      desc: order.completeReason ? `代确认原因：${order.completeReason}` : '',
      state: 'current',
    });
  }
  if (order.closedAt) {
    items.push({
      label: '订单关闭（' + (CLOSE_REASON_LABELS[order.closeReason] ?? '已关闭') + '）',
      time: order.closedAt,
      desc: order.closeReasonText || '',
      state: 'alert',
    });
  }
  return items;
}

// Reusable reconciliation blocks: core fields, settlement recompute, timeline, return/close records.
// Never renders delivery address, plate/driver/phone, photos or ticket lines.
export function reconciliationSummaryNodes(order) {
  const nodes = [];
  const isDelivery = order.pickupType === 'DELIVERY';
  const hasSettlement = order.settlementFen != null || order.settlementKg != null;
  const rows = [
    ['订单号', codeNode(order.orderNo)],
    [
      '订单状态',
      badge(orderStatusLabel(order.status, order.closeReason), orderStatusTone(order.status)),
    ],
    ['提货方式', pickupBadge(order.pickupType)],
    ['买家企业', order.buyerName ?? '—'],
    ['卖家', order.sellerName ?? '—'],
    ['结算方式', settlementBasisLabel(order.settlementBasis)],
    ['采购吨数', order.purchaseKg != null ? formatTons(order.purchaseKg) + ' 吨' : '—'],
    [
      '订单单价',
      order.unitPriceFenPerTon != null ? formatYuan(order.unitPriceFenPerTon) + ' 元/吨' : '—',
    ],
    ['预计货款', order.estimatedFen != null ? formatYuan(order.estimatedFen) + ' 元' : '—', 'num'],
    ['最新交割版本', order.latestVersion ? 'v' + order.latestVersion : '未提交'],
    ['买家确认版本', order.buyerConfirmedVersion ? 'v' + order.buyerConfirmedVersion : '未确认'],
    ['汇总装货量', order.loadedTotalKg != null ? formatTons(order.loadedTotalKg) + ' 吨' : '—'],
    [
      '汇总卸货量',
      order.unloadedTotalKg != null
        ? formatTons(order.unloadedTotalKg) + ' 吨'
        : isDelivery
          ? '—'
          : '不适用（自提）',
    ],
    ['结算量', order.settlementKg != null ? formatTons(order.settlementKg) + ' 吨' : '—'],
    [
      '结算金额',
      order.settlementFen != null ? formatYuan(order.settlementFen) + ' 元' : '—',
      'num',
    ],
  ];
  if (isDelivery) {
    rows.push([
      '整单差异率',
      order.orderDiffRate != null ? formatDiffRate(order.orderDiffRate) : '—',
    ]);
    rows.push([
      '是否超差',
      hasSettlement
        ? order.overTolerance
          ? badge('超差', 'danger')
          : badge('未超差', 'success')
        : '—',
    ]);
    rows.push(['差异说明', order.diffNote || '—']);
    rows.push([
      '铅封异常',
      hasSettlement ? (order.hasSealIssue ? badge('存在铅封异常', 'danger') : '无') : '—',
    ]);
  } else {
    rows.push(['差异判定', '自提不判定差异']);
  }
  nodes.push(kv(rows));
  nodes.push(recomputeNode(order));

  const events = buildOpsTimeline(order);
  nodes.push(element('p', '节点时间', 'trade-subheading'));
  nodes.push(timeline(events, { emptyText: '暂无节点时间记录。' }));

  if (order.returnRecord) {
    nodes.push(element('p', '退回记录（每单仅可退回一次）', 'trade-subheading'));
    const returnRows = [
      ['退回原因', order.returnRecord.reason || '—'],
      ['退回时间', formatDateTime(order.returnRecord.createdAt)],
      [
        '被退回版本',
        order.returnRecord.versionNumber ? 'v' + order.returnRecord.versionNumber : '—',
      ],
    ];
    const snapshot = order.returnRecord.snapshot;
    if (
      snapshot &&
      (snapshot.loadedTotalKg != null ||
        snapshot.unloadedTotalKg != null ||
        snapshot.settlementKg != null ||
        snapshot.settlementFen != null)
    ) {
      const parts = [];
      if (snapshot.loadedTotalKg != null)
        parts.push(`汇总装货 ${formatTons(snapshot.loadedTotalKg)} 吨`);
      if (snapshot.unloadedTotalKg != null) {
        parts.push(`汇总卸货 ${formatTons(snapshot.unloadedTotalKg)} 吨`);
      }
      if (snapshot.settlementKg != null)
        parts.push(`结算量 ${formatTons(snapshot.settlementKg)} 吨`);
      if (snapshot.settlementFen != null)
        parts.push(`结算金额 ${formatYuan(snapshot.settlementFen)} 元`);
      returnRows.push([
        '被退回版本汇总',
        parts.join('，') + (snapshot.overTolerance ? '（超差）' : ''),
      ]);
    }
    nodes.push(kv(returnRows));
  }

  if (order.status === 'CLOSED' || order.closedAt || order.closeReason) {
    nodes.push(element('p', '关闭记录', 'trade-subheading'));
    const isOpsClose = order.closeReason === 'OPS_CLOSE';
    nodes.push(
      kv([
        ['关闭原因', orderStatusLabel('CLOSED', order.closeReason)],
        ['关闭时间', formatDateTime(order.closedAt)],
        [
          isOpsClose ? '运营关闭原因' : '关闭说明',
          order.closeReasonText ||
            (order.closeReason === 'ACCEPT_TIMEOUT' ? '接单超时自动关闭' : '—'),
        ],
      ]),
    );
  }

  if (order.completedByRole === 'OPS' || order.completeReason) {
    nodes.push(
      kv([
        ['完成方式', order.completedByRole === 'OPS' ? '运营代最终确认' : '卖家最终确认'],
        ['代最终确认原因', order.completeReason || '—'],
      ]),
    );
  }
  return nodes;
}

// ---------- Shared entry / account cards ----------

export function entryImpactText(entry) {
  const total = pick(entry, 'totalDeltaFen', 'total_delta_fen');
  const reserved = pick(entry, 'reservedDeltaFen', 'reserved_delta_fen');
  const parts = [];
  if (Number.isSafeInteger(total) && total !== 0) {
    parts.push('总余额 ' + formatSignedYuan(total) + ' 元');
  }
  if (Number.isSafeInteger(reserved) && reserved !== 0) {
    parts.push('冻结金额 ' + formatSignedYuan(reserved) + ' 元');
  }
  if (parts.length) return parts.join('；');
  const amountFen = pick(entry, 'amountFen', 'amount_fen');
  const amount = Number.isSafeInteger(amountFen) ? formatYuan(amountFen) + ' 元' : '—';
  switch (pick(entry, 'type')) {
    case 'DEPOSIT':
      return '总余额 +' + amount;
    case 'REVERSAL':
      return '总余额 −' + amount;
    case 'FREEZE':
      return '冻结金额 +' + amount + '（可用余额相应减少）';
    case 'UNFREEZE':
      return '冻结金额 −' + amount + '（可用余额相应恢复）';
    case 'CHARGE':
      return '扣款 ' + amount + ' 并解冻本单预计货款';
    default:
      return '发生额 ' + amount;
  }
}

const OPERATOR_ROLE_LABELS = {
  OPS: '运营',
  SELLER: '卖家',
  BUYER: '买家',
  SYSTEM: '系统',
  ops: '运营',
  seller: '卖家',
  buyer: '买家',
  system: '系统',
};

function operatorText(entry) {
  const role = pick(entry, 'operatorRole', 'operator_role');
  const id = pick(entry, 'operatorId', 'operator_id');
  const name = pick(entry, 'operatorName', 'operator_name') || id;
  const roleText = OPERATOR_ROLE_LABELS[role] ?? (role ? String(role) : '');
  if (roleText && name) return `${roleText}（${name}）`;
  return roleText || (name ? String(name) : '—');
}

export function ledgerEntryCard(entry, { onOpenOrder } = {}) {
  const type = pick(entry, 'type');
  const reference = textOf(pick(entry, 'reference', 'referenceNo', 'reference_no'));
  const orderNo = pick(entry, 'orderNo', 'order_no');
  const isOrderRef = Boolean(orderNo) || ORDER_REFERENCE_TYPES.includes(type);
  const amountFen = pick(entry, 'amountFen', 'amount_fen');
  const node = element('article', undefined, 'trade-row-card');
  const head = element('header', undefined, 'trade-row-head');
  const title = element('div', undefined, 'trade-row-title');
  title.append(ledgerBadge(type));
  const targetOrder = orderNo || (isOrderRef ? reference : '');
  if (onOpenOrder && targetOrder) {
    const link = element('button', '订单 ' + targetOrder, 'trade-link-button');
    link.type = 'button';
    link.title = '查看该订单对账摘要';
    link.addEventListener('click', () => onOpenOrder(String(targetOrder)));
    title.append(link);
  } else if (reference) {
    title.append(element('code', reference, 'trade-code'));
  }
  const orderStatus = pick(entry, 'orderStatus', 'order_status');
  if (orderStatus) {
    title.append(
      badge(orderStatusLabel(orderStatus), orderStatusTone(orderStatus), { plain: true }),
    );
  }
  const amountNode = element('strong', formatYuan(amountFen) + ' 元');
  amountNode.style.fontVariantNumeric = 'tabular-nums';
  head.append(title, amountNode);
  node.append(head);

  const grid = element('div', undefined, 'trade-row-grid');
  grid.append(
    cell('发生时间', formatDateTime(pick(entry, 'createdAt', 'created_at'))),
    cell(
      '买家企业',
      pick(entry, 'buyerName', 'buyer_name') || pick(entry, 'buyerId', 'buyer_id') || '—',
    ),
    cell('关联单号', reference || '—'),
    cell('金额（元）', Number.isSafeInteger(amountFen) ? formatYuan(amountFen) : '—'),
    cell('资金影响', entryImpactText(entry)),
    cell('操作人', operatorText(entry)),
    cell('流水号', pick(entry, 'entryNo', 'entry_no') || '—'),
  );
  node.append(grid);
  const note = textOf(pick(entry, 'note'));
  const reason = textOf(pick(entry, 'reason'));
  if (note) node.append(element('p', '说明：' + note, 'trade-note'));
  if (reason && reason !== note) node.append(element('p', '原因：' + reason, 'trade-note'));
  return node;
}

export function ledgerEntriesNode(entries, options = {}) {
  const {
    onOpenOrder,
    emptyTitle = '暂无资金流水',
    emptyDescription = '当前没有可展示的流水记录。',
  } = options;
  if (!Array.isArray(entries) || !entries.length) {
    return emptyBlock(emptyTitle, emptyDescription);
  }
  const list = element('div', undefined, 'trade-list');
  for (const entry of entries) list.append(ledgerEntryCard(entry, { onOpenOrder }));
  return list;
}

export function accountSummaryNode(account) {
  if (!account || typeof account !== 'object') {
    return element('p', '未找到该买家的资金账户信息。', 'trade-small');
  }
  const wrap = element('div', undefined, 'trade-stack-sm');
  const head = element('div', undefined, 'trade-row-head');
  head.append(
    element('strong', account.buyerName || account.buyerId || '买家账户'),
    badge(
      account.status === 'ACTIVE' ? '账户正常' : '账户状态待核对',
      account.status === 'ACTIVE' ? 'success' : 'muted',
    ),
  );
  wrap.append(head);
  const stats = element('div', undefined, 'trade-stats');
  stats.append(
    stat({
      label: '总余额（元）',
      value: formatYuan(pick(account, 'totalFen', 'total_fen')),
    }),
    stat({
      label: '冻结金额（元）',
      value: formatYuan(pick(account, 'reservedFen', 'reserved_fen')),
    }),
    stat({
      label: '可用余额（元）',
      value: formatYuan(pick(account, 'availableFen', 'available_fen')),
      accent: true,
      hint: '可用余额 = 总余额 − 冻结金额',
    }),
  );
  wrap.append(stats);
  return wrap;
}

export async function fetchOpsOrderDetail(orderNo, { signal } = {}) {
  const payload = await tradeApi('ops', '/api/ops/orders/' + encodeURIComponent(orderNo), {
    signal,
  });
  const rawOrder = payload?.order ?? payload ?? {};
  return {
    order: normalizeOpsOrder(rawOrder),
    account: payload?.account ?? null,
    entries: Array.isArray(payload?.entries) ? payload.entries : [],
  };
}

// ---------- Ops fallback actions ----------

function opsActionNodes(order, { signal, reload }) {
  const status = order.status;
  const orderNo = order.orderNo;

  if (CLOSABLE_STATUSES.includes(status)) {
    const feedback = notice('info', '');
    feedback.hidden = true;
    const c = card({
      title: '运营兜底操作',
      subtitle:
        '强制关闭将把订单置为「已关闭（运营关闭）」，解冻买家冻结金额并释放报价占用，不扣款、不结算，关闭后不可恢复。',
      icon: 'shield',
    });
    c.body.append(
      notice(
        'warn',
        `当前状态「${orderStatusLabel(status)}」可强制关闭；操作须填写原因（1–300 字）并二次确认。`,
      ),
    );
    const closeButton = actionButton('强制关闭订单', { kind: 'danger-button' });
    closeButton.addEventListener('click', async () => {
      const frozenText =
        order.estimatedFen != null ? formatYuan(order.estimatedFen) + ' 元' : '本单预计货款';
      const tonsText =
        order.purchaseKg != null ? formatTons(order.purchaseKg) + ' 吨' : '本单采购吨数';
      const values = await confirmDialog({
        title: `强制关闭订单 ${orderNo}`,
        description: `订单将置为「已关闭（运营关闭）」：解冻买家冻结金额 ${frozenText}、释放报价占用 ${tonsText}，不扣款、不结算；关闭后不可恢复。买家与卖家后续动作均会被拒绝。`,
        confirmLabel: '确认强制关闭',
        danger: true,
        fields: [
          {
            name: 'reason',
            type: 'textarea',
            label: '关闭原因（必填，1–300 字）',
            placeholder: '请说明强制关闭的原因',
            rows: 3,
            maxlength: 300,
          },
        ],
        validate: (values) => validateReason(values.reason, 300, '关闭原因'),
      });
      if (!values) return;
      await withBusy(
        closeButton,
        async () => {
          try {
            await tradeApi('ops', `/api/ops/orders/${encodeURIComponent(orderNo)}/close`, {
              method: 'POST',
              body: { reason: values.reason.trim() },
              signal,
            });
            flash = {
              kind: 'success',
              message: `订单 ${orderNo} 已强制关闭（运营关闭），已解冻买家冻结金额并释放报价占用。`,
            };
            reload();
          } catch (error) {
            if (error?.name === 'AbortError') return;
            setNotice(feedback, 'error', errorMessage(error));
            feedback.scrollIntoView?.({ block: 'nearest' });
          }
        },
        '正在关闭订单…',
      );
    });
    const actions = element('div', undefined, 'trade-actions');
    actions.append(closeButton);
    c.body.append(actions, feedback);
    return [c.node];
  }

  if (status === 'PENDING_SELLER_CONFIRM') {
    const feedback = notice('info', '');
    feedback.hidden = true;
    const settlementFen = order.settlementFen;
    const frozenFen = order.estimatedFen;
    const refundFen =
      Number.isSafeInteger(settlementFen) && Number.isSafeInteger(frozenFen)
        ? frozenFen - settlementFen
        : null;
    const c = card({
      title: '运营兜底操作',
      subtitle:
        '买家企业已确认收货，订单处于「待卖家确认」，不可强制关闭；如卖家未及时最终确认，可由运营填写原因后代最终确认。',
      icon: 'shield',
    });
    c.body.append(
      kv([
        ['买家确认版本', order.buyerConfirmedVersion ? 'v' + order.buyerConfirmedVersion : '—'],
        ['最新交割版本', order.latestVersion ? 'v' + order.latestVersion : '—'],
        ['结算量', order.settlementKg != null ? formatTons(order.settlementKg) + ' 吨' : '—'],
        [
          '订单单价',
          order.unitPriceFenPerTon != null ? formatYuan(order.unitPriceFenPerTon) + ' 元/吨' : '—',
        ],
        ['结算金额', settlementFen != null ? formatYuan(settlementFen) + ' 元' : '—'],
        ['冻结金额（本单预计货款）', frozenFen != null ? formatYuan(frozenFen) + ' 元' : '—'],
        ['预计退回可用余额差额', refundFen != null ? formatYuan(refundFen) + ' 元' : '—'],
      ]),
    );
    c.body.append(
      notice(
        'info',
        '代最终确认将按最新交割版本的结算金额扣款、解冻本单冻结金额并结清报价占用；须填写原因（1–300 字）并二次确认，成功后订单变为已完成且不可撤销。',
      ),
    );
    const confirmButton = actionButton('代最终确认', { kind: 'primary' });
    confirmButton.addEventListener('click', async () => {
      const settlementText = settlementFen != null ? formatYuan(settlementFen) + ' 元' : '—';
      const frozenText = frozenFen != null ? formatYuan(frozenFen) + ' 元' : '—';
      const values = await confirmDialog({
        title: `代最终确认订单 ${orderNo}`,
        description:
          `将以运营身份代卖家最终确认：买家确认版本 ${order.buyerConfirmedVersion ? 'v' + order.buyerConfirmedVersion : '—'}，最新交割版本 ${order.latestVersion ? 'v' + order.latestVersion : '—'}，结算量 ${order.settlementKg != null ? formatTons(order.settlementKg) + ' 吨' : '—'}，订单单价 ${order.unitPriceFenPerTon != null ? formatYuan(order.unitPriceFenPerTon) + ' 元/吨' : '—'}；结算金额 ${settlementText}，冻结金额 ${frozenText}。` +
          '确认后将按结算金额扣款并解冻本单冻结金额，订单变为已完成，不可撤销。',
        confirmLabel: '确认代最终确认',
        danger: true,
        fields: [
          {
            name: 'reason',
            type: 'textarea',
            label: '代最终确认原因（必填，1–300 字）',
            placeholder: '如：卖家超时未最终确认，运营核实后兜底',
            rows: 3,
            maxlength: 300,
          },
        ],
        validate: (values) => validateReason(values.reason, 300, '代最终确认原因'),
      });
      if (!values) return;
      await withBusy(
        confirmButton,
        async () => {
          try {
            await tradeApi('ops', `/api/ops/orders/${encodeURIComponent(orderNo)}/proxy-confirm`, {
              method: 'POST',
              body: { reason: values.reason.trim() },
              signal,
            });
            flash = {
              kind: 'success',
              message: `订单 ${orderNo} 已由运营代最终确认完成，并按结算金额扣款、解冻本单冻结金额。`,
            };
            reload();
          } catch (error) {
            if (error?.name === 'AbortError') return;
            setNotice(feedback, 'error', errorMessage(error));
            feedback.scrollIntoView?.({ block: 'nearest' });
          }
        },
        '正在代最终确认…',
      );
    });
    const actions = element('div', undefined, 'trade-actions');
    actions.append(confirmButton);
    c.body.append(actions, feedback);
    return [c.node];
  }

  if (status === 'COMPLETED') {
    const c = card({
      title: '运营兜底操作',
      subtitle: '订单已完成，无需兜底操作。',
      icon: 'shield',
    });
    c.body.append(
      notice(
        'success',
        `订单已完成（${order.completedByRole === 'OPS' ? '运营代最终确认' : '卖家最终确认'}）${order.completeReason ? '，代确认原因：' + order.completeReason : ''}。已完成订单不可强制关闭或再次确认。`,
      ),
    );
    return [c.node];
  }

  if (status === 'CLOSED') {
    const c = card({
      title: '运营兜底操作',
      subtitle: '订单已关闭，无需兜底操作。',
      icon: 'shield',
    });
    c.body.append(
      notice(
        'info',
        `订单已关闭：${orderStatusLabel('CLOSED', order.closeReason)}${order.closeReasonText ? '，原因说明：' + order.closeReasonText : ''}。已关闭订单不可恢复，也不可再次关闭或代最终确认。`,
      ),
    );
    return [c.node];
  }

  const c = card({ title: '运营兜底操作', icon: 'shield' });
  c.body.append(notice('warn', '订单状态待核对，暂不提供兜底操作；请刷新后重试。'));
  return [c.node];
}

function buildOpsDetail(detail, env) {
  const { order, account, entries } = detail;
  const blocks = [];

  const summary = card({
    title: '订单对账摘要',
    subtitle: `订单 ${order.orderNo} · 仅展示对账所需字段，不含收货地址、人车信息、照片与逐条凭证。`,
    icon: 'order',
    actions: [orderBadge(order), pickupBadge(order.pickupType)],
  });
  summary.body.append(...reconciliationSummaryNodes(order));
  blocks.push(summary.node);

  blocks.push(...opsActionNodes(order, env));

  const balance = card({
    title: '买家账户余额',
    subtitle: '账户余额来自服务端实时读取，可用余额 = 总余额 − 冻结金额。',
    icon: 'wallet',
  });
  balance.body.append(accountSummaryNode(account));
  blocks.push(balance.node);

  const ledger = card({
    title: '该订单资金流水',
    subtitle: '按订单号查询到的冻结、扣款或解冻流水；流水只追加，不可修改或删除。',
    icon: 'receipt',
  });
  ledger.body.append(
    ledgerEntriesNode(entries, {
      emptyTitle: '该订单暂无资金流水',
      emptyDescription: '未查询到与该订单关联的冻结、扣款或解冻流水。',
    }),
  );
  blocks.push(ledger.node);

  return blocks;
}

function renderOpsOrderDetail({ root, orderNo, signal, reload }) {
  const top = element('div', undefined, 'trade-actions');
  const back = element('a', '返回订单列表', 'button');
  back.href = '/?page=ops-orders';
  const refreshButton = actionButton('刷新订单', { iconName: 'refresh', onClick: () => reload() });
  top.append(back, refreshButton);
  root.append(top);
  const host = element('div', undefined, 'trade-stack');
  root.append(host);
  let seq = 0;

  async function load() {
    const current = ++seq;
    host.replaceChildren(loadingBlock('正在读取订单对账摘要…'));
    try {
      const detail = await fetchOpsOrderDetail(orderNo, { signal });
      if (signal?.aborted || current !== seq) return;
      host.replaceChildren(...buildOpsDetail(detail, { signal, reload }));
    } catch (error) {
      if (error?.name === 'AbortError' || signal?.aborted || current !== seq) return;
      if (error?.status === 404) {
        const empty = emptyBlock(
          '未找到该订单',
          `未查询到订单 ${orderNo} 的对账摘要，请核对订单号后重试或返回订单列表。`,
        );
        empty.append(actionButton('重试', { iconName: 'refresh', onClick: load }));
        host.replaceChildren(empty);
      } else {
        host.replaceChildren(errorBlock(error, load));
      }
    }
  }
  load();
}

// ---------- Ops order list ----------

function opsOrderListStats(orders) {
  const count = (...statuses) => orders.filter((order) => statuses.includes(order.status)).length;
  const open = count(
    'PENDING_ACCEPT',
    'ACCEPTED',
    'IN_DELIVERY',
    'PENDING_BUYER_CONFIRM',
    'PENDING_SELLER_CONFIRM',
  );
  return [
    stat({
      label: '未完结',
      value: String(open),
      hint: '待接单、已接单、履约中、待确认',
      accent: open > 0,
    }),
    stat({ label: '待接单', value: String(count('PENDING_ACCEPT')), hint: '等待卖家接单' }),
    stat({
      label: '履约中',
      value: String(count('ACCEPTED', 'IN_DELIVERY')),
      hint: '已接单 + 履约中',
    }),
    stat({
      label: '待确认',
      value: String(count('PENDING_BUYER_CONFIRM', 'PENDING_SELLER_CONFIRM')),
      hint: '待买家确认 + 待卖家确认',
    }),
    stat({ label: '已完成', value: String(count('COMPLETED')), hint: '已结算扣款' }),
    stat({ label: '已关闭', value: String(count('CLOSED')), hint: '接单超时或运营关闭' }),
  ];
}

function opsOrderListCard(order) {
  const href = opsOrderUrl(order.orderNo);
  const node = element('article', undefined, 'trade-row-card link-card');
  const head = element('header', undefined, 'trade-row-head');
  const title = element('div', undefined, 'trade-row-title');
  const link = element('a', order.orderNo, 'text-link');
  link.href = href;
  link.setAttribute('aria-label', '查看订单 ' + order.orderNo + ' 对账摘要');
  title.append(link, orderBadge(order), pickupBadge(order.pickupType));
  head.append(title, element('span', '查看对账摘要 →', 'trade-small'));
  node.append(head);
  node.append(
    element(
      'p',
      `买家企业：${order.buyerName ?? '—'} · 卖家：${order.sellerName ?? '—'}`,
      'trade-small',
    ),
  );
  const grid = element('div', undefined, 'trade-row-grid');
  grid.append(
    cell('采购吨数', order.purchaseKg != null ? formatTons(order.purchaseKg) + ' 吨' : '—'),
    cell(
      '订单单价',
      order.unitPriceFenPerTon != null ? formatYuan(order.unitPriceFenPerTon) + ' 元/吨' : '—',
    ),
    cell('预计货款', order.estimatedFen != null ? formatYuan(order.estimatedFen) + ' 元' : '—'),
    cell('最新版本', order.latestVersion ? 'v' + order.latestVersion : '未提交'),
  );
  if (order.settlementKg != null) {
    grid.append(cell('结算量', formatTons(order.settlementKg) + ' 吨'));
  }
  if (order.settlementFen != null) {
    grid.append(cell('结算金额', formatYuan(order.settlementFen) + ' 元'));
  }
  grid.append(cell('更新时间', formatDateTime(order.updatedAt)));
  node.append(grid);
  node.addEventListener('click', (event) => {
    if (event.target.closest?.('a, button')) return;
    if (window.getSelection?.()?.toString()) return;
    location.href = href;
  });
  return node;
}

function buildOpsListView(orders, { filters }) {
  const stats = element('div', undefined, 'trade-stats');
  stats.append(...opsOrderListStats(orders));

  const c = card({
    title: '订单列表',
    subtitle: `展示全部订单及对账摘要字段，共 ${orders.length} 条；仅展示订单号、买卖双方、金额、版本与状态等对账所需信息。`,
    icon: 'order',
  });

  const statusOptions = [
    { label: '全部状态', value: '' },
    { label: '待接单', value: 'PENDING_ACCEPT' },
    { label: '已接单', value: 'ACCEPTED' },
    { label: '履约中', value: 'IN_DELIVERY' },
    { label: '待买家确认', value: 'PENDING_BUYER_CONFIRM' },
    { label: '待卖家确认', value: 'PENDING_SELLER_CONFIRM' },
    { label: '已完成', value: 'COMPLETED' },
    { label: '已关闭', value: 'CLOSED' },
  ];
  const statusSelect = select({ name: 'status', options: statusOptions, value: filters.status });
  const pickupSelect = select({
    name: 'pickupType',
    options: [
      { label: '全部提货方式', value: '' },
      { label: '配送', value: 'DELIVERY' },
      { label: '自提', value: 'SELF_PICKUP' },
    ],
    value: filters.pickupType,
  });
  const keywordInput = input({
    name: 'keyword',
    type: 'search',
    placeholder: '搜索订单号 / 买家 / 卖家',
    value: filters.keyword,
    maxlength: 64,
  });
  const resetButton = actionButton('重置');
  const keywordField = field('关键字', keywordInput);
  keywordField.style.flex = '2 1 240px';
  const filterBar = element('form', undefined, 'trade-filters');
  filterBar.setAttribute('role', 'search');
  filterBar.append(
    field('订单状态', statusSelect),
    field('提货方式', pickupSelect),
    keywordField,
    resetButton,
  );
  c.body.append(filterBar);

  const countLine = element('p', undefined, 'trade-small');
  const emptyHost = element('div');
  const listHost = element('div', undefined, 'trade-list');
  c.body.append(countLine, emptyHost, listHost);

  function resetAll() {
    statusSelect.value = '';
    pickupSelect.value = '';
    keywordInput.value = '';
    filters.status = '';
    filters.pickupType = '';
    filters.keyword = '';
    apply();
  }

  function apply() {
    filters.status = statusSelect.value;
    filters.pickupType = pickupSelect.value;
    filters.keyword = keywordInput.value.trim();
    const keyword = filters.keyword.toLowerCase();
    const matches = orders.filter((order) => {
      if (filters.status && order.status !== filters.status) return false;
      if (filters.pickupType && order.pickupType !== filters.pickupType) return false;
      if (!keyword) return true;
      const haystack = [order.orderNo, order.buyerName, order.sellerName]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return haystack.includes(keyword);
    });
    const filtered = Boolean(filters.status || filters.pickupType || keyword);
    countLine.textContent = filtered
      ? `筛选结果 ${matches.length} 条（全部 ${orders.length} 条）`
      : `共 ${orders.length} 条`;
    if (!matches.length) {
      listHost.replaceChildren();
      if (!orders.length) {
        emptyHost.replaceChildren(
          emptyBlock('暂无订单', '买家企业下单后，订单会出现在这里供运营查看与兜底。'),
        );
      } else {
        const empty = emptyBlock(
          '没有符合筛选条件的订单',
          '请调整订单状态、提货方式或关键字后重试。',
        );
        empty.append(actionButton('重置筛选', { onClick: resetAll }));
        emptyHost.replaceChildren(empty);
      }
      return;
    }
    emptyHost.replaceChildren();
    listHost.replaceChildren(...matches.map((order) => opsOrderListCard(order)));
  }

  filterBar.addEventListener('submit', (event) => {
    event.preventDefault();
    apply();
  });
  statusSelect.addEventListener('change', apply);
  pickupSelect.addEventListener('change', apply);
  keywordInput.addEventListener('input', apply);
  resetButton.addEventListener('click', resetAll);
  apply();
  return [stats, c.node];
}

function renderOpsOrderList({ root, signal }) {
  const filters = { status: '', pickupType: '', keyword: '' };
  const host = element('div', undefined, 'trade-stack');
  root.append(host);

  async function load() {
    host.replaceChildren(loadingBlock('正在读取订单列表…'));
    try {
      const payload = await tradeApi('ops', '/api/ops/orders', { signal });
      if (signal?.aborted) return;
      const rawOrders = Array.isArray(payload) ? payload : (payload?.orders ?? []);
      const orders = rawOrders.map((item) => normalizeOpsOrder(item));
      host.replaceChildren(...buildOpsListView(orders, { filters }));
    } catch (error) {
      if (error?.name === 'AbortError' || signal?.aborted) return;
      host.replaceChildren(errorBlock(error, load));
    }
  }
  load();
}

export function showOpsOrders(_data, options, _record, context = {}) {
  const reload = context?.reload ?? (() => location.reload());
  const signal = options?.signal;
  const flashMessage = flash;
  flash = null;
  const root = element('div', undefined, 'trade-stack');
  if (flashMessage) root.prepend(notice(flashMessage.kind, flashMessage.message));
  const orderNo = new URLSearchParams(location.search).get('order') || '';
  if (orderNo) renderOpsOrderDetail({ root, orderNo, signal, reload });
  else renderOpsOrderList({ root, signal });
  return [root];
}
