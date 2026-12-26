import { randomUUID } from 'node:crypto';
import { readBootstrap } from '../bootstrap.js';
import { fields, readBody, text } from '../catalog.js';
import { TradingError, idempotentReply, writeTransaction } from './helpers.js';

// 任务 01 发价查价（add-quote-module）：
//   POST /api/quotes               卖家发布报价（requestId 幂等）
//   POST /api/quotes/:id/void      卖家作废；?reissue=1 附原参数预填（作废并重发）
//   GET  /api/quotes               买家 ?deliveryAddressId= 按站核价；卖家回读自己的报价
//   GET  /api/contract             买家合同摘要（口径、允差、途损归属）
// 横切（READ_ONLY 403 / 401）由 router 统一完成；本模块只管角色 403、归属 404、
// 状态 409、业务 422。金额一律整数分/吨，重量一律整数 kg。

const voidPath = /^\/api\/quotes\/([a-zA-Z0-9_-]+)\/void$/;

export function owns(path, method) {
  if (path === '/api/quotes') return method === 'GET' || method === 'POST';
  if (path === '/api/contract') return method === 'GET';
  return method === 'POST' && voidPath.test(path);
}

export async function handle(context) {
  const { request, path } = context;
  if (path === '/api/quotes' && request.method === 'POST') return createQuote(context);
  if (path === '/api/quotes' && request.method === 'GET') return listQuotes(context);
  if (path === '/api/contract' && request.method === 'GET') return readContract(context);
  const voidMatch = voidPath.exec(path);
  if (voidMatch && request.method === 'POST') return voidQuote(context, voidMatch[1]);
  return null;
}

function requireRole(identity, role) {
  if (identity.role !== role)
    throw new TradingError(403, 'FORBIDDEN', '当前角色无权执行这项报价操作。');
}

// 数据库行 → 对外报价视图（字段单位在名称中明确）。
function quoteView(row) {
  return {
    id: row.id,
    sellerId: row.seller_id,
    sourceSiteId: row.source_site_id,
    exWorksFenPerTon: row.ex_works_fen_per_ton,
    supplyKg: row.supply_kg,
    remainingKg: row.remaining_kg,
    pickupModes: row.pickup_modes,
    deliverBy: row.deliver_by,
    expiresAt: row.expires_at,
    status: row.status,
    voidedAt: row.voided_at ?? null,
    relatedQuoteId: row.related_quote_id,
    createdAt: row.created_at,
  };
}

// ISO 时刻校验：可解析即规范化为 UTC ISO，保证幂等载荷比较与有效期比较口径一致。
function isoInstant(value, label) {
  if (typeof value !== 'string' || Number.isNaN(Date.parse(value)))
    throw new TradingError(422, 'INVALID_INPUT', label + '须为有效的 ISO 时刻。');
  return new Date(value).toISOString();
}

function positiveInteger(value, label) {
  if (!Number.isSafeInteger(value) || value <= 0)
    throw new TradingError(422, 'INVALID_INPUT', label + '必须为正的安全整数。');
  return value;
}

// ---------- 发布报价 ----------

async function createQuote({ db, request, identity, sendJson }) {
  requireRole(identity, 'seller');
  const data = await readBody(request);
  fields(data, [
    'requestId',
    'sourceSiteId',
    'exWorksFenPerTon',
    'supplyKg',
    'pickupModes',
    'deliverBy',
    'expiresAt',
    'relatedQuoteId',
  ]);
  const requestId = text(data.requestId, 'requestId', 80);
  const sourceSiteId = text(data.sourceSiteId, '货源地', 80);
  const exWorksFenPerTon = positiveInteger(data.exWorksFenPerTon, '出厂价（分/吨）');
  const supplyKg = positiveInteger(data.supplyKg, '可供量（kg）');
  if (!['DELIVERY', 'SELF_PICKUP', 'BOTH'].includes(data.pickupModes))
    throw new TradingError(422, 'INVALID_INPUT', '提货方式须为 DELIVERY / SELF_PICKUP / BOTH。');
  const expiresAt = isoInstant(data.expiresAt, '有效期');
  if (Date.parse(expiresAt) <= Date.now())
    throw new TradingError(422, 'INVALID_INPUT', '有效期必须晚于当前时间。');
  const deliverBy = data.deliverBy == null ? null : isoInstant(data.deliverBy, '最晚送达时间');
  const relatedQuoteId =
    data.relatedQuoteId == null ? null : text(data.relatedQuoteId, '关联报价', 80);
  const payload = {
    sourceSiteId,
    exWorksFenPerTon,
    supplyKg,
    pickupModes: data.pickupModes,
    deliverBy,
    expiresAt,
    relatedQuoteId,
  };

  const { status, body } = writeTransaction(db, () => {
    // 幂等键 UNIQUE(seller_id, request_id)：命中时按首次载荷回放首次结果。
    const existing = db
      .prepare('SELECT * FROM quotes WHERE seller_id = ? AND request_id = ?')
      .get(identity.subjectId, requestId);
    const replay = idempotentReply(
      existing && {
        payload: {
          sourceSiteId: existing.source_site_id,
          exWorksFenPerTon: existing.ex_works_fen_per_ton,
          supplyKg: existing.supply_kg,
          pickupModes: existing.pickup_modes,
          deliverBy: existing.deliver_by ?? null,
          expiresAt: existing.expires_at,
          relatedQuoteId: existing.related_quote_id ?? null,
        },
        // 首次结果 = 创建时刻快照（remaining 从 supply 起步、状态 ACTIVE），
        // 不随后续扣减/作废漂移，保证重放与首次响应一致。
        result: {
          ...quoteView(existing),
          remainingKg: existing.supply_kg,
          status: 'ACTIVE',
          voidedAt: null,
        },
      },
      payload,
      true,
    );
    if (replay) return replay;

    const site = db
      .prepare('SELECT id, status FROM source_sites WHERE id = ? AND seller_id = ?')
      .get(sourceSiteId, identity.subjectId);
    if (!site) throw new TradingError(403, 'FORBIDDEN', '货源地不存在或不属于本卖家，请重新选择。');
    if (site.status !== 'ENABLED')
      throw new TradingError(409, 'SOURCE_DISABLED', '货源地已停用，不能发布新报价。');
    if (relatedQuoteId != null) {
      const related = db
        .prepare('SELECT id, status FROM quotes WHERE id = ? AND seller_id = ?')
        .get(relatedQuoteId, identity.subjectId);
      if (!related) throw new TradingError(404, 'NOT_FOUND', '关联的原报价不存在或不属于本卖家。');
      if (related.status !== 'VOIDED')
        throw new TradingError(409, 'INVALID_STATE', '作废并重发须先作废原报价，再携带关联发布。');
    }

    const id = 'quote-' + randomUUID();
    const createdAt = new Date().toISOString();
    db.prepare(
      `
      INSERT INTO quotes
        (id, seller_id, source_site_id, ex_works_fen_per_ton, supply_kg, remaining_kg,
         pickup_modes, deliver_by, expires_at, status, related_quote_id, request_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?, ?)
    `,
    ).run(
      id,
      identity.subjectId,
      sourceSiteId,
      exWorksFenPerTon,
      supplyKg,
      supplyKg,
      payload.pickupModes,
      deliverBy,
      expiresAt,
      relatedQuoteId,
      requestId,
      createdAt,
    );
    const row = db.prepare('SELECT * FROM quotes WHERE id = ?').get(id);
    return { status: 201, body: quoteView(row) };
  });
  sendJson(status, body);
  return true;
}

// ---------- 作废与作废并重发 ----------

function voidQuote({ db, identity, query, sendJson }, quoteId) {
  requireRole(identity, 'seller');
  const reissue = query.get('reissue') === '1';
  const { status, body } = writeTransaction(db, () => {
    const row = db
      .prepare('SELECT * FROM quotes WHERE id = ? AND seller_id = ?')
      .get(quoteId, identity.subjectId);
    if (!row) throw new TradingError(404, 'NOT_FOUND', '报价不存在或不属于本卖家。请刷新后重试。');
    // 重复作废按重放处理：返回当前结果，不重复生效；voided_at 仅首次作废写入。
    if (row.status !== 'VOIDED') {
      const voidedAt = new Date().toISOString();
      db.prepare("UPDATE quotes SET status = 'VOIDED', voided_at = ? WHERE id = ?").run(
        voidedAt,
        quoteId,
      );
      row.status = 'VOIDED';
      row.voided_at = voidedAt;
    }
    const result = { quote: quoteView(row) };
    if (reissue)
      result.reissue = {
        sourceSiteId: row.source_site_id,
        exWorksFenPerTon: row.ex_works_fen_per_ton,
        supplyKg: row.supply_kg,
        pickupModes: row.pickup_modes,
        deliverBy: row.deliver_by,
        expiresAt: row.expires_at,
        relatedQuoteId: row.id,
      };
    return { status: 200, body: result };
  });
  sendJson(status, body);
  return true;
}

// ---------- 合同摘要（复用 currentContracts 派生，禁止直读 status 列） ----------

// readBootstrap 内部经由 currentContracts 派生当前合同状态（ACTIVE/EXPIRED/INVALID），
// 这里只按合同 id 补充允差列，绝不直读 contracts.status。
function contractSummary(db, authorization) {
  const workspace = readBootstrap(db, authorization);
  const contract = workspace?.contract;
  if (!contract) return null;
  const { tolerance_bp: toleranceBp } = db
    .prepare('SELECT tolerance_bp FROM contracts WHERE id = ?')
    .get(contract.id);
  const lossBearer =
    contract.settlementBasis === 'LOADED_WEIGHT'
      ? 'buyer'
      : contract.settlementBasis === 'UNLOADED_WEIGHT'
        ? 'seller'
        : null;
  return {
    id: contract.id,
    status: contract.status,
    expiresAt: contract.expiresAt,
    settlementBasis: contract.settlementBasis,
    toleranceBp: toleranceBp ?? null,
    lossBearer,
    lossNote:
      lossBearer === 'buyer'
        ? '按装结算：途损由买家承担。'
        : lossBearer === 'seller'
          ? '按卸结算：途损由卖家承担。'
          : '合同未明确结算口径，请联系运营。',
  };
}

function readContract({ db, request, identity, sendJson }) {
  requireRole(identity, 'buyer');
  const contract = contractSummary(db, request.headers.authorization);
  if (!contract) throw new TradingError(404, 'NOT_FOUND', '未找到课堂合同，请联系运营同学。');
  sendJson(200, { contract });
  return true;
}

// ---------- 按站查价 ----------

// 五类灰显原因（R1.1/R1.2），按固定优先级取其一；报价不隐藏。
const unavailableMessages = {
  QUOTE_VOIDED: '报价已作废，卖家可能已重发新价。',
  SOURCE_DISABLED: '货源地已停用，暂不可下单。',
  ROUTE_UNAVAILABLE: '该货源地到所选收货站暂无可用线路。',
  QUOTE_EXPIRED: '报价已过有效期，不能再下新单。',
  SUPPLY_NOT_ENOUGH: '剩余可供量不足，暂不可下单。',
};

function buyerQuotes(context) {
  const { db, request, identity, query, sendJson } = context;
  const deliveryAddressId = query.get('deliveryAddressId');
  if (!deliveryAddressId)
    throw new TradingError(400, 'INVALID_INPUT', '请先选择收货站，再按站查看报价。');
  const address = db
    .prepare(
      "SELECT id, name FROM delivery_addresses WHERE id = ? AND buyer_id = ? AND status = 'APPROVED'",
    )
    .get(deliveryAddressId, identity.subjectId);
  if (!address)
    throw new TradingError(404, 'NOT_FOUND', '收货站不存在或不属于本买家。请刷新后重试。');

  const contract = contractSummary(db, request.headers.authorization);
  // 合同摘要按卖家匹配（课堂预置单卖家；其他卖家报价暂无合同摘要）。只读 seller_id，不读 status。
  const contractSellerId = contract
    ? db.prepare('SELECT seller_id FROM contracts WHERE id = ?').get(contract.id)?.seller_id
    : null;
  const now = Date.now();
  const rows = db
    .prepare(
      `
      SELECT q.*, s.name AS source_site_name, s.status AS source_status, sel.name AS seller_name
        FROM quotes q
        JOIN source_sites s ON s.id = q.source_site_id
        JOIN sellers sel ON sel.id = q.seller_id
       ORDER BY q.created_at, q.id
    `,
    )
    .all();
  const findRoute = db.prepare(
    "SELECT freight_fen_per_ton FROM routes WHERE source_site_id = ? AND delivery_address_id = ? AND status = 'ENABLED'",
  );

  const quotes = rows.map((row) => {
    const route = findRoute.get(row.source_site_id, deliveryAddressId);
    const freightFenPerTon = route ? route.freight_fen_per_ton : null;
    const expired = Date.parse(row.expires_at) <= now;
    const supportsSelfPickup = row.pickup_modes !== 'DELIVERY';

    // R1.2 可选充要条件：未过期 ∧ 货源地 ENABLED ∧ 线路 ENABLED ∧ remaining > 0 ∧ 未作废。
    const reason =
      row.status === 'VOIDED'
        ? 'QUOTE_VOIDED'
        : row.source_status !== 'ENABLED'
          ? 'SOURCE_DISABLED'
          : !route
            ? 'ROUTE_UNAVAILABLE'
            : expired
              ? 'QUOTE_EXPIRED'
              : row.remaining_kg <= 0
                ? 'SUPPLY_NOT_ENOUGH'
                : null;

    // 三行价格：自提专属报价运价恒 0、到站价=出厂价（R8.2）；
    // DELIVERY/BOTH 顶层展示配送口径，BOTH 另附自提口径。
    const selfPickupOnly = row.pickup_modes === 'SELF_PICKUP';
    const deliveryFreight = selfPickupOnly ? 0 : freightFenPerTon;
    const item = {
      ...quoteView(row),
      sellerName: row.seller_name,
      sourceSiteName: row.source_site_name,
      sourceStatus: row.source_status,
      freightFenPerTon: deliveryFreight,
      deliveredFenPerTon:
        deliveryFreight == null ? null : row.ex_works_fen_per_ton + deliveryFreight,
      selectable: reason === null,
      unavailableReason: reason,
      unavailableMessage: reason ? unavailableMessages[reason] : null,
      contract: contract && row.seller_id === contractSellerId ? contract : null,
      selfPickup: null,
    };
    if (supportsSelfPickup) {
      // R1.7 自提比价锚点：该线路配送运价（无可用线路时为 null）。
      item.selfPickup = {
        freightFenPerTon: 0,
        deliveredFenPerTon: row.ex_works_fen_per_ton,
        deliveryFreightAnchorFenPerTon: freightFenPerTon,
        anchorNote:
          freightFenPerTon == null
            ? null
            : '配送含运费 ' + freightFenPerTon / 100 + ' 元/吨，自提找车成本低于此则更省。',
      };
    }
    return item;
  });

  // 默认到站价升序；无法核价的排在最后，同价按发布时间先后。
  quotes.sort((a, b) => {
    const key = (q) => q.deliveredFenPerTon ?? Number.MAX_SAFE_INTEGER;
    return key(a) - key(b) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);
  });
  sendJson(200, { deliveryAddressId, deliveryAddressName: address.name, contract, quotes });
  return true;
}

function listQuotes(context) {
  const { db, identity, sendJson } = context;
  if (identity.role === 'buyer') return buyerQuotes(context);
  if (identity.role === 'seller') {
    // 卖家回读自己的全部报价（发布后刷新仍在，R1.3）。
    const quotes = db
      .prepare('SELECT * FROM quotes WHERE seller_id = ? ORDER BY created_at DESC, id DESC')
      .all(identity.subjectId)
      .map(quoteView);
    sendJson(200, { quotes });
    return true;
  }
  throw new TradingError(403, 'FORBIDDEN', '当前角色无权查看报价。');
}

// ---------- 可供量扣减/回补助手（供订单模块在同一事务内调用） ----------

function quoteForSupply(db, quoteId) {
  const row = db
    .prepare('SELECT id, supply_kg, remaining_kg FROM quotes WHERE id = ?')
    .get(quoteId);
  if (!row) throw new TradingError(404, 'NOT_FOUND', '报价不存在。请刷新后重试。');
  return row;
}

function supplyQuantity(quantityKg) {
  if (!Number.isSafeInteger(quantityKg) || quantityKg <= 0)
    throw new TradingError(422, 'INVALID_INPUT', '数量必须为正的安全整数千克。');
  return quantityKg;
}

// 下单成功扣减可供量：UPDATE 自带 remaining >= quantity 守卫，允许恰好买断到 0。
// 必须在调用方 BEGIN IMMEDIATE 事务内执行；不足 409 SUPPLY_NOT_ENOUGH、缺记录 404。
// 返回 { quoteId, remainingKg }（扣减后的余量）。
export function deductSupply(db, quoteId, quantityKg) {
  supplyQuantity(quantityKg);
  quoteForSupply(db, quoteId);
  const { changes } = db
    .prepare('UPDATE quotes SET remaining_kg = remaining_kg - ? WHERE id = ? AND remaining_kg >= ?')
    .run(quantityKg, quoteId, quantityKg);
  if (changes === 0)
    throw new TradingError(409, 'SUPPLY_NOT_ENOUGH', '剩余可供量不足，请调整采购量或另选报价。');
  return {
    quoteId,
    remainingKg: db.prepare('SELECT remaining_kg FROM quotes WHERE id = ?').get(quoteId)
      .remaining_kg,
  };
}

// 拒单/撤单回补可供量：UPDATE 自带 remaining + quantity <= supply 守卫，防重复回补。
// 必须在调用方 BEGIN IMMEDIATE 事务内执行；越界 409 INVALID_STATE、缺记录 404。
// 返回 { quoteId, remainingKg }（回补后的余量）。
export function restoreSupply(db, quoteId, quantityKg) {
  supplyQuantity(quantityKg);
  quoteForSupply(db, quoteId);
  const { changes } = db
    .prepare(
      'UPDATE quotes SET remaining_kg = remaining_kg + ? WHERE id = ? AND remaining_kg + ? <= supply_kg',
    )
    .run(quantityKg, quoteId, quantityKg);
  if (changes === 0)
    throw new TradingError(409, 'INVALID_STATE', '回补数量超过可供量上限，疑似重复回补。');
  return {
    quoteId,
    remainingKg: db.prepare('SELECT remaining_kg FROM quotes WHERE id = ?').get(quoteId)
      .remaining_kg,
  };
}
