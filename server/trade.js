import { createHash, randomUUID } from 'node:crypto';
import { findIdentity } from './bootstrap.js';
import {
  TradeError,
  invalid,
  text,
  yuanToFen,
  tonsToKg,
  amountFen,
  safeInteger,
  instant,
} from './trade-values.js';

const now = () => new Date(Date.now()).toISOString();
const day = (at) => new Date(Date.parse(at) + 28800000).toISOString().slice(0, 10);
const fail = (status, code, message, details) => {
  throw new TradeError(status, code, message, details);
};
const notFound = () => fail(404, 'NOT_FOUND', '记录不存在或不属于当前身份。');
const conflict = (message) => fail(409, 'CONFLICT', message);
export function transaction(db, work) {
  if (work.constructor.name === 'AsyncFunction') throw new TypeError('交易事务必须同步执行。');
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    if (result && typeof result.then === 'function')
      throw new TypeError('交易事务不能返回异步结果。');
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
export function identity(db, authorization) {
  const actor = findIdentity(db, authorization);
  if (!actor) fail(401, 'UNAUTHORIZED', '请选择有效的课堂身份。');
  return actor;
}
function role(actor, ...roles) {
  if (!roles.includes(actor.role)) fail(403, 'FORBIDDEN', '当前角色不能执行此操作。');
}
function fields(data, keys) {
  if (
    !data ||
    typeof data !== 'object' ||
    Array.isArray(data) ||
    Object.keys(data).some((key) => !keys.includes(key))
  )
    invalid('提交字段不正确。');
}
export function account(db, buyerId) {
  const row = db
    .prepare(
      'SELECT id,buyer_id AS buyerId,status,total_fen AS totalFen,reserved_fen AS reservedFen,total_fen-reserved_fen AS availableFen FROM accounts WHERE buyer_id=?',
    )
    .get(buyerId);
  if (!row) conflict('该企业暂无资金账户。');
  return { ...row };
}
function activeAccount(db, buyerId) {
  const result = account(db, buyerId);
  if (result.status !== 'ACTIVE') conflict('资金账户不可用。');
  return result;
}
function entry(db, acc, type, amount, reference, orderId, at) {
  db.prepare(
    'INSERT INTO fund_entries(id,account_id,type,amount_fen,payment_reference,order_id,total_fen,reserved_fen,created_at) VALUES(?,?,?,?,?,?,?,?,?)',
  ).run(randomUUID(), acc.id, type, amount, reference, orderId, acc.totalFen, acc.reservedFen, at);
}
function quoteView(row, at) {
  return {
    id: row.id,
    sellerId: row.seller_id,
    sourceSiteId: row.source_site_id,
    sourceSiteName: row.name,
    factoryFenPerTon: row.factory_fen_per_ton,
    validUntil: row.valid_until,
    createdAt: row.created_at,
    selectable: row.status === 'ENABLED' && row.valid_until > at,
  };
}
export function publishQuote(db, actor, data) {
  role(actor, 'seller');
  fields(data, ['sourceSiteId', 'factoryPriceYuanPerTon', 'validUntil']);
  const price = yuanToFen(data.factoryPriceYuanPerTon);
  const end = instant(data.validUntil, '报价有效期');
  return transaction(db, () => {
    const at = now();
    const source = db
      .prepare('SELECT * FROM source_sites WHERE id=? AND seller_id=?')
      .get(text(data.sourceSiteId, '货源地'), actor.subjectId);
    if (!source) notFound();
    if (source.status !== 'ENABLED') conflict('货源地已停用。');
    if (end <= at) invalid('报价截止时间必须晚于当前时刻。');
    const id = randomUUID();
    db.prepare('INSERT INTO quotes VALUES(?,?,?,?,?,?)').run(
      id,
      actor.subjectId,
      source.id,
      price,
      end,
      at,
    );
    return {
      quote: quoteView(
        db
          .prepare(
            'SELECT q.*,s.name,s.status FROM quotes q JOIN source_sites s ON s.id=q.source_site_id WHERE q.id=?',
          )
          .get(id),
        at,
      ),
    };
  });
}
function buyerAddress(db, actor, id) {
  const row = db
    .prepare('SELECT * FROM delivery_addresses WHERE id=? AND buyer_id=?')
    .get(text(id, '收货地'), actor.subjectId);
  if (!row) notFound();
  if (row.status !== 'APPROVED') conflict('收货地不可用。');
  return row;
}
function contract(db, buyerId, sellerId, at) {
  const row = db
    .prepare(
      `SELECT c.* FROM contracts c JOIN buyers b ON b.id=c.buyer_id WHERE c.buyer_id=? AND c.seller_id=? AND c.status='ACTIVE' AND b.status='APPROVED' AND date(c.expires_at,'+0 days')=c.expires_at AND c.expires_at>=?`,
    )
    .get(buyerId, sellerId, day(at));
  if (!row) conflict('暂无生效的匹配合同。');
  if (!['LOADED_WEIGHT', 'UNLOADED_WEIGHT'].includes(row.settlement_basis))
    conflict('合同计量方式未约定或无法识别。');
  return row;
}
function deliveredQuote(db, actor, quoteId, address, at) {
  const row = db
    .prepare(
      'SELECT q.*,s.name,s.status,r.freight_fen_per_ton,r.status AS route_status FROM quotes q JOIN source_sites s ON s.id=q.source_site_id JOIN routes r ON r.source_site_id=s.id AND r.delivery_address_id=? WHERE q.id=?',
    )
    .get(address.id, quoteId);
  if (!row || row.status !== 'ENABLED' || row.route_status !== 'ENABLED' || row.valid_until <= at)
    conflict('报价已失效、货源停用或本站线路不可用，请重新查价。');
  contract(db, actor.subjectId, row.seller_id, at);
  return deliveredView(row, at);
}
function deliveredView(row, at) {
  return {
    ...quoteView(row, at),
    freightFenPerTon: row.freight_fen_per_ton,
    deliveredFenPerTon: safeInteger(
      BigInt(row.factory_fen_per_ton) + BigInt(row.freight_fen_per_ton),
    ),
    selectable: true,
  };
}
export function listQuotes(db, actor, params) {
  role(actor, 'buyer', 'seller');
  const at = now();
  if (actor.role === 'seller')
    return {
      quotes: db
        .prepare(
          'SELECT q.*,s.name,s.status FROM quotes q JOIN source_sites s ON s.id=q.source_site_id WHERE q.seller_id=? ORDER BY q.created_at DESC,q.id',
        )
        .all(actor.subjectId)
        .map((row) => quoteView(row, at)),
    };
  const address = buyerAddress(db, actor, params.get('deliveryAddressId'));
  const summary = params.get('includeStations') === '1';
  const stations = new Map();
  const quotes = [];
  const routes = db
    .prepare(
      `SELECT a.id AS addressId,s.seller_id AS sellerId, s.id AS sourceId,
   r.freight_fen_per_ton, s.name, s.status,q.id,q.seller_id,q.source_site_id,q.valid_until,q.created_at,q.factory_fen_per_ton
   FROM delivery_addresses a
   LEFT JOIN routes r ON r.delivery_address_id=a.id AND r.status='ENABLED'
   LEFT JOIN source_sites s ON s.id=r.source_site_id AND s.status='ENABLED'
   LEFT JOIN quotes q ON q.source_site_id=s.id AND q.seller_id=s.seller_id
   WHERE a.buyer_id=? AND a.status='APPROVED' AND (?=1 OR a.id=?) ORDER BY a.id,q.created_at DESC,q.id`,
    )
    .all(actor.subjectId, Number(summary), address.id);
  const eligible = new Map();
  for (const row of routes) {
    const station = stations.get(row.addressId) ?? {
      deliveryAddressId: row.addressId,
      count: 0,
      reason: 'NO_ROUTE',
    };
    stations.set(row.addressId, station);
    if (!row.sourceId) continue;
    if (!eligible.has(row.sellerId)) {
      try {
        contract(db, actor.subjectId, row.sellerId, at);
        eligible.set(row.sellerId, true);
      } catch (error) {
        if (!(error instanceof TradeError) || error.status !== 409) throw error;
        eligible.set(row.sellerId, false);
      }
    }
    if (!eligible.get(row.sellerId)) {
      if (station.reason === 'NO_ROUTE') station.reason = 'NO_CONTRACT';
      continue;
    }
    if (!station.count && station.reason !== 'EXPIRED') station.reason = 'UNPUBLISHED';
    if (!row.id) continue;
    if (row.valid_until <= at) {
      if (!station.count) station.reason = 'EXPIRED';
      continue;
    }
    const offer = deliveredView(row, at);
    station.count++;
    station.reason = null;
    if (row.addressId === address.id) quotes.push(offer);
  }
  quotes.sort((a, b) => a.deliveredFenPerTon - b.deliveredFenPerTon);
  return summary ? { quotes, stations: [...stations.values()] } : { quotes };
}
export function deposit(db, actor, data) {
  role(actor, 'ops');
  fields(data, ['buyerId', 'paymentReference', 'amountYuan']);
  const buyerId = text(data.buyerId, '买家');
  const reference = text(data.paymentReference, '付款单号');
  const amount = yuanToFen(data.amountYuan, true);
  return transaction(db, () => {
    const at = now();
    const old = db
      .prepare(
        'SELECT id,buyer_id AS buyerId,payment_reference AS paymentReference,amount_fen AS amountFen,created_at AS createdAt FROM deposits WHERE payment_reference=?',
      )
      .get(reference);
    if (old) {
      if (old.buyerId !== buyerId || old.amountFen !== amount)
        conflict('付款单已登记，买家或金额不一致。');
      return { repeated: true, deposit: { ...old }, account: account(db, buyerId) };
    }
    const acc = activeAccount(db, buyerId);
    acc.totalFen = safeInteger(BigInt(acc.totalFen) + BigInt(amount));
    acc.availableFen = acc.totalFen - acc.reservedFen;
    const record = {
      id: randomUUID(),
      buyerId,
      paymentReference: reference,
      amountFen: amount,
      createdAt: at,
    };
    db.prepare('INSERT INTO deposits VALUES(?,?,?,?,?,?)').run(
      record.id,
      buyerId,
      reference,
      amount,
      actor.id,
      record.createdAt,
    );
    db.prepare('UPDATE accounts SET total_fen=? WHERE id=?').run(acc.totalFen, acc.id);
    entry(db, acc, 'DEPOSIT', amount, reference, null, at);
    return { repeated: false, deposit: record, account: acc };
  });
}
function orderRow(db, actor, id) {
  role(actor, 'buyer', 'seller');
  const row = db.prepare('SELECT * FROM orders WHERE id=?').get(id);
  if (!row || (actor.role === 'buyer' ? row.buyer_id : row.seller_id) !== actor.subjectId)
    notFound();
  return row;
}
function attachments(db, row, actor) {
  const ids = new Set(JSON.parse(row.attachment_ids));
  return db
    .prepare(
      'SELECT id,kind,original_name AS originalName,content_type AS contentType,byte_length AS byteLength FROM order_attachments WHERE order_id=? ORDER BY created_at,id',
    )
    .all(row.id)
    .filter((file) => actor.role === 'seller' || (row.locked_at && ids.has(file.id)))
    .map((file) => ({ ...file }));
}
function draftVersion(row) {
  const snapshot = [
    row.id,
    row.loaded_kg,
    row.unloaded_kg,
    row.settlement_kg,
    JSON.parse(row.attachment_ids).sort(),
  ];
  return createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
}
function checkDraft(row, version) {
  if (version !== draftVersion(row))
    fail(409, 'STALE_DRAFT', '交货资料版本已变化或缺失，请重新读取并核对重量和凭证。');
}
function shortfall(acc, reserved, amount) {
  return Math.max(0, amount - reserved - acc.availableFen);
}
function viewOrder(db, row, actor) {
  return {
    id: row.id,
    orderNumber: row.order_number,
    status: row.status,
    quantityKg: row.quantity_kg,
    requestedArrivalAt: row.requested_arrival_at,
    sourceSiteName: row.source_site_name,
    deliveryRegion: JSON.parse(row.region_json),
    factoryFenPerTon: row.factory_fen_per_ton,
    freightFenPerTon: row.freight_fen_per_ton,
    deliveredFenPerTon: row.delivered_fen_per_ton,
    expectedFen: row.expected_fen,
    settlementBasis: row.settlement_basis,
    loadedKg: row.locked_at || actor.role === 'seller' ? row.loaded_kg : null,
    unloadedKg: row.locked_at || actor.role === 'seller' ? row.unloaded_kg : null,
    settlementKg: row.locked_at || actor.role === 'seller' ? row.settlement_kg : null,
    settlementFen: row.settlement_fen,
    attachments: attachments(db, row, actor),
    attachmentIds: row.locked_at || actor.role === 'seller' ? JSON.parse(row.attachment_ids) : [],
    lockedAt: row.locked_at,
    buyerConfirmedAt: row.buyer_confirmed_at,
    completedAt: row.completed_at,
    createdAt: row.created_at,
    ...(actor.role === 'buyer'
      ? { deliveryAddressId: row.address_id, deliveryAddressName: row.address_name }
      : row.status === 'FULFILLING'
        ? { draftVersion: draftVersion(row) }
        : {}),
  };
}
export function lookupOrder(db, actor, requestId) {
  role(actor, 'buyer');
  const found = db
    .prepare('SELECT order_id FROM order_requests WHERE buyer_id=? AND request_id=?')
    .get(actor.subjectId, text(requestId, '请求标识', 150));
  return found ? readOrder(db, actor, found.order_id) : { order: null };
}
export function readOrder(db, actor, id) {
  const row = orderRow(db, actor, id);
  return {
    order: viewOrder(db, row, actor),
    ...(actor.role === 'seller' && row.status === 'AWAITING_SELLER_CONFIRMATION'
      ? {
          settlementCheck: {
            checkedAt: now(),
            shortfallFen: shortfall(
              account(db, row.buyer_id),
              row.expected_fen,
              row.settlement_fen,
            ),
          },
        }
      : {}),
    ...(actor.role === 'buyer' ? { account: account(db, actor.subjectId) } : {}),
  };
}
export function listOrders(db, actor) {
  role(actor, 'buyer', 'seller');
  const column = actor.role === 'buyer' ? 'buyer_id' : 'seller_id';
  return {
    orders: db
      .prepare(`SELECT * FROM orders WHERE ${column}=? ORDER BY created_at DESC,id`)
      .all(actor.subjectId)
      .map((row) => viewOrder(db, row, actor)),
  };
}
export function createOrder(db, actor, data) {
  role(actor, 'buyer');
  fields(data, [
    'quoteId',
    'deliveryAddressId',
    'quantityTons',
    'requestedArrivalAt',
    'requestId',
    'confirmedFenPerTon',
  ]);
  const quantity = tonsToKg(data.quantityTons),
    arrival = instant(data.requestedArrivalAt, '到站时间'),
    requestId = text(data.requestId, '请求标识', 150),
    quoteId = text(data.quoteId, '报价'),
    addressId = text(data.deliveryAddressId, '收货地');
  const content = JSON.stringify([quoteId, addressId, quantity, arrival]);
  return transaction(db, () => {
    const at = now();
    const old = db
      .prepare('SELECT * FROM order_requests WHERE buyer_id=? AND request_id=?')
      .get(actor.subjectId, requestId);
    if (old) {
      if (old.content !== content) conflict('请求标识已用于不同采购内容。');
      return readOrder(db, actor, old.order_id);
    }
    const address = buyerAddress(db, actor, addressId),
      quote = deliveredQuote(db, actor, quoteId, address, at),
      terms = contract(db, actor.subjectId, quote.sellerId, at),
      acc = activeAccount(db, actor.subjectId),
      expected = amountFen(quote.deliveredFenPerTon, quantity);
    if (
      data.confirmedFenPerTon !== undefined &&
      data.confirmedFenPerTon !== quote.deliveredFenPerTon
    )
      conflict('到站价已变化，请重新查价并确认。');
    if (acc.availableFen < expected)
      fail(409, 'INSUFFICIENT_FUNDS', '可用余额不足，请核对可用余额或联系运营登记到账。', {
        shortfallFen: expected - acc.availableFen,
      });
    const id = randomUUID(),
      number = 'LNG-' + id,
      created = at;
    db.prepare(
      `INSERT INTO orders(id,order_number,buyer_id,seller_id,quote_id,address_id,contract_id,settlement_basis,source_site_name,address_name,region_json,factory_fen_per_ton,freight_fen_per_ton,delivered_fen_per_ton,quantity_kg,requested_arrival_at,expected_fen,status,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      id,
      number,
      actor.subjectId,
      quote.sellerId,
      quoteId,
      addressId,
      terms.id,
      terms.settlement_basis,
      quote.sourceSiteName,
      address.name,
      JSON.stringify({
        province: address.province,
        city: address.city,
        district: address.district,
      }),
      quote.factoryFenPerTon,
      quote.freightFenPerTon,
      quote.deliveredFenPerTon,
      quantity,
      arrival,
      expected,
      'PENDING_ACCEPTANCE',
      created,
    );
    acc.reservedFen = safeInteger(BigInt(acc.reservedFen) + BigInt(expected));
    acc.availableFen = acc.totalFen - acc.reservedFen;
    db.prepare('UPDATE accounts SET reserved_fen=? WHERE id=?').run(acc.reservedFen, acc.id);
    db.prepare('INSERT INTO order_reservations VALUES(?,?,?,NULL)').run(id, acc.id, expected);
    entry(db, acc, 'RESERVE', expected, null, id, at);
    db.prepare('INSERT INTO order_requests VALUES(?,?,?,?)').run(
      actor.subjectId,
      requestId,
      content,
      id,
    );
    return readOrder(db, actor, id);
  });
}
function fulfilling(row) {
  if (row.status !== 'FULFILLING' || row.locked_at)
    conflict('当前状态不能修改交货资料，已提交的资料保持锁定。');
}
export function saveFulfillment(db, actor, id, data) {
  role(actor, 'seller');
  fields(data, ['loadedTons', 'unloadedTons', 'settlementTons', 'attachmentIds', 'draftVersion']);
  return transaction(db, () => {
    const row = orderRow(db, actor, id);
    fulfilling(row);
    checkDraft(row, data.draftVersion);
    const draftWeight = (value) =>
      value === null || value === '' || value === undefined ? null : tonsToKg(value);
    const loaded = draftWeight(data.loadedTons),
      unloaded = draftWeight(data.unloadedTons),
      settlement = draftWeight(data.settlementTons);
    if (
      !Array.isArray(data.attachmentIds) ||
      data.attachmentIds.length > 10 ||
      data.attachmentIds.some((item) => typeof item !== 'string') ||
      new Set(data.attachmentIds).size !== data.attachmentIds.length
    )
      invalid('凭证引用不正确。');
    for (const fileId of data.attachmentIds)
      if (!db.prepare('SELECT id FROM order_attachments WHERE id=? AND order_id=?').get(fileId, id))
        invalid('凭证不存在或不属于本单。');
    db.prepare(
      'UPDATE orders SET loaded_kg=?,unloaded_kg=?,settlement_kg=?,attachment_ids=? WHERE id=?',
    ).run(loaded, unloaded, settlement, JSON.stringify(data.attachmentIds), id);
    return readOrder(db, actor, id);
  });
}
export function orderAction(db, actor, id, action, data = {}) {
  role(actor, action === 'buyer-confirm' ? 'buyer' : 'seller');
  return transaction(db, () => {
    const at = now();
    const row = orderRow(db, actor, id);
    fields(data, action === 'submit-fulfillment' ? ['draftVersion'] : []);
    if (action === 'submit-fulfillment' && (row.status === 'FULFILLING' || row.locked_at))
      checkDraft(row, data.draftVersion);
    const sequence = [
      'PENDING_ACCEPTANCE',
      'ACCEPTED',
      'FULFILLING',
      'AWAITING_BUYER_CONFIRMATION',
      'AWAITING_SELLER_CONFIRMATION',
      'COMPLETED',
    ];
    const from = {
      accept: 0,
      'start-delivery': 1,
      'submit-fulfillment': 2,
      'buyer-confirm': 3,
      'seller-confirm': 4,
    }[action];
    if (from === undefined) notFound();
    if (sequence.indexOf(row.status) > from) return readOrder(db, actor, id);
    if (row.status !== sequence[from]) conflict('订单状态已变化或尚未满足操作顺序，请刷新。');
    if (action === 'submit-fulfillment') {
      fulfilling(row);
      if (!row.loaded_kg || !row.unloaded_kg || !row.settlement_kg)
        invalid('请完整填写装货、卸货和结算重量。');
      const basis = row.settlement_basis === 'LOADED_WEIGHT' ? row.loaded_kg : row.unloaded_kg;
      if (row.settlement_kg !== basis) invalid('结算量与订单合同计量依据不一致。');
      const ids = JSON.parse(row.attachment_ids),
        files = attachments(db, row, actor).filter((file) => ids.includes(file.id));
      if (
        !files.some((file) => file.kind === 'loading') ||
        !files.some((file) => file.kind === 'unloading') ||
        files.length !== ids.length
      )
        invalid('装货、卸货各至少需要一份有效凭证。');
      db.prepare('UPDATE orders SET locked_at=?,settlement_fen=? WHERE id=?').run(
        at,
        amountFen(row.delivered_fen_per_ton, row.settlement_kg),
        id,
      );
    }
    if (action === 'buyer-confirm')
      db.prepare('UPDATE orders SET buyer_confirmed_at=? WHERE id=?').run(at, id);
    if (action === 'seller-confirm') {
      if (!row.locked_at || !row.buyer_confirmed_at) conflict('交货资料尚未锁定或买家未确认。');
      const acc = account(db, row.buyer_id),
        reservation = db.prepare('SELECT * FROM order_reservations WHERE order_id=?').get(id);
      if (!reservation || reservation.released_at || reservation.amount_fen > acc.reservedFen)
        conflict('本单冻结记录不一致。');
      const amount = amountFen(row.delivered_fen_per_ton, row.settlement_kg),
        remaining = acc.reservedFen - reservation.amount_fen;
      const missing = shortfall(acc, reservation.amount_fen, amount);
      if (missing > 0)
        fail(409, 'INSUFFICIENT_FUNDS', '结算余额不足，请补足到账后主动重试。', {
          shortfallFen: missing,
          checkedAt: at,
        });
      acc.totalFen -= amount;
      acc.reservedFen = remaining;
      acc.availableFen = acc.totalFen - remaining;
      db.prepare('UPDATE accounts SET total_fen=?,reserved_fen=? WHERE id=?').run(
        acc.totalFen,
        remaining,
        acc.id,
      );
      db.prepare('UPDATE order_reservations SET released_at=? WHERE order_id=?').run(at, id);
      entry(db, acc, 'DEBIT', amount, null, id, at);
      db.prepare('UPDATE orders SET settlement_fen=?,completed_at=? WHERE id=?').run(
        amount,
        at,
        id,
      );
    }
    db.prepare('UPDATE orders SET status=? WHERE id=?').run(sequence[from + 1], id);
    return readOrder(db, actor, id);
  });
}

export const maxFileBytes = 5 * 1024 * 1024;
export function uploadAttachment(db, actor, id, kind, name, type, content) {
  role(actor, 'seller');
  name = text(name, '文件名', 180);
  if (!['loading', 'unloading'].includes(kind)) invalid('请选择装货或卸货凭证。');
  if (!content.length) invalid('不能上传空文件。');
  if (content.length > maxFileBytes) fail(413, 'TOO_LARGE', '每份凭证最多 5 MiB。');
  const extension = name.split('.').at(-1).toLowerCase();
  const valid =
    (type === 'image/jpeg' &&
      ['jpg', 'jpeg'].includes(extension) &&
      content[0] === 255 &&
      content[1] === 216 &&
      content[2] === 255) ||
    (type === 'image/png' &&
      extension === 'png' &&
      content.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) ||
    (type === 'application/pdf' &&
      extension === 'pdf' &&
      content.subarray(0, 5).toString() === '%PDF-');
  if (!valid)
    fail(415, 'UNSUPPORTED_MEDIA_TYPE', '文件扩展名、类型与内容须为一致的 JPG、PNG 或 PDF。');
  return transaction(db, () => {
    const row = orderRow(db, actor, id);
    fulfilling(row);
    if (
      db
        .prepare('SELECT count(*) AS n FROM order_attachments WHERE order_id=? AND kind=?')
        .get(id, kind).n >= 5
    )
      conflict('每类凭证最多 5 份，请先删除未提交的多余文件。');
    const file = {
      id: randomUUID(),
      kind,
      originalName: name,
      contentType: type,
      byteLength: content.length,
    };
    db.prepare('INSERT INTO order_attachments VALUES(?,?,?,?,?,?,?,?)').run(
      file.id,
      id,
      kind,
      name,
      type,
      content.length,
      content,
      now(),
    );
    return { attachment: file };
  });
}
export function deleteAttachment(db, actor, id, fileId, version) {
  role(actor, 'seller');
  return transaction(db, () => {
    const row = orderRow(db, actor, id);
    fulfilling(row);
    checkDraft(row, version);
    if (
      !db.prepare('DELETE FROM order_attachments WHERE id=? AND order_id=?').run(fileId, id).changes
    )
      notFound();
    const ids = JSON.parse(row.attachment_ids).filter((item) => item !== fileId);
    db.prepare('UPDATE orders SET attachment_ids=? WHERE id=?').run(JSON.stringify(ids), id);
    return readOrder(db, actor, id);
  });
}
export function readAttachment(db, actor, id, fileId) {
  const row = orderRow(db, actor, id);
  if (!attachments(db, row, actor).some((file) => file.id === fileId)) notFound();
  const file = db
    .prepare(
      'SELECT original_name AS originalName,content_type AS contentType,content FROM order_attachments WHERE id=? AND order_id=?',
    )
    .get(fileId, id);
  if (!file) notFound();
  return file;
}
export function ledger(db, actor, params) {
  role(actor, 'ops');
  const where = [],
    args = [];
  for (const [key, column] of [
    ['buyerId', 'a.buyer_id'],
    ['paymentReference', 'e.payment_reference'],
    ['orderNumber', 'o.order_number'],
  ])
    if (params.get(key)) {
      where.push(column + '=?');
      args.push(params.get(key));
    }
  const entries = db
    .prepare(
      `SELECT e.id,e.type,e.amount_fen AS amountFen,e.payment_reference AS paymentReference,o.order_number AS orderNumber,e.order_id AS orderId,a.buyer_id AS buyerId,b.name AS buyerName,e.total_fen AS totalFen,e.reserved_fen AS reservedFen,e.total_fen-e.reserved_fen AS availableFen,e.created_at AS createdAt FROM fund_entries e JOIN accounts a ON a.id=e.account_id JOIN buyers b ON b.id=a.buyer_id LEFT JOIN orders o ON o.id=e.order_id ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY e.created_at DESC,e.rowid DESC`,
    )
    .all(...args)
    .map((row) => ({ ...row }));
  const accounts = db
    .prepare(
      'SELECT a.id,a.buyer_id AS buyerId,b.name AS buyerName,a.status,a.total_fen AS totalFen,a.reserved_fen AS reservedFen,a.total_fen-a.reserved_fen AS availableFen FROM accounts a JOIN buyers b ON b.id=a.buyer_id' +
        (params.get('buyerId') ? ' WHERE a.buyer_id=?' : ''),
    )
    .all(...(params.get('buyerId') ? [params.get('buyerId')] : []))
    .map((row) => ({ ...row }));
  return { entries, accounts };
}
