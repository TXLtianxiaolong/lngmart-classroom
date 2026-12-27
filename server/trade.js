import { randomUUID } from 'node:crypto';
import { findIdentity, readBootstrap, readWorkspace } from './bootstrap.js';

class TradeError extends Error {
  constructor(status, code, message) {
    super(message);
    Object.assign(this, { status, code });
  }
}

function invalid(message) {
  throw new TradeError(400, 'INVALID_INPUT', message);
}

function conflict(message) {
  throw new TradeError(409, 'CONFLICT', message);
}

function forbid() {
  throw new TradeError(403, 'FORBIDDEN', '当前课堂身份无权进行此操作。');
}

function missing() {
  throw new TradeError(404, 'NOT_FOUND', '记录不存在或当前身份不可查看。');
}

function string(value, label, limit = 120) {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.trim().length > limit ||
    /[\p{Cc}]/u.test(value)
  ) {
    invalid('请填写有效的' + label + '。');
  }
  return value.trim();
}

function positive(value, label) {
  if (!Number.isSafeInteger(value) || value <= 0) invalid('请填写有效的' + label + '。');
  return value;
}

function future(value, label) {
  if (
    typeof value !== 'string' ||
    !Number.isFinite(Date.parse(value)) ||
    Date.parse(value) <= Date.now()
  ) {
    invalid(label + '必须晚于当前时间。');
  }
  return new Date(value).toISOString();
}

const timestamp = () => new Date().toISOString();

function charge(unit, kg) {
  const result = Number((BigInt(unit) * BigInt(kg) + 500n) / 1000n);
  return positive(result, '货款');
}

async function body(request) {
  if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new TradeError(415, 'UNSUPPORTED_MEDIA_TYPE', '请提交 JSON 格式的业务资料。');
  }
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > 3_000_000) throw new TradeError(413, 'TOO_LARGE', '提交资料过大。');
    chunks.push(chunk);
  }
  let data;
  try {
    data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    invalid('无法读取提交的资料');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) invalid('请提交有效的业务资料');
  return data;
}

function transaction(db, write) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = write();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function quoteOptions(db, workspace, addressId) {
  const address = workspace.deliveryAddresses.find(({ id }) => id === addressId);
  if (!address) missing();
  if (workspace.buyer.status !== 'APPROVED' || workspace.contract?.status !== 'ACTIVE') return [];
  return db
    .prepare(
      `
    SELECT q.id, q.expires_at AS expiresAt, q.price_fen AS priceFenPerTon,
           r.freight_fen_per_ton AS freightFenPerTon, s.name AS sourceSiteName,
           s.seller_id AS sellerId, q.price_fen + r.freight_fen_per_ton AS deliveredFenPerTon
      FROM quotes q
      JOIN source_sites s ON s.id = q.source_id
      JOIN routes r ON r.source_site_id = s.id
      JOIN contracts c ON c.id = ? AND c.seller_id = s.seller_id
     WHERE q.expires_at > ? AND s.status = 'ENABLED'
       AND r.delivery_address_id = ? AND r.status = 'ENABLED'
     ORDER BY deliveredFenPerTon, q.created_at DESC, q.id
  `,
    )
    .all(workspace.contract.id, timestamp(), addressId)
    .filter(({ deliveredFenPerTon }) => Number.isSafeInteger(deliveredFenPerTon));
}

function listQuotes(db, identity, params, authorization) {
  if (identity.role === 'buyer') {
    return {
      quotes: quoteOptions(
        db,
        readBootstrap(db, authorization),
        params.get('deliveryAddressId'),
      ).map(
        ({
          id,
          expiresAt,
          priceFenPerTon,
          freightFenPerTon,
          sourceSiteName,
          deliveredFenPerTon,
        }) => ({
          id,
          expiresAt,
          priceFenPerTon,
          freightFenPerTon,
          sourceSiteName,
          deliveredFenPerTon,
        }),
      ),
    };
  }
  if (identity.role !== 'seller') forbid();
  return {
    quotes: db
      .prepare(
        `
    SELECT q.id, q.source_id AS sourceSiteId, s.name AS sourceSiteName,
           q.price_fen AS priceFenPerTon, q.expires_at AS expiresAt
      FROM quotes q JOIN source_sites s ON s.id = q.source_id
     WHERE s.seller_id = ? ORDER BY q.created_at DESC, q.id
  `,
      )
      .all(identity.subjectId),
  };
}

function publish(db, sellerId, data) {
  const sourceId = string(data.sourceSiteId, '货源地');
  const price = positive(data.priceFenPerTon, '出厂单价');
  const expires = future(data.expiresAt, '有效截止时间');
  if (
    !db
      .prepare("SELECT 1 FROM source_sites WHERE id=? AND seller_id=? AND status='ENABLED'")
      .get(sourceId, sellerId)
  ) {
    invalid('请选择本企业启用的货源地');
  }
  const id = randomUUID();
  db.prepare('INSERT INTO quotes VALUES (?, ?, ?, ?, ?)').run(
    id,
    sourceId,
    price,
    expires,
    timestamp(),
  );
  return { id };
}

function accountForBuyer(db, buyerId) {
  const account = db.prepare('SELECT * FROM accounts WHERE buyer_id=?').get(buyerId);
  if (!account || account.status !== 'ACTIVE') conflict('企业账户暂不可用。');
  return account;
}

function funds(db, account, kind, amount, { orderId = null, paymentRef = null }) {
  const total = account.total_fen + (kind === 'DEPOSIT' ? amount : kind === 'DEBIT' ? -amount : 0);
  const reserved =
    account.reserved_fen + (kind === 'FREEZE' ? amount : kind === 'RELEASE' ? -amount : 0);
  if (
    !Number.isSafeInteger(total) ||
    !Number.isSafeInteger(reserved) ||
    reserved < 0 ||
    total < reserved
  ) {
    conflict('账户余额无法完成此操作。');
  }
  db.prepare('UPDATE accounts SET total_fen=?, reserved_fen=? WHERE id=?').run(
    total,
    reserved,
    account.id,
  );
  const { lastInsertRowid: id } = db
    .prepare(
      `
    INSERT INTO trade_ledger (account_id, order_id, payment_ref, kind, amount_fen, total_fen, reserved_fen, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `,
    )
    .run(account.id, orderId, paymentRef, kind, amount, total, reserved, timestamp());
  return { id, account: { ...account, total_fen: total, reserved_fen: reserved } };
}

function deposit(db, data) {
  const paymentRef = string(data.paymentRef, '付款单号');
  const buyerId = string(data.buyerId, '买家企业');
  const amount = positive(data.amountFen, '到账金额');
  const existing = db
    .prepare(
      `
    SELECT l.id, a.buyer_id, l.amount_fen FROM trade_ledger l
    JOIN accounts a ON a.id=l.account_id WHERE l.payment_ref=?
  `,
    )
    .get(paymentRef);
  if (existing) {
    if (existing.buyer_id !== buyerId || existing.amount_fen !== amount)
      conflict('付款单号已使用，请核对原到账记录。');
    return { id: existing.id };
  }
  const { id } = funds(db, accountForBuyer(db, buyerId), 'DEPOSIT', amount, { paymentRef });
  return { id };
}

function ledger(db, params) {
  const paymentRef = params.get('paymentRef')?.trim() || null;
  const orderId = params.get('orderId')?.trim() || null;
  return {
    entries: db
      .prepare(
        `
    SELECT l.id, l.kind, l.amount_fen AS amountFen, l.order_id AS orderId,
           l.payment_ref AS paymentRef, a.buyer_id AS buyerId, b.name AS buyerName,
           l.total_fen AS totalFen, l.reserved_fen AS reservedFen, l.created_at AS createdAt
      FROM trade_ledger l JOIN accounts a ON a.id=l.account_id JOIN buyers b ON b.id=a.buyer_id
     WHERE (? IS NULL OR l.payment_ref=?) AND (? IS NULL OR l.order_id=?)
     ORDER BY l.id DESC LIMIT 200
  `,
      )
      .all(paymentRef, paymentRef, orderId, orderId),
  };
}

function createOrder(db, workspace, data) {
  const buyerId = workspace.identity.subjectId;
  const requestKey = string(data.requestKey, '提交标识');
  const quoteId = string(data.quoteId, '报价');
  const addressId = string(data.deliveryAddressId, '收货地');
  const quantity = positive(data.quantityKg, '采购重量');
  const givenPrice = positive(data.deliveredFenPerTon, '到站单价');
  const arrivalValue = string(data.arrivalAt, '要求到站时间');
  const fingerprint = JSON.stringify([quoteId, addressId, quantity, givenPrice, arrivalValue]);
  const prior = db
    .prepare('SELECT id,request_body FROM orders WHERE buyer_id=? AND request_key=?')
    .get(buyerId, requestKey);
  if (prior) {
    if (prior.request_body !== fingerprint) conflict('提交标识已用于另一份订单。');
    return { id: prior.id };
  }
  const arrival = future(arrivalValue, '要求到站时间');
  const quote = quoteOptions(db, workspace, addressId).find(({ id }) => id === quoteId);
  if (!quote || quote.deliveredFenPerTon !== givenPrice) conflict('报价或运费已变化，请重新查价。');
  const basis = workspace.contract.settlementBasis;
  if (!['LOADED_WEIGHT', 'UNLOADED_WEIGHT'].includes(basis)) conflict('合同尚未约定结算方式。');
  const account = accountForBuyer(db, buyerId);
  const expected = charge(givenPrice, quantity);
  const shortfall = expected - (account.total_fen - account.reserved_fen);
  if (shortfall > 0) conflict('可用余额不足，尚差 ' + (shortfall / 100).toFixed(2) + ' 元。');
  const address = workspace.deliveryAddresses.find(({ id }) => id === addressId);
  const id = randomUUID();
  db.prepare(
    `
    INSERT INTO orders (id,buyer_id,seller_id,quote_id,address_id,account_id,request_key,request_body,
      buyer_name,source_name,address_name,address_text,quantity_kg,arrival_at,price_fen,freight_fen,
      expected_fen,basis,status,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'PENDING',?)
  `,
  ).run(
    id,
    buyerId,
    quote.sellerId,
    quoteId,
    addressId,
    account.id,
    requestKey,
    fingerprint,
    workspace.buyer.name,
    quote.sourceSiteName,
    address.name,
    address.address,
    quantity,
    arrival,
    quote.priceFenPerTon,
    quote.freightFenPerTon,
    expected,
    basis,
    timestamp(),
  );
  funds(db, account, 'FREEZE', expected, { orderId: id });
  return { id };
}

function orderColumn(identity) {
  if (identity.role === 'seller') return 'seller_id';
  if (identity.role === 'buyer') return 'buyer_id';
  forbid();
}

function orderRow(db, identity, id) {
  const order = db
    .prepare('SELECT * FROM orders WHERE id=? AND ' + orderColumn(identity) + '=?')
    .get(id, identity.subjectId);
  if (!order) missing();
  return order;
}

function orderViews(db, identity, id) {
  const column = orderColumn(identity);
  const rows = db
    .prepare(
      `
    SELECT o.id, o.status, o.buyer_name AS buyerName, o.source_name AS sourceSiteName,
           o.address_name AS deliveryAddressName, o.address_text AS deliveryAddress,
           o.quantity_kg AS quantityKg, o.arrival_at AS arrivalAt, o.price_fen AS priceFenPerTon,
           o.freight_fen AS freightFenPerTon, o.price_fen+o.freight_fen AS deliveredFenPerTon,
           o.expected_fen AS expectedFen, o.basis AS settlementBasis, o.version,
           o.reject_reason AS rejectReason, o.return_reason AS returnReason,
           v.loaded_kg AS loadedKg, v.unloaded_kg AS unloadedKg,
           v.settlement_kg AS settlementKg, v.settlement_fen AS settlementFen,
           CASE WHEN o.status='SELLER_CONFIRM'
             THEN MAX(0, v.settlement_fen-o.expected_fen-(a.total_fen-a.reserved_fen))
             ELSE 0 END AS shortfallFen
      FROM orders o JOIN accounts a ON a.id=o.account_id
      LEFT JOIN delivery_versions v ON v.order_id=o.id AND v.version=o.version
     WHERE o.${column}=? AND (? IS NULL OR o.id=?) ORDER BY o.created_at DESC, o.id
  `,
    )
    .all(identity.subjectId, id, id);
  if (id) {
    if (!rows.length) missing();
    return rows[0];
  }
  return { orders: rows };
}

function proof(value) {
  const types = ['image/png', 'image/jpeg', 'application/pdf'];
  const name = string(value?.name, '磅单文件名', 180);
  if (
    !types.includes(value?.type) ||
    typeof value.base64 !== 'string' ||
    value.base64.length > 1_398_104
  ) {
    invalid('请上传不超过 1 MiB 的 PNG、JPEG 或 PDF 磅单。');
  }
  const bytes = Buffer.from(value.base64, 'base64');
  if (!bytes.length || bytes.length > 1_048_576 || bytes.toString('base64') !== value.base64)
    invalid('磅单文件编码无效。');
  const signatures = {
    'image/png': Buffer.from('89504e470d0a1a0a', 'hex'),
    'image/jpeg': Buffer.from('ffd8ff', 'hex'),
    'application/pdf': Buffer.from('%PDF-'),
  };
  if (!bytes.subarray(0, signatures[value.type].length).equals(signatures[value.type]))
    invalid('磅单内容与文件类型不符。');
  return [name, value.type, bytes];
}

const transitions = {
  accept: ['seller', 'PENDING', 'ACCEPTED'],
  reject: ['seller', 'PENDING', 'REJECTED'],
  start: ['seller', 'ACCEPTED', 'IN_TRANSIT'],
  fulfill: ['seller', 'IN_TRANSIT', 'BUYER_CONFIRM'],
  return: ['buyer', 'BUYER_CONFIRM', 'IN_TRANSIT'],
  'buyer-confirm': ['buyer', 'BUYER_CONFIRM', 'SELLER_CONFIRM'],
  confirm: ['seller', 'SELLER_CONFIRM', 'COMPLETE'],
};

function advance(db, identity, id, action, data) {
  const [role, previous, next] = transitions[action];
  if (identity.role !== role) forbid();
  const order = orderRow(db, identity, id);
  const versioned = ['return', 'buyer-confirm', 'confirm'].includes(action);
  if (versioned && data.version !== order.version) conflict('交货资料已更新，请刷新后再操作。');
  if (action === 'confirm' && order.status === 'COMPLETE') return orderViews(db, identity, id);
  if (order.status !== previous) conflict('当前订单状态不允许该操作，请刷新后重试。');
  if (action === 'reject') {
    const reason = string(data.reason, '拒单原因', 300);
    funds(db, accountForBuyer(db, order.buyer_id), 'RELEASE', order.expected_fen, { orderId: id });
    db.prepare('UPDATE orders SET reject_reason=? WHERE id=?').run(reason, id);
  }
  if (action === 'fulfill') {
    const loaded = positive(data.loadedKg, '装货重量');
    const unloaded = positive(data.unloadedKg, '卸货重量');
    const settled = order.basis === 'LOADED_WEIGHT' ? loaded : unloaded;
    const amount = charge(order.price_fen + order.freight_fen, settled);
    db.prepare(
      `
      INSERT INTO delivery_versions (order_id,version,loaded_kg,unloaded_kg,settlement_kg,settlement_fen,
        loaded_name,loaded_type,loaded_data,unloaded_name,unloaded_type,unloaded_data,submitted_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
    `,
    ).run(
      id,
      order.version + 1,
      loaded,
      unloaded,
      settled,
      amount,
      ...proof(data.loadedProof),
      ...proof(data.unloadedProof),
      timestamp(),
    );
    db.prepare('UPDATE orders SET version=version+1,return_reason=NULL WHERE id=?').run(id);
  }
  if (action === 'return') {
    const reason = string(data.reason, '退回原因', 300);
    db.prepare(
      'UPDATE delivery_versions SET returned_at=?,return_reason=? WHERE order_id=? AND version=?',
    ).run(timestamp(), reason, id, order.version);
    db.prepare('UPDATE orders SET return_reason=? WHERE id=?').run(reason, id);
  }
  if (action === 'buyer-confirm') {
    db.prepare('UPDATE orders SET buyer_confirmed_at=? WHERE id=?').run(timestamp(), id);
  }
  if (action === 'confirm') {
    const account = accountForBuyer(db, order.buyer_id);
    const { settlement_fen: settlement } = db
      .prepare(
        'SELECT settlement_fen FROM delivery_versions WHERE order_id=? AND version=? AND returned_at IS NULL',
      )
      .get(id, order.version);
    const available = account.total_fen - account.reserved_fen;
    const gap = settlement - order.expected_fen - available;
    if (gap > 0) conflict('本单尚需补款 ' + (gap / 100).toFixed(2) + ' 元。请到账后重试。');
    // Keep the release and debit atomic, and expose their individual balances to the ledger.
    const release = funds(db, account, 'RELEASE', order.expected_fen, { orderId: id });
    funds(db, release.account, 'DEBIT', settlement, { orderId: id });
    db.prepare('UPDATE orders SET seller_confirmed_at=? WHERE id=?').run(timestamp(), id);
  }
  db.prepare('UPDATE orders SET status=? WHERE id=?').run(next, id);
  return orderViews(db, identity, id);
}

export async function handleTrade(db, request, response, settings, sendJson, sendError) {
  const url = new URL(request.url, 'http://localhost');
  const reset = url.pathname === '/api/trade-reset';
  const match = /^\/api\/(quotes|deposits|orders|ledger)$/.exec(url.pathname);
  const action =
    /^\/api\/orders\/([\w-]+)\/(accept|reject|start|fulfill|return|buyer-confirm|confirm)$/.exec(
      url.pathname,
    );
  const attachment = /^\/api\/orders\/([\w-]+)\/proofs\/(\d+)\/(loaded|unloaded)$/.exec(
    url.pathname,
  );
  const detail = /^\/api\/orders\/([\w-]+)$/.exec(url.pathname);
  if (!match && !action && !attachment && !detail && !reset) return false;
  const path = match?.[1];
  const allowed =
    action || reset || path === 'deposits'
      ? ['POST']
      : ['quotes', 'orders'].includes(path)
        ? ['GET', 'POST']
        : ['GET'];
  try {
    if (!allowed.includes(request.method)) {
      sendError(response, 405, 'METHOD_NOT_ALLOWED', '此请求方法不可用。', {
        Allow: allowed.join(', '),
      });
      return true;
    }
    if (request.method === 'POST' && settings.readOnly)
      throw new TradeError(403, 'READ_ONLY', '当前实例仅供查看。');
    const authorization = request.headers.authorization;
    const identity = findIdentity(db, authorization);
    if (!identity) throw new TradeError(401, 'UNAUTHORIZED', '请选择有效的课堂身份。');
    if (reset) {
      if (identity.role !== 'ops') forbid();
      transaction(db, () => {
        db.exec(
          'DELETE FROM trade_ledger; DELETE FROM delivery_versions; DELETE FROM orders; DELETE FROM quotes',
        );
        db.exec('UPDATE accounts SET total_fen = 0, reserved_fen = 0');
      });
      sendJson(response, 200, { reset: true });
      return true;
    }
    if (attachment) {
      const [, id, version, type] = attachment;
      orderRow(db, identity, id);
      const row = db
        .prepare(
          `
        SELECT ${type}_name AS name, ${type}_type AS type, ${type}_data AS bytes
        FROM delivery_versions WHERE order_id=? AND version=?
      `,
        )
        .get(id, Number(version));
      if (!row) missing();
      const filename = encodeURIComponent(row.name.toWellFormed()).replace(
        /['()*]/g,
        (char) => '%' + char.charCodeAt(0).toString(16),
      );
      response.writeHead(200, {
        'Content-Type': row.type,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Disposition': "attachment; filename*=UTF-8''" + filename,
      });
      response.end(row.bytes);
      return true;
    }
    if (request.method === 'GET') {
      if (path === 'ledger' && identity.role !== 'ops') forbid();
      const result =
        path === 'quotes'
          ? listQuotes(db, identity, url.searchParams, authorization)
          : path === 'ledger'
            ? ledger(db, url.searchParams)
            : orderViews(db, identity, detail?.[1] ?? null);
      sendJson(response, 200, result);
      return true;
    }
    const expectedRole = action
      ? transitions[action[2]][0]
      : { quotes: 'seller', deposits: 'ops', orders: 'buyer' }[path];
    if (identity.role !== expectedRole) forbid();
    const data = await body(request);
    const result = transaction(db, () => {
      if (action) return advance(db, identity, action[1], action[2], data);
      if (path === 'quotes') return publish(db, identity.subjectId, data);
      if (path === 'deposits') return deposit(db, data);
      return createOrder(db, readWorkspace(db, authorization), data);
    });
    sendJson(response, action ? 200 : 201, result);
  } catch (error) {
    if (!(error instanceof TradeError)) throw error;
    sendError(response, error.status, error.code, error.message);
  }
  return true;
}
