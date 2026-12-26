import { beijingDay, currentContracts, readDirectory } from '../bootstrap.js';

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
const MAX_EX_FACTORY_FEN_PER_TON = 100_000_000;
const LOW_PRICE_THRESHOLD_FEN = 100_000;

const SCREENSHOT_PRESET_NOTICE =
  '当前为本地预设解析（未调用外部视觉 API），请核对并按需修改草稿后发布。';

const SCREENSHOT_PRESET_SPECS = [
  { sourceSiteId: 'source-01', exFactoryFenPerTon: 480_000 },
  { sourceSiteId: 'source-02', exFactoryFenPerTon: 465_000 },
  { sourceSiteId: 'source-08', exFactoryFenPerTon: 450_000 },
];

const QUOTE_STATUS_LABELS = {
  ACTIVE: '有效中',
  UNROUTABLE: '不可配送',
  SUPERSEDED: '已替代',
  REVOKED: '已作废',
  EXPIRED: '已过期',
  SOURCE_DISABLED: '货源已停用',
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

const DIRECTORY_STATUS_LABELS = {
  ENABLED: '已启用',
  DISABLED: '已停用',
};

const ROUTE_STATUS_LABELS = {
  ...DIRECTORY_STATUS_LABELS,
  SOURCE_DISABLED: '货源地已停用',
};

const LOCATION_KIND_LABELS = {
  RECEIVING_TERMINAL: 'LNG 接收站',
  LIQUEFACTION_PLANT: 'LNG 液化厂',
  DISTRIBUTION_DEPOT: '储配站',
};

const wholeYuanFormatter = new Intl.NumberFormat('zh-CN');
const beijingDateTimeFormatter = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

function formatYuan(fen) {
  const cents = BigInt(fen);
  const absolute = cents < 0n ? -cents : cents;
  const fraction = String(absolute % 100n).padStart(2, '0');
  return (cents < 0n ? '-' : '') + wholeYuanFormatter.format(absolute / 100n) + '.' + fraction;
}

function formatDateTime(iso) {
  const time = Date.parse(iso);
  return Number.isFinite(time) ? beijingDateTimeFormatter.format(time) : '—';
}

function settlementBasisLabel(basis) {
  if (basis === 'LOADED_WEIGHT') return '按装结算';
  if (basis === 'UNLOADED_WEIGHT') return '按卸结算';
  return basis == null || basis === '' ? '未约定' : '待核对';
}

function regionLabel(place) {
  return (
    [...new Set([place?.province, place?.city, place?.district].filter(Boolean))].join(' ') || '—'
  );
}

function cleanText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function beijingDayAt(nowMs) {
  if (nowMs === undefined) return beijingDay();
  return new Date(nowMs + BEIJING_OFFSET_MS).toISOString().slice(0, 10);
}

function tomorrowBeijing18Iso(nowMs) {
  const tomorrowBeijingDate = new Date(nowMs + BEIJING_OFFSET_MS + 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);
  return new Date(Date.parse(tomorrowBeijingDate + 'T18:00:00+08:00')).toISOString();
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

function latestActiveContractExpiresAt(db, sellerId, today) {
  const row = db
    .prepare(
      `
      SELECT MAX(c.expires_at) AS maxExpiresAt
        FROM (${currentContracts}) c
        JOIN buyers b ON b.id = c.buyer_id
       WHERE c.seller_id = ? AND c.status = 'ACTIVE' AND b.status = 'APPROVED'
    `,
    )
    .get(today, sellerId);
  return row?.maxExpiresAt ?? null;
}

function activeRouteCountsBySource(db, sellerId, today) {
  const rows = db
    .prepare(
      `
      SELECT r.source_site_id AS sourceSiteId, COUNT(*) AS count
        FROM routes r
        JOIN source_sites s ON s.id = r.source_site_id
        JOIN delivery_addresses a ON a.id = r.delivery_address_id
        JOIN buyers b ON b.id = a.buyer_id
        JOIN (${currentContracts}) c ON c.buyer_id = b.id AND c.seller_id = s.seller_id
       WHERE s.seller_id = ? AND s.status = 'ENABLED'
         AND r.status = 'ENABLED' AND a.status = 'APPROVED'
         AND b.status = 'APPROVED' AND c.status = 'ACTIVE'
       GROUP BY r.source_site_id
    `,
    )
    .all(today, sellerId);
  return new Map(rows.map((row) => [row.sourceSiteId, row.count]));
}

function computeQuoteStatus(
  { storedStatus, sourceSiteStatus, validUntil, activeRouteCount },
  nowIso,
) {
  if (storedStatus === 'SUPERSEDED') return 'SUPERSEDED';
  if (storedStatus === 'REVOKED') return 'REVOKED';
  if (sourceSiteStatus !== 'ENABLED') return 'SOURCE_DISABLED';
  if (validUntil <= nowIso) return 'EXPIRED';
  if (activeRouteCount <= 0) return 'UNROUTABLE';
  return 'ACTIVE';
}

function buildResult({
  reply,
  notice,
  toolCalls = [],
  drafts = [],
  items = [],
  recommendations = [],
  actions = [],
}) {
  return {
    reply,
    ...(notice ? { notice } : {}),
    toolCalls,
    drafts,
    items,
    recommendations,
    actions,
  };
}

function buildScreenshotPresetItems(sites, siteById, nowMs) {
  const validUntil = tomorrowBeijing18Iso(nowMs);
  const preferred = SCREENSHOT_PRESET_SPECS.filter((spec) => siteById.has(spec.sourceSiteId)).map(
    (spec) => ({
      sourceSiteId: spec.sourceSiteId,
      exFactoryFenPerTon: spec.exFactoryFenPerTon,
      validUntil,
    }),
  );
  if (preferred.length > 0) return preferred;

  const fallbackPrices = [480_000, 465_000];
  return sites.slice(0, 2).map((site, index) => ({
    sourceSiteId: site.id,
    exFactoryFenPerTon: fallbackPrices[index] ?? 465_000,
    validUntil,
  }));
}

function runDraftQuotes(db, sellerId, args, nowMs, today) {
  const hasAttachment = Boolean(args.hasAttachment || args.attachment);
  const unresolved = Array.isArray(args.unresolved) ? args.unresolved.filter(Boolean) : [];
  const inputItems = Array.isArray(args.items) ? args.items : [];
  const nowIso = new Date(nowMs).toISOString();
  const actions = [{ type: 'navigate', label: '前往发布报价页', href: '/?page=seller-quotes' }];

  return readSnapshot(db, () => {
    const sites = db
      .prepare(
        `
        SELECT id, code, name, status
          FROM source_sites
         WHERE seller_id = ?
         ORDER BY id
      `,
      )
      .all(sellerId);
    const siteById = new Map(sites.map((site) => [site.id, site]));

    let rawItems = inputItems;
    let notice;

    if (rawItems.length === 0 && hasAttachment) {
      rawItems = buildScreenshotPresetItems(sites, siteById, nowMs);
      notice = SCREENSHOT_PRESET_NOTICE;
    }

    if (rawItems.length === 0) {
      const unresolvedText = unresolved.length > 0 ? `未识别项：${unresolved.join('、')}。` : '';
      return buildResult({
        reply:
          unresolvedText +
          '暂未解析出可起草的报价明细，请提供货源地名称、出厂价（元/吨）和有效期，例如：「启海明天下午6点前出厂价4800，澄港4650」。',
        notice,
        toolCalls: [
          {
            name: 'draft_quotes',
            arguments: { itemCount: 0, hasAttachment },
            summary: '未解析到可起草的报价条目',
          },
        ],
        actions,
      });
    }

    const maxExpiresAt = latestActiveContractExpiresAt(db, sellerId, today);
    const contractEndIso = maxExpiresAt
      ? new Date(Date.parse(maxExpiresAt + 'T23:59:59.999+08:00')).toISOString()
      : null;
    const routeCounts = activeRouteCountsBySource(db, sellerId, today);

    const activeQuoteRows = db
      .prepare(
        `
        SELECT id, code, source_site_id AS sourceSiteId,
               ex_factory_fen_per_ton AS exFactoryFenPerTon,
               valid_until AS validUntil
          FROM quotes
         WHERE seller_id = ? AND status = 'ACTIVE' AND valid_until > ?
         ORDER BY created_at DESC, id DESC
      `,
      )
      .all(sellerId, nowIso);
    const activeQuoteBySource = new Map();
    for (const row of activeQuoteRows) {
      if (!activeQuoteBySource.has(row.sourceSiteId)) {
        activeQuoteBySource.set(row.sourceSiteId, row);
      }
    }

    const drafts = [];
    for (const item of rawItems) {
      const site = siteById.get(item?.sourceSiteId);
      if (!site) continue;

      const exFactoryFenPerTon = item.exFactoryFenPerTon;
      const validUntilMs = Date.parse(item.validUntil);
      const validUntil = Number.isFinite(validUntilMs)
        ? new Date(validUntilMs).toISOString()
        : cleanText(item.validUntil);

      const warnings = [];

      if (site.status !== 'ENABLED') {
        warnings.push({ level: 'error', message: '该货源地已停用，不可发布报价。' });
      }
      if (
        !Number.isSafeInteger(exFactoryFenPerTon) ||
        exFactoryFenPerTon <= 0 ||
        exFactoryFenPerTon > MAX_EX_FACTORY_FEN_PER_TON
      ) {
        warnings.push({
          level: 'error',
          message: '出厂价必须为大于 0 且不超过 1,000,000.00 元/吨的正整数分。',
        });
      }
      if (!maxExpiresAt) {
        warnings.push({ level: 'error', message: '当前没有生效中的购销合同，暂不能发布报价。' });
      }
      if (!Number.isFinite(validUntilMs) || validUntil <= nowIso) {
        warnings.push({ level: 'error', message: '有效期必须晚于当前时间。' });
      } else if (contractEndIso && validUntil > contractEndIso) {
        warnings.push({
          level: 'error',
          message: '有效期晚于生效合同到期日（北京时间 ' + maxExpiresAt + ' 23:59）。',
        });
      }

      const publishable = !warnings.some((warning) => warning.level === 'error');
      const checked = publishable;
      const activeRouteCount = site.status === 'ENABLED' ? (routeCounts.get(site.id) ?? 0) : 0;

      if (publishable) {
        if (activeRouteCount === 0) {
          warnings.push({
            level: 'warning',
            message: '当前无可用启用线路，发布后将处于「不可配送」状态，暂不对买家展示。',
          });
        }

        const existing = activeQuoteBySource.get(site.id);
        if (existing) {
          warnings.push({
            level: 'warning',
            message:
              '将自动替代现有有效报价 ' +
              existing.code +
              '（' +
              formatYuan(existing.exFactoryFenPerTon) +
              ' 元/吨）',
          });
        }

        if (
          (existing && exFactoryFenPerTon * 5 < existing.exFactoryFenPerTon * 4) ||
          exFactoryFenPerTon < LOW_PRICE_THRESHOLD_FEN
        ) {
          warnings.push({
            level: 'warning',
            message: '出厂价明显偏低，请核对是否少输一位数字。',
          });
        }
      }

      drafts.push({
        sourceSiteId: site.id,
        sourceSiteCode: site.code,
        sourceSiteName: site.name,
        sourceSiteStatus: site.status,
        exFactoryFenPerTon,
        validUntil,
        activeRouteCount,
        publishable,
        checked,
        warnings,
      });
    }

    if (drafts.length === 0) {
      return buildResult({
        reply:
          '未匹配到属于当前卖家的货源地，请核对货源名称后重试，例如：「启海明天下午6点前出厂价4800，澄港4650」。',
        notice,
        toolCalls: [
          {
            name: 'draft_quotes',
            arguments: { itemCount: 0, hasAttachment },
            summary: '未匹配到本方货源地',
          },
        ],
        actions,
      });
    }

    const publishableCount = drafts.filter((draft) => draft.publishable).length;
    const blockedCount = drafts.length - publishableCount;
    const statusParts = [`${publishableCount} 条可发布`];
    if (blockedCount > 0) statusParts.push(`${blockedCount} 条已拦截`);
    const unresolvedSuffix =
      unresolved.length > 0 ? ` 另有未识别项：${unresolved.join('、')}。` : '';

    return buildResult({
      reply:
        `已生成 ${drafts.length} 条报价草稿（${statusParts.join('，')}）。` +
        '草稿尚未写入数据库，请核对金额、有效期与风险提示后点击确认发布。' +
        unresolvedSuffix,
      notice,
      toolCalls: [
        {
          name: 'draft_quotes',
          arguments: { itemCount: drafts.length, hasAttachment },
          summary: `生成 ${drafts.length} 条报价草稿并完成风控预检`,
        },
      ],
      drafts,
      actions,
    });
  });
}

function runListQuotes(db, sellerId, args, nowMs, today) {
  const keyword = cleanText(args.keyword);
  const statusFilter = cleanText(args.status).toUpperCase();
  const nowIso = new Date(nowMs).toISOString();
  const actions = [{ type: 'navigate', label: '查看发布报价列表', href: '/?page=seller-quotes' }];

  return readSnapshot(db, () => {
    const routeCounts = activeRouteCountsBySource(db, sellerId, today);
    const rows = db
      .prepare(
        `
        SELECT q.id, q.code, q.source_site_id AS sourceSiteId,
               s.code AS sourceSiteCode, s.name AS sourceSiteName, s.status AS sourceSiteStatus,
               q.ex_factory_fen_per_ton AS exFactoryFenPerTon,
               q.valid_until AS validUntil, q.created_at AS createdAt,
               q.status AS storedStatus
          FROM quotes q
          JOIN source_sites s ON s.id = q.source_site_id
         WHERE q.seller_id = ?
         ORDER BY q.created_at DESC, q.id DESC
      `,
      )
      .all(sellerId);

    const lowerKeyword = keyword.toLowerCase();
    const matched = rows
      .map((row) => {
        const activeRouteCount =
          row.sourceSiteStatus === 'ENABLED' ? (routeCounts.get(row.sourceSiteId) ?? 0) : 0;
        const status = computeQuoteStatus(
          {
            storedStatus: row.storedStatus,
            sourceSiteStatus: row.sourceSiteStatus,
            validUntil: row.validUntil,
            activeRouteCount,
          },
          nowIso,
        );
        return { ...row, activeRouteCount, status };
      })
      .filter((row) => {
        if (statusFilter && row.status !== statusFilter) return false;
        if (!lowerKeyword) return true;
        return (
          row.sourceSiteName.toLowerCase().includes(lowerKeyword) ||
          row.sourceSiteCode.toLowerCase().includes(lowerKeyword) ||
          row.code.toLowerCase().includes(lowerKeyword)
        );
      });

    const items = matched.map((row) => ({
      kind: 'quote',
      id: row.id,
      code: row.code,
      title: row.sourceSiteName,
      subtitle: `${row.sourceSiteCode} · 有效期至 ${formatDateTime(row.validUntil)} · 可用启用线路 ${row.activeRouteCount} 条`,
      value: `${formatYuan(row.exFactoryFenPerTon)} 元/吨`,
      status: row.status,
      statusLabel: QUOTE_STATUS_LABELS[row.status] ?? row.status,
      href: '/?page=seller-quotes',
    }));

    const activeCount = items.filter((item) => item.status === 'ACTIVE').length;
    const reply =
      items.length === 0
        ? keyword || statusFilter
          ? '未找到符合筛选条件的本方报价记录。'
          : '当前暂无已发布的本方报价，可直接输入货源、价格与有效期起草发布。'
        : `共查到 ${items.length} 条本方报价（其中有效中 ${activeCount} 条）。`;

    const toolArgs = {
      ...(keyword ? { keyword } : {}),
      ...(statusFilter ? { status: statusFilter } : {}),
    };

    return buildResult({
      reply,
      toolCalls: [
        {
          name: 'list_quotes',
          arguments: toolArgs,
          summary: `查询到 ${items.length} 条本方报价`,
        },
      ],
      items,
      actions,
    });
  });
}

function runListSourceSites(db, sellerId, args) {
  const keyword = cleanText(args.keyword);
  const statusFilter = cleanText(args.status).toUpperCase();
  const actions = [{ type: 'navigate', label: '打开货源地列表', href: '/?page=sources' }];

  return readSnapshot(db, () => {
    const { sourceDirectory } = readDirectory(db, sellerId, false);
    const lowerKeyword = keyword.toLowerCase();

    const matched = sourceDirectory.filter((site) => {
      if (statusFilter && site.status !== statusFilter) return false;
      if (!lowerKeyword) return true;
      const kindText = LOCATION_KIND_LABELS[site.kind] ?? '';
      return (
        site.name.toLowerCase().includes(lowerKeyword) ||
        site.code.toLowerCase().includes(lowerKeyword) ||
        site.address.toLowerCase().includes(lowerKeyword) ||
        regionLabel(site).toLowerCase().includes(lowerKeyword) ||
        kindText.toLowerCase().includes(lowerKeyword)
      );
    });

    const items = matched.map((site) => ({
      kind: 'source',
      id: site.id,
      code: site.code,
      title: site.name,
      subtitle: `${LOCATION_KIND_LABELS[site.kind] ?? '未分类'} · ${regionLabel(site)} · ${site.address}`,
      status: site.status,
      statusLabel: DIRECTORY_STATUS_LABELS[site.status] ?? site.status,
      href: '/?page=source-detail&id=' + encodeURIComponent(site.id),
    }));

    const enabledCount = items.filter((item) => item.status === 'ENABLED').length;
    const disabledCount = items.length - enabledCount;
    const reply =
      items.length === 0
        ? '未找到符合条件的本方货源地档案。'
        : `共查到 ${items.length} 个本方货源地（已启用 ${enabledCount} 个，已停用 ${disabledCount} 个）。`;

    const toolArgs = {
      ...(keyword ? { keyword } : {}),
      ...(statusFilter ? { status: statusFilter } : {}),
    };

    return buildResult({
      reply,
      toolCalls: [
        {
          name: 'list_source_sites',
          arguments: toolArgs,
          summary: `查询到 ${items.length} 个本方货源地`,
        },
      ],
      items,
      actions,
    });
  });
}

function runListRoutes(db, sellerId, args) {
  const keyword = cleanText(args.keyword);
  const statusFilter = cleanText(args.status).toUpperCase();
  const actions = [{ type: 'navigate', label: '打开配送线路列表', href: '/?page=routes' }];

  return readSnapshot(db, () => {
    const { routeDirectory } = readDirectory(db, sellerId, false);
    const lowerKeyword = keyword.toLowerCase();

    const matched = routeDirectory
      .map((route) => {
        const effectiveStatus =
          route.status !== 'ENABLED'
            ? route.status
            : route.sourceSite.status === 'ENABLED'
              ? 'ENABLED'
              : 'SOURCE_DISABLED';
        return { ...route, effectiveStatus };
      })
      .filter((route) => {
        if (
          statusFilter &&
          route.status !== statusFilter &&
          route.effectiveStatus !== statusFilter
        ) {
          return false;
        }
        if (!lowerKeyword) return true;
        const regionText = regionLabel(route.region).toLowerCase();
        return (
          route.sourceSiteName.toLowerCase().includes(lowerKeyword) ||
          route.sourceSite.code.toLowerCase().includes(lowerKeyword) ||
          route.code.toLowerCase().includes(lowerKeyword) ||
          (route.region.province ?? '').toLowerCase().includes(lowerKeyword) ||
          (route.region.city ?? '').toLowerCase().includes(lowerKeyword) ||
          (route.region.district ?? '').toLowerCase().includes(lowerKeyword) ||
          regionText.includes(lowerKeyword)
        );
      });

    const items = matched.map((route) => {
      const regionText = regionLabel(route.region);
      return {
        kind: 'route',
        id: route.id,
        code: route.code,
        title: `${route.sourceSiteName} → ${regionText}`,
        subtitle: `${route.sourceSite.code} · 目的区域 ${regionText}`,
        value: `运费 ${formatYuan(route.freightFenPerTon)} 元/吨`,
        status: route.effectiveStatus,
        statusLabel: ROUTE_STATUS_LABELS[route.effectiveStatus] ?? route.effectiveStatus,
        href: '/?page=route-detail&id=' + encodeURIComponent(route.id),
      };
    });

    const enabledCount = items.filter((item) => item.status === 'ENABLED').length;
    const reply =
      items.length === 0
        ? '未找到符合条件的本方配送线路。'
        : `共查到 ${items.length} 条本方配送线路（可用启用 ${enabledCount} 条），展示货源地、目的区域与每吨运费。`;

    const toolArgs = {
      ...(keyword ? { keyword } : {}),
      ...(statusFilter ? { status: statusFilter } : {}),
    };

    return buildResult({
      reply,
      toolCalls: [
        {
          name: 'list_routes',
          arguments: toolArgs,
          summary: `查询到 ${items.length} 条本方配送线路`,
        },
      ],
      items,
      actions,
    });
  });
}

function runListOrders(db, sellerId) {
  const actions = [{ type: 'navigate', label: '查看订单履约页', href: '/?page=seller-orders' }];

  return readSnapshot(db, () => {
    const hasOrdersTable = Boolean(
      db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'orders'`).get(),
    );
    let rows = [];
    if (hasOrdersTable) {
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
        .map(([col, alias]) =>
          orderColumns.has(col) ? `o.${col} AS ${alias}` : `NULL AS ${alias}`,
        )
        .join(',\n                   ');

      rows = db
        .prepare(
          `
          SELECT o.id, o.order_no AS orderNo, o.status,
                 b.name AS buyerName,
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
            JOIN buyers b ON b.id = o.buyer_id
            JOIN source_sites s ON s.id = o.source_site_id
            JOIN delivery_addresses a ON a.id = o.delivery_address_id
           WHERE o.seller_id = ?
           ORDER BY o.created_at DESC, o.id DESC
        `,
        )
        .all(sellerId);
    }

    if (rows.length === 0) {
      return buildResult({
        reply: '当前暂无归属本卖家的采购订单。买家选价下单后可在此查看订单号、状态与预计货款。',
        toolCalls: [
          {
            name: 'list_orders',
            arguments: {},
            summary: '共查到 0 笔订单',
          },
        ],
        items: [],
        actions,
      });
    }

    const items = rows.map((row) => {
      const isFulfilled = Boolean(row.fulfilledAt);
      let subtitle = `${row.buyerName} · ${row.plannedTonsHundredths / 100} 吨 · 到站价 ${formatYuan(row.deliveredFenPerTon)} 元/吨`;
      let value = `预计 ${formatYuan(row.estimatedFen)} 元`;

      if (isFulfilled) {
        const parts = [row.buyerName];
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
        href: '/?page=seller-orders',
      };
    });

    const pendingCount = items.filter((item) => item.status === 'PENDING_ACCEPTANCE').length;
    const acceptedCount = items.filter((item) => item.status === 'ACCEPTED').length;
    const inFulfillmentCount = items.filter((item) => item.status === 'IN_FULFILLMENT').length;
    const pendingBuyerConfirmCount = items.filter(
      (item) => item.status === 'PENDING_BUYER_CONFIRM',
    ).length;

    const stageParts = [`待接单 ${pendingCount} 笔`];
    if (acceptedCount > 0) stageParts.push(`已接单 ${acceptedCount} 笔`);
    if (inFulfillmentCount > 0) stageParts.push(`履约中 ${inFulfillmentCount} 笔`);
    if (pendingBuyerConfirmCount > 0) {
      stageParts.push(`待买家确认 ${pendingBuyerConfirmCount} 笔`);
    }

    for (const status of ['PENDING_SELLER_CONFIRM', 'COMPLETED']) {
      const count = items.filter((item) => item.status === status).length;
      if (count) stageParts.push(`${ORDER_STATUS_LABELS[status]} ${count} 笔`);
    }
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

    return buildResult({
      reply: `共查到 ${items.length} 笔归属本卖家的采购订单（${stageParts.join('，')}），最新订单 ${latest.code}（${latestDetail}）。`,
      toolCalls: [
        {
          name: 'list_orders',
          arguments: {},
          summary: `共查到 ${items.length} 笔订单`,
        },
      ],
      items,
      actions,
    });
  });
}

export function runSellerTool(db, sellerId, toolName, args = {}, { nowMs } = {}) {
  const effectiveNowMs = Number.isFinite(nowMs) ? nowMs : Date.now();
  const today = beijingDayAt(Number.isFinite(nowMs) ? nowMs : undefined);
  const safeArgs = args && typeof args === 'object' ? args : {};

  switch (toolName) {
    case 'draft_quotes':
      return runDraftQuotes(db, sellerId, safeArgs, effectiveNowMs, today);
    case 'list_quotes':
      return runListQuotes(db, sellerId, safeArgs, effectiveNowMs, today);
    case 'list_source_sites':
      return runListSourceSites(db, sellerId, safeArgs);
    case 'list_routes':
      return runListRoutes(db, sellerId, safeArgs);
    case 'list_orders':
      return runListOrders(db, sellerId);
    default:
      throw new Error(`Unsupported seller tool: ${toolName}`);
  }
}
