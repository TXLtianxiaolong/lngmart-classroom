import { beijingDay, currentContracts, plannedTons } from '../bootstrap.js';

const wholeYuan = new Intl.NumberFormat('zh-CN');
const COMPARE_ALL_PATTERN = /所有|全部|对比|各站|比较/;
const ATTACHMENT_NOTICE =
  '当前为本地预设解析（未调用外部视觉 API），已结合当前真实有效报价与账户余额生成比价与备款建议。';

const BUYER_STATUS_LABELS = {
  APPROVED: '已审核',
  PENDING: '待审核',
  PENDING_REVIEW: '待审核',
  REJECTED: '审核未通过',
  SUSPENDED: '已停用',
  INACTIVE: '未启用',
};

const CONTRACT_STATUS_LABELS = {
  ACTIVE: '生效中',
  EXPIRED: '已过期',
  SUSPENDED: '已暂停',
  DISABLED: '已停用',
  INVALID: '待核对',
};

const ACCOUNT_STATUS_LABELS = {
  ACTIVE: '正常',
  SUSPENDED: '已停用',
  INACTIVE: '未启用',
};

const ORDER_STATUS_LABELS = {
  PENDING_ACCEPTANCE: '待接单',
  ACCEPTED: '已接单',
  IN_FULFILLMENT: '履约中',
  PENDING_BUYER_CONFIRM: '待买家确认',
  PENDING_SELLER_CONFIRM: '待卖家确认',
  COMPLETED: '已完成',
  CANCELLED: '已取消',
};

function formatYuan(fen) {
  const cents = BigInt(fen);
  const absolute = cents < 0n ? -cents : cents;
  const fraction = String(absolute % 100n).padStart(2, '0');
  return (cents < 0n ? '-' : '') + wholeYuan.format(absolute / 100n) + '.' + fraction;
}

function buyerStatusLabel(status) {
  return Object.hasOwn(BUYER_STATUS_LABELS, status) ? BUYER_STATUS_LABELS[status] : '状态待核对';
}

function contractStatusLabel(status) {
  return Object.hasOwn(CONTRACT_STATUS_LABELS, status)
    ? CONTRACT_STATUS_LABELS[status]
    : '状态待核对';
}

function accountStatusLabel(status) {
  return Object.hasOwn(ACCOUNT_STATUS_LABELS, status)
    ? ACCOUNT_STATUS_LABELS[status]
    : '状态待核对';
}

function settlementBasisLabel(basis) {
  if (basis === 'LOADED_WEIGHT') return '按装结算';
  if (basis === 'UNLOADED_WEIGHT') return '按卸结算';
  return basis == null || basis === '' ? '未约定' : '待核对';
}

export function estimateTotalFen(deliveredFenPerTon, tons) {
  if (!Number.isSafeInteger(deliveredFenPerTon) || deliveredFenPerTon < 0) {
    throw new RangeError('deliveredFenPerTon must be a non-negative safe integer.');
  }
  if (!Number.isFinite(tons) || tons < 0) {
    throw new RangeError('tons must be a non-negative finite number.');
  }
  const tonsTimes100 = Math.round(tons * 100);
  const total = (BigInt(deliveredFenPerTon) * BigInt(tonsTimes100) + 50n) / 100n;
  const asNumber = Number(total);
  if (!Number.isSafeInteger(asNumber)) {
    throw new RangeError('Estimated total fen exceeds safe integer range.');
  }
  return asNumber;
}

function normalizeTons(rawTons) {
  if (rawTons === null || rawTons === undefined || rawTons === '') return plannedTons;
  const value = Number(rawTons);
  if (!Number.isFinite(value) || value <= 0) return plannedTons;
  const clamped = Math.min(500, Math.max(0.1, value));
  return Math.round(clamped * 100) / 100;
}

function readSnapshot(db, read) {
  db.exec('BEGIN');
  try {
    const result = read();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function readBuyerContext(db, buyerId, today) {
  const buyer = db.prepare('SELECT id, name, status FROM buyers WHERE id = ?').get(buyerId) ?? null;
  const contract =
    db
      .prepare(
        `
        SELECT id, seller_id AS sellerId, status, expires_at AS expiresAt,
               settlement_basis AS settlementBasis
          FROM (${currentContracts})
         WHERE buyer_id = ?
      `,
      )
      .get(today, buyerId) ?? null;
  const account =
    db
      .prepare(
        `
        SELECT id, buyer_id AS buyerId, status,
               total_fen AS totalFen, reserved_fen AS reservedFen,
               total_fen - reserved_fen AS availableFen
          FROM accounts
         WHERE buyer_id = ?
      `,
      )
      .get(buyerId) ?? null;
  const deliveryAddresses = db
    .prepare(
      `
      SELECT id, code, name, address, status, province, city, district, updated_at AS updatedAt
        FROM delivery_addresses
       WHERE buyer_id = ? AND status = 'APPROVED'
       ORDER BY id
    `,
    )
    .all(buyerId);
  return { buyer, contract, account, deliveryAddresses };
}

function addToken(set, raw) {
  if (typeof raw !== 'string') return;
  const cleaned = raw.trim().toLowerCase();
  if (cleaned.length >= 2) set.add(cleaned);
}

function specificStationTokens(address) {
  const tokens = new Set();
  addToken(tokens, address.id);
  addToken(tokens, address.code);
  addToken(tokens, address.name);
  if (typeof address.name === 'string') {
    const shortName = address.name.replace(/(?:课堂)?收货站$|场站$|气站$|站$/u, '');
    addToken(tokens, shortName);
  }
  addToken(tokens, address.district);
  if (typeof address.district === 'string') {
    addToken(tokens, address.district.replace(/[市区县]$/u, ''));
  }
  addToken(tokens, address.city);
  if (typeof address.city === 'string') {
    addToken(tokens, address.city.replace(/市$/u, ''));
  }
  return [...tokens];
}

function provinceStationTokens(address) {
  const tokens = new Set();
  addToken(tokens, address.province);
  if (typeof address.province === 'string') {
    addToken(tokens, address.province.replace(/[省市]$/u, ''));
  }
  return [...tokens];
}

function resolveTargetStations(deliveryAddresses, { prompt, keyword, deliveryAddressId }) {
  if (!deliveryAddresses.length) return [];

  const searchText = [prompt, keyword]
    .filter((value) => typeof value === 'string' && value.trim())
    .join(' ')
    .trim()
    .toLowerCase();

  if (searchText) {
    const specificMatches = deliveryAddresses.filter((address) =>
      specificStationTokens(address).some((token) => searchText.includes(token)),
    );
    if (specificMatches.length > 0) return specificMatches;

    const provinceMatches = deliveryAddresses.filter((address) =>
      provinceStationTokens(address).some((token) => searchText.includes(token)),
    );
    if (provinceMatches.length > 0) return provinceMatches;
  }

  const normalizedPrompt = typeof prompt === 'string' ? prompt : '';
  const wantsCompareAll = COMPARE_ALL_PATTERN.test(normalizedPrompt);
  const trimmedAddressId = typeof deliveryAddressId === 'string' ? deliveryAddressId.trim() : '';

  if (wantsCompareAll || !trimmedAddressId) {
    return deliveryAddresses;
  }

  const selected = deliveryAddresses.find((address) => address.id === trimmedAddressId);
  return selected ? [selected] : deliveryAddresses;
}

function queryStationQuotes(db, buyerId, deliveryAddressId, today, nowIso) {
  return db
    .prepare(
      `
      SELECT q.id, q.code, q.seller_id AS sellerId, se.name AS sellerName,
             q.source_site_id AS sourceSiteId, s.code AS sourceSiteCode, s.name AS sourceSiteName,
             r.id AS routeId, r.code AS routeCode, r.delivery_address_id AS deliveryAddressId,
             q.ex_factory_fen_per_ton AS exFactoryFenPerTon,
             r.freight_fen_per_ton AS freightFenPerTon,
             q.valid_until AS validUntil, q.created_at AS createdAt
        FROM quotes q
        JOIN sellers se ON se.id = q.seller_id
        JOIN source_sites s ON s.id = q.source_site_id AND s.seller_id = q.seller_id
        JOIN routes r ON r.source_site_id = q.source_site_id AND r.delivery_address_id = ?
        JOIN buyers b ON b.id = ?
        JOIN (${currentContracts}) c ON c.buyer_id = b.id AND c.seller_id = q.seller_id
       WHERE q.status = 'ACTIVE'
         AND b.status = 'APPROVED'
         AND c.status = 'ACTIVE'
         AND s.status = 'ENABLED'
         AND r.status = 'ENABLED'
         AND q.valid_until > ?
       ORDER BY (q.ex_factory_fen_per_ton + r.freight_fen_per_ton) ASC, q.created_at DESC, q.id DESC
    `,
    )
    .all(deliveryAddressId, buyerId, today, nowIso);
}

function queryBuyerQuotesTool(db, buyerId, args, { today, nowIso }) {
  const {
    prompt = '',
    keyword = '',
    tons: rawTons = plannedTons,
    deliveryAddressId = '',
    hasAttachment = false,
  } = args ?? {};
  const tons = normalizeTons(rawTons);

  const snapshot = readSnapshot(db, () => {
    const context = readBuyerContext(db, buyerId, today);
    const targetStations = resolveTargetStations(context.deliveryAddresses, {
      prompt,
      keyword,
      deliveryAddressId,
    });
    const stationQuotes = targetStations.map((address) => ({
      address,
      quotes: queryStationQuotes(db, buyerId, address.id, today, nowIso),
    }));
    return { ...context, targetStations, stationQuotes };
  });

  const availableFen = snapshot.account ? snapshot.account.availableFen : null;
  const recommendations = [];
  const emptyStations = [];

  for (const { address, quotes } of snapshot.stationQuotes) {
    if (!quotes.length) {
      emptyStations.push(address);
      continue;
    }
    const best = quotes[0];
    const deliveredFenPerTon = best.exFactoryFenPerTon + best.freightFenPerTon;
    const estimatedFen = estimateTotalFen(deliveredFenPerTon, tons);
    const shortfallFen = availableFen === null ? null : Math.max(0, estimatedFen - availableFen);

    recommendations.push({
      deliveryAddressId: address.id,
      deliveryAddressName: address.name,
      deliveryAddressCode: address.code,
      quoteId: best.id,
      quoteCode: best.code,
      sellerName: best.sellerName,
      sourceSiteName: best.sourceSiteName,
      routeCode: best.routeCode,
      exFactoryFenPerTon: best.exFactoryFenPerTon,
      freightFenPerTon: best.freightFenPerTon,
      deliveredFenPerTon,
      validUntil: best.validUntil,
      tons,
      estimatedFen,
      availableFen,
      shortfallFen,
      quoteCount: quotes.length,
    });
  }

  recommendations.sort((left, right) => left.deliveredFenPerTon - right.deliveredFenPerTon);

  const actions = [];
  for (const rec of recommendations) {
    actions.push({
      type: 'select_station',
      label: '查看' + rec.deliveryAddressName + '报价',
      deliveryAddressId: rec.deliveryAddressId,
    });
  }
  for (const address of emptyStations) {
    actions.push({
      type: 'select_station',
      label: '查看' + address.name + '报价',
      deliveryAddressId: address.id,
    });
  }
  if (!snapshot.deliveryAddresses.length) {
    actions.push({
      type: 'navigate',
      label: '前往买家资料管理收货地',
      href: '/buyer/',
    });
  }

  let reply;
  if (!snapshot.deliveryAddresses.length) {
    reply = '当前暂无已审核可用的收货站，请先在「买家资料」维护收货地后再查询到站报价。';
  } else if (!snapshot.contract || snapshot.contract.status !== 'ACTIVE') {
    const statusText = snapshot.contract
      ? contractStatusLabel(snapshot.contract.status)
      : '暂无合同';
    reply = `当前购销合同未处于生效状态（${statusText}），暂无法获取可配送的有效报价，请先核对合同状态。`;
  } else if (!snapshot.buyer || snapshot.buyer.status !== 'APPROVED') {
    const statusText = snapshot.buyer ? buyerStatusLabel(snapshot.buyer.status) : '未找到企业资料';
    reply = `当前买家企业未处于已审核状态（${statusText}），暂无法获取有效报价。`;
  } else if (recommendations.length > 0) {
    const best = recommendations[0];
    const header =
      recommendations.length === 1
        ? `${best.deliveryAddressName}当前共 ${best.quoteCount} 条有效报价，最低到站价 ${formatYuan(best.deliveredFenPerTon)} 元/吨`
        : `已对比 ${snapshot.targetStations.length} 个收货站（${recommendations.length} 个有有效报价），最低到站价在${best.deliveryAddressName}：${formatYuan(best.deliveredFenPerTon)} 元/吨`;
    const breakdown = `（出厂价 ${formatYuan(best.exFactoryFenPerTon)} 元/吨 + 运费 ${formatYuan(best.freightFenPerTon)} 元/吨，货源：${best.sourceSiteName}，报价 ${best.quoteCode}）`;
    let budget;
    if (best.availableFen === null) {
      budget = `按 ${tons} 吨试算预计货款 ${formatYuan(best.estimatedFen)} 元（暂无资金账户余额记录）。`;
    } else if (best.shortfallFen > 0) {
      budget = `按 ${tons} 吨试算预计货款 ${formatYuan(best.estimatedFen)} 元，当前可用余额 ${formatYuan(best.availableFen)} 元，还需备款 ${formatYuan(best.shortfallFen)} 元。`;
    } else {
      budget = `按 ${tons} 吨试算预计货款 ${formatYuan(best.estimatedFen)} 元，当前可用余额 ${formatYuan(best.availableFen)} 元，可用余额充足。`;
    }
    reply = `${header}${breakdown}。${budget}`;
  } else {
    const names = snapshot.targetStations.map((address) => address.name).join('、');
    reply = `${names}当前暂无有效报价，建议切换其他收货站查看或等待卖家发布新报价。`;
  }

  const result = {
    reply,
    toolCalls: [
      {
        name: 'query_buyer_quotes',
        arguments: {
          tons,
          deliveryAddressIds: snapshot.targetStations.map((address) => address.id),
          hasAttachment: Boolean(hasAttachment),
        },
        summary: `查询 ${snapshot.targetStations.length} 个收货站的有效报价，命中 ${recommendations.length} 条最低到站价方案`,
      },
    ],
    drafts: [],
    items: [],
    recommendations,
    actions,
  };
  if (hasAttachment) {
    result.notice = ATTACHMENT_NOTICE;
  }
  return result;
}

function getBuyerProfileTool(db, buyerId, { today }) {
  const { buyer, contract, account, deliveryAddresses } = readSnapshot(db, () =>
    readBuyerContext(db, buyerId, today),
  );

  const buyerStatusText = buyer ? buyerStatusLabel(buyer.status) : '未找到';
  const contractStatusText = contract ? contractStatusLabel(contract.status) : '暂无合同';
  const settlementText = settlementBasisLabel(contract?.settlementBasis);
  const contractExpires =
    contract && contract.status !== 'INVALID' && contract.expiresAt
      ? contract.expiresAt.slice(0, 10)
      : contract
        ? '待核对'
        : '—';

  const items = [
    {
      kind: 'buyer',
      id: buyer?.id ?? buyerId,
      title: buyer?.name ?? '当前买家',
      subtitle: `企业审核：${buyerStatusText} · 可用收货地 ${deliveryAddresses.length} 处`,
      status: buyer?.status ?? null,
      statusLabel: buyerStatusText,
    },
    {
      kind: 'contract',
      id: contract?.id ?? null,
      title: contract ? `购销合同（${contract.id}）` : '购销合同',
      subtitle: contract
        ? `结算方式：${settlementText} · 到期日：${contractExpires}`
        : '当前暂无购销合同',
      status: contract?.status ?? null,
      statusLabel: contractStatusText,
      settlementBasis: contract?.settlementBasis ?? null,
      settlementBasisLabel: settlementText,
      expiresAt: contract?.expiresAt ?? null,
    },
    {
      kind: 'account',
      id: account?.id ?? null,
      title: '资金账户余额',
      subtitle: account
        ? `可用 ${formatYuan(account.availableFen)} 元 · 总额 ${formatYuan(account.totalFen)} 元 · 冻结 ${formatYuan(account.reservedFen)} 元`
        : '暂无资金账户',
      status: account?.status ?? null,
      statusLabel: account ? accountStatusLabel(account.status) : '暂无账户',
      totalFen: account?.totalFen ?? null,
      reservedFen: account?.reservedFen ?? null,
      availableFen: account?.availableFen ?? null,
    },
  ];

  const contractPart = contract
    ? `购销合同${contractStatusText}（${settlementText}，有效期至 ${contractExpires}）`
    : '暂无购销合同';
  const accountPart = account
    ? `账户可用余额 ${formatYuan(account.availableFen)} 元（总额 ${formatYuan(account.totalFen)} 元，冻结 ${formatYuan(account.reservedFen)} 元）`
    : '暂无资金账户';
  const reply = `${buyer?.name ?? '当前买家'}企业状态为${buyerStatusText}，${contractPart}；${accountPart}。`;

  return {
    reply,
    toolCalls: [
      {
        name: 'get_buyer_profile',
        arguments: {},
        summary: '查询当前买家企业状态、合同结算方式与资金账户余额',
      },
    ],
    drafts: [],
    items,
    recommendations: [],
    actions: [{ type: 'navigate', label: '打开买家资料页', href: '/buyer/' }],
  };
}

function listDeliveryAddressesTool(db, buyerId, { today }) {
  const { deliveryAddresses } = readSnapshot(db, () => readBuyerContext(db, buyerId, today));

  const items = deliveryAddresses.map((address) => {
    const region = [address.province, address.city, address.district].filter(Boolean).join(' ');
    const subtitle = [region, address.address].filter(Boolean).join(' · ');
    return {
      kind: 'address',
      id: address.id,
      code: address.code,
      title: address.name,
      subtitle,
      statusLabel: '可用',
      href: '/buyer/?page=address-detail&id=' + address.id,
    };
  });

  const reply = items.length
    ? `当前共有 ${items.length} 处可用收货地：${deliveryAddresses.map((address) => `${address.name}（${address.code}）`).join('、')}。`
    : '当前暂无已审核可用的收货地，请先前往买家资料页新增或维护收货地址。';

  return {
    reply,
    toolCalls: [
      {
        name: 'list_delivery_addresses',
        arguments: {},
        summary: `查询到 ${items.length} 处可用收货地`,
      },
    ],
    drafts: [],
    items,
    recommendations: [],
    actions: [{ type: 'navigate', label: '前往买家资料管理收货地', href: '/buyer/' }],
  };
}

function listBuyerOrdersTool(db, buyerId) {
  const rows = readSnapshot(db, () => {
    const hasOrdersTable = Boolean(
      db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'orders'`).get(),
    );
    if (!hasOrdersTable) return [];

    const orderColumns = new Set(
      db
        .prepare(`PRAGMA table_info(orders)`)
        .all()
        .map((column) => column.name),
    );
    const optionalSelect = [
      ['settlement_basis', 'settlementBasis'],
      ['accepted_at', 'acceptedAt'],
      ['started_at', 'startedAt'],
      ['fulfilled_at', 'fulfilledAt'],
      ['buyer_confirmed_at', 'buyerConfirmedAt'],
      ['seller_confirmed_at', 'sellerConfirmedAt'],
      ['loaded_tons_hundredths', 'loadedTonsHundredths'],
      ['unloaded_tons_hundredths', 'unloadedTonsHundredths'],
      ['settlement_tons_hundredths', 'settlementTonsHundredths'],
      ['settlement_fen', 'settlementFen'],
      ['loading_voucher_no', 'loadingVoucherNo'],
      ['unloading_voucher_no', 'unloadingVoucherNo'],
      ['vehicle_plate', 'vehiclePlate'],
      ['seal_no', 'sealNo'],
      ['fulfillment_note', 'fulfillmentNote'],
    ]
      .map(([col, alias]) => (orderColumns.has(col) ? `o.${col} AS ${alias}` : `NULL AS ${alias}`))
      .join(',\n               ');

    return db
      .prepare(
        `
        SELECT o.id, o.order_no AS orderNo, o.status,
               s.name AS sourceSiteName,
               a.name AS deliveryAddressName,
               o.delivered_fen_per_ton AS deliveredFenPerTon,
               o.planned_tons_hundredths AS plannedTonsHundredths,
               o.estimated_fen AS estimatedFen,
               o.frozen_fen AS frozenFen,
               o.required_arrival_at AS requiredArrivalAt,
               o.created_at AS createdAt,
               ${optionalSelect}
          FROM orders o
          JOIN source_sites s ON s.id = o.source_site_id
          JOIN delivery_addresses a ON a.id = o.delivery_address_id
         WHERE o.buyer_id = ?
         ORDER BY o.created_at DESC, o.id DESC
      `,
      )
      .all(buyerId);
  });

  if (rows.length === 0) {
    return {
      reply: '当前暂无采购订单。可在「采购报价」页选择有效报价后直接提交订单。',
      toolCalls: [
        {
          name: 'list_buyer_orders',
          arguments: {},
          summary: '共查到 0 笔订单',
        },
      ],
      drafts: [],
      items: [],
      recommendations: [],
      actions: [
        { type: 'navigate', label: '前往采购报价下单', href: '/buyer/?page=quotes' },
        { type: 'navigate', label: '打开我的订单', href: '/buyer/?page=orders' },
      ],
    };
  }

  const items = rows.map((row) => {
    const isFulfilled = Boolean(row.fulfilledAt);
    let subtitle = `${row.plannedTonsHundredths / 100} 吨 · 到站价 ${formatYuan(row.deliveredFenPerTon)} 元/吨 · 已冻结 ${formatYuan(row.frozenFen)} 元`;
    let value = `预计 ${formatYuan(row.estimatedFen)} 元`;

    if (isFulfilled) {
      const parts = [];
      if (Number.isSafeInteger(row.loadedTonsHundredths)) {
        parts.push(`装货 ${row.loadedTonsHundredths / 100} 吨`);
      }
      if (Number.isSafeInteger(row.unloadedTonsHundredths)) {
        parts.push(`卸货 ${row.unloadedTonsHundredths / 100} 吨`);
      }
      if (Number.isSafeInteger(row.settlementTonsHundredths)) {
        parts.push(
          `${settlementBasisLabel(row.settlementBasis)} ${row.settlementTonsHundredths / 100} 吨`,
        );
      } else if (row.settlementBasis) {
        parts.push(settlementBasisLabel(row.settlementBasis));
      }
      const vouchers = [row.loadingVoucherNo, row.unloadingVoucherNo].filter(Boolean);
      if (vouchers.length > 0) {
        parts.push(`装/卸凭证 ${vouchers.join(' / ')}`);
      }
      parts.push(row.status === 'COMPLETED' ? '已解冻' : `已冻结 ${formatYuan(row.frozenFen)} 元`);
      subtitle = parts.join(' · ');
      if (Number.isSafeInteger(row.settlementFen)) {
        value = `${row.status === 'COMPLETED' ? '实扣' : '预计结算'} ${formatYuan(row.settlementFen)} 元`;
      }
    }

    return {
      kind: 'order',
      id: row.id,
      code: row.orderNo,
      ...(row.buyerConfirmedAt && { buyerConfirmedAt: row.buyerConfirmedAt }),
      ...(row.sellerConfirmedAt && {
        sellerConfirmedAt: row.sellerConfirmedAt,
        settledFen: row.settlementFen,
      }),
      title: `${row.sourceSiteName} → ${row.deliveryAddressName}`,
      subtitle,
      value,
      status: row.status,
      statusLabel: ORDER_STATUS_LABELS[row.status] ?? row.status,
      href: '/buyer/?page=orders',
    };
  });

  const totalFrozenFen = rows.reduce((sum, row) => sum + BigInt(row.frozenFen), 0n);
  const stageCounts = [
    ['待接单', items.filter((item) => item.status === 'PENDING_ACCEPTANCE').length],
    ['已接单', items.filter((item) => item.status === 'ACCEPTED').length],
    ['履约中', items.filter((item) => item.status === 'IN_FULFILLMENT').length],
    ['待买家确认', items.filter((item) => item.status === 'PENDING_BUYER_CONFIRM').length],
    ['待卖家确认', items.filter((item) => item.status === 'PENDING_SELLER_CONFIRM').length],
    ['已完成', items.filter((item) => item.status === 'COMPLETED').length],
  ]
    .filter(([, count]) => count > 0)
    .map(([label, count]) => `${label} ${count} 笔`);
  const stageSummary = stageCounts.length > 0 ? `（${stageCounts.join('，')}）` : '';

  const latestRow = rows[0];
  const latest = items[0];
  let latestDetail = `${latest.statusLabel}，${latest.value}`;
  if (latestRow.fulfilledAt) {
    const detailParts = [latest.statusLabel];
    if (
      Number.isSafeInteger(latestRow.loadedTonsHundredths) &&
      Number.isSafeInteger(latestRow.unloadedTonsHundredths)
    ) {
      detailParts.push(
        `装货 ${latestRow.loadedTonsHundredths / 100} 吨 / 卸货 ${latestRow.unloadedTonsHundredths / 100} 吨`,
      );
    }
    if (Number.isSafeInteger(latestRow.settlementTonsHundredths)) {
      detailParts.push(
        `${settlementBasisLabel(latestRow.settlementBasis)} ${latestRow.settlementTonsHundredths / 100} 吨`,
      );
    }
    detailParts.push(latest.value);
    const vouchers = [latestRow.loadingVoucherNo, latestRow.unloadingVoucherNo].filter(Boolean);
    if (vouchers.length > 0) {
      detailParts.push(`凭证 ${vouchers.join(' / ')}`);
    }
    latestDetail = detailParts.join('，');
  }

  return {
    reply: `共查到 ${items.length} 笔采购订单${stageSummary}，累计已冻结 ${formatYuan(totalFrozenFen)} 元；最新订单 ${latest.code}（${latestDetail}）。`,
    toolCalls: [
      {
        name: 'list_buyer_orders',
        arguments: {},
        summary: `共查到 ${items.length} 笔订单`,
      },
    ],
    drafts: [],
    items,
    recommendations: [],
    actions: [
      { type: 'navigate', label: '打开我的订单', href: '/buyer/?page=orders' },
      { type: 'navigate', label: '前往采购报价下单', href: '/buyer/?page=quotes' },
    ],
  };
}

function unsupportedWriteTool() {
  return {
    reply:
      '当前为买家身份，不支持发布或修改报价等写操作。如需查询到站价、试算备款或查看企业资质与收货地，请直接提问。',
    toolCalls: [
      {
        name: 'unsupported_write',
        arguments: {},
        summary: '已拦截买家越权写操作请求',
      },
    ],
    drafts: [],
    items: [],
    recommendations: [],
    actions: [{ type: 'navigate', label: '查看采购报价', href: '/buyer/?page=quotes' }],
  };
}

export function runBuyerTool(db, buyerId, toolName, args = {}, options = {}) {
  const hasNowMs = options !== null && typeof options === 'object' && options.nowMs !== undefined;
  const nowMs = hasNowMs ? options.nowMs : Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const today = hasNowMs
    ? new Date(nowMs + 8 * 60 * 60 * 1000).toISOString().slice(0, 10)
    : beijingDay();

  switch (toolName) {
    case 'query_buyer_quotes':
      return queryBuyerQuotesTool(db, buyerId, args, { today, nowIso });
    case 'get_buyer_profile':
      return getBuyerProfileTool(db, buyerId, { today });
    case 'list_delivery_addresses':
      return listDeliveryAddressesTool(db, buyerId, { today });
    case 'list_buyer_orders':
      return listBuyerOrdersTool(db, buyerId);
    case 'unsupported_write':
      return unsupportedWriteTool();
    default:
      throw new Error(`Unsupported buyer tool: ${toolName}`);
  }
}
