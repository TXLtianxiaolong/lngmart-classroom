import { randomUUID } from 'node:crypto';
import { readAudit, reverseDeposit } from './audit.js';
import { bindProofs } from './proofs.js';

export function initTrade(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS trade_quotes (
      id TEXT PRIMARY KEY, sourceId TEXT NOT NULL REFERENCES source_sites(id),
      priceFenPerTon INTEGER NOT NULL CHECK(priceFenPerTon>0), expiresAt TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS trade_orders (
      id TEXT PRIMARY KEY, requestId TEXT NOT NULL,
      buyerId TEXT NOT NULL REFERENCES buyers(id), sellerId TEXT NOT NULL REFERENCES sellers(id),
      quoteId TEXT NOT NULL REFERENCES trade_quotes(id),
      addressId TEXT NOT NULL REFERENCES delivery_addresses(id),
      sourceName TEXT NOT NULL, addressName TEXT NOT NULL,
      weightKg INTEGER NOT NULL, arrivalAt TEXT NOT NULL,
      deliveredFenPerTon INTEGER NOT NULL, estimatedFen INTEGER NOT NULL,
      reservedFen INTEGER NOT NULL DEFAULT 0 CHECK(reservedFen>=0),
      status TEXT NOT NULL DEFAULT '待接单', cancelBy TEXT, version INTEGER NOT NULL DEFAULT 0,
      settledFen INTEGER, UNIQUE(buyerId,requestId)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS trade_records (
      orderId TEXT NOT NULL REFERENCES trade_orders(id), version INTEGER NOT NULL,
      trip TEXT NOT NULL, loadedKg INTEGER NOT NULL, unloadedKg INTEGER NOT NULL,
      loadProof TEXT NOT NULL, unloadProof TEXT NOT NULL, amountFen INTEGER NOT NULL,
      reason TEXT, buyerConfirmed INTEGER NOT NULL DEFAULT 0, sellerConfirmed INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(orderId,version)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS trade_ledger (
      buyerId TEXT NOT NULL REFERENCES buyers(id), orderId TEXT REFERENCES trade_orders(id),
      paymentNo TEXT, version INTEGER, type TEXT NOT NULL, amountFen INTEGER NOT NULL CHECK(amountFen>0),
      createdAt TEXT NOT NULL,
      FOREIGN KEY(orderId,version) REFERENCES trade_records(orderId,version)
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS trade_payment ON trade_ledger(paymentNo) WHERE type='到账';
    CREATE UNIQUE INDEX IF NOT EXISTS trade_once ON trade_ledger(orderId,type) WHERE type IN ('冻结','扣款');
  `);
}

function fail(message, code = 'CONFLICT', status = 409) {
  throw Object.assign(new Error(message), { code, status });
}
function allow(condition) {
  if (!condition) fail('当前身份无权操作该记录。', 'FORBIDDEN', 403);
}
function fields(body, allowed) {
  if (Object.keys(body).some((key) => key !== 'action' && !allowed.includes(key))) {
    fail('包含本操作不支持的字段，请刷新后重试。', 'INVALID_INPUT', 400);
  }
}
function field(value, label) {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.includes('\0') ||
    !value.isWellFormed() ||
    value.length > 1024
  )
    fail(label + '须填写 1 至 1024 个字符。', 'INVALID_INPUT', 400);
  return value.trim();
}
function positive(value, label) {
  if (!Number.isSafeInteger(value) || value <= 0)
    fail(label + '须为有效正整数。', 'INVALID_INPUT', 400);
  return value;
}
function future(value, label) {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(value) ||
    !(Date.parse(value) > Date.now()) ||
    new Date(value).toISOString().slice(0, 19) !== value.slice(0, 19)
  )
    fail('请选择有效的未来' + label + '。', 'INVALID_INPUT', 400);
  return new Date(value).toISOString();
}
function amount(price, kg) {
  // 整数千克按吨计价，最终金额四舍五入到分。
  return positive(Number((BigInt(price) * BigInt(kg) + 500n) / 1000n), '货款（分）');
}
function yuan(fen) {
  const digits = String(fen).padStart(3, '0');
  return digits.slice(0, -2) + '.' + digits.slice(-2) + ' 元';
}

function quotes(db, { role, subjectId }, selection = null) {
  const fields = 'q.id,q.sourceId,s.name AS sourceName,q.priceFenPerTon,q.expiresAt';
  if (role === 'seller')
    return db
      .prepare(
        `SELECT ${fields} FROM trade_quotes q
    JOIN source_sites s ON s.id=q.sourceId WHERE s.seller_id=? ORDER BY q.rowid DESC`,
      )
      .all(subjectId);
  // The order path checks just the requested destination and quote, using the same eligibility rules.
  const selectQuote = selection ? 'AND q.id=? AND d.id=?' : '';
  const now = new Date();
  const today = new Date(now.getTime() + 8 * 3600000).toISOString().slice(0, 10);
  return db
    .prepare(
      `SELECT ${fields},c.settlement_basis AS settlementBasis,s.seller_id AS sellerId,d.name AS addressName,d.id AS addressId,
    r.freight_fen_per_ton AS freightFenPerTon,q.priceFenPerTon+r.freight_fen_per_ton AS deliveredFenPerTon
    FROM trade_quotes q JOIN source_sites s ON s.id=q.sourceId
    JOIN routes r ON r.source_site_id=s.id JOIN delivery_addresses d ON d.id=r.delivery_address_id
    JOIN buyers b ON b.id=d.buyer_id JOIN contracts c ON c.buyer_id=b.id AND c.seller_id=s.seller_id
    WHERE b.id=? AND b.status='APPROVED' AND d.status='APPROVED' AND s.status='ENABLED' AND r.status='ENABLED'
    AND c.status='ACTIVE' AND c.settlement_basis IN ('LOADED_WEIGHT','UNLOADED_WEIGHT') AND date(c.expires_at,'+0 days')=c.expires_at
    AND c.expires_at>=? AND q.expiresAt>? AND q.priceFenPerTon<=9007199254740991-r.freight_fen_per_ton
    ${selectQuote} ORDER BY q.rowid DESC`,
    )
    .all(
      subjectId,
      today,
      now.toISOString(),
      ...(selection ? [selection.quoteId, selection.addressId] : []),
    );
}

export function readTrade(db, identity) {
  if (db.isTransaction) return readSnapshot(db, identity);
  db.exec('BEGIN');
  try {
    const snapshot = readSnapshot(db, identity);
    db.exec('COMMIT');
    return snapshot;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function readSnapshot(db, identity) {
  const { role, subjectId } = identity;
  allow(['ops', 'buyer', 'seller'].includes(role));
  const filter =
    role === 'ops' ? '' : role === 'buyer' ? 'WHERE o.buyerId=?' : 'WHERE o.sellerId=?';
  const orders = db
    .prepare(
      `SELECT o.id,${role === 'buyer' ? 'o.requestId,' : ''}m.settlementBasis,o.buyerId,b.name AS buyerName,o.sourceName,o.addressName,o.quoteId,
    o.weightKg,o.arrivalAt,o.deliveredFenPerTon,o.estimatedFen,o.reservedFen,o.status,o.cancelBy,o.version,o.settledFen
    FROM trade_orders o JOIN order_metering m ON m.orderId=o.id JOIN buyers b ON b.id=o.buyerId ${filter} ORDER BY o.rowid DESC`,
    )
    .all(...(role === 'ops' ? [] : [subjectId]));
  // 运营以确认版本核账，不需要查看原始交货凭证与退回说明。
  const recordFields =
    role === 'ops'
      ? 'version,buyerConfirmed,sellerConfirmed,amountFen'
      : 'version,buyerConfirmed,sellerConfirmed,amountFen,trip,loadedKg,unloadedKg,loadProof,unloadProof,reason';
  const records = db.prepare(
    `SELECT ${recordFields} FROM trade_records WHERE orderId=? ORDER BY version`,
  );
  for (const order of orders) {
    order.records = records.all(order.id).map((record) => ({
      ...record,
      buyerConfirmed: Boolean(record.buyerConfirmed),
      sellerConfirmed: Boolean(record.sellerConfirmed),
    }));
  }
  if (role === 'ops')
    return {
      orders,
      audit: readAudit(db),
      ledger: db
        .prepare(
          'SELECT l.*,b.name AS buyerName FROM trade_ledger l JOIN buyers b ON b.id=l.buyerId ORDER BY l.rowid DESC',
        )
        .all(),
    };
  const offers = quotes(db, identity);
  if (role === 'buyer')
    for (const offer of offers) {
      delete offer.sellerId;
      delete offer.addressName;
    }
  return { orders, quotes: offers };
}

function publish(db, identity, body) {
  allow(identity.role === 'seller');
  fields(body, ['sourceId', 'priceFenPerTon', 'expiresAt']);
  const sourceId = field(body.sourceId, '货源地');
  const site = db.prepare('SELECT seller_id,status FROM source_sites WHERE id=?').get(sourceId);
  allow(site?.seller_id === identity.subjectId);
  if (site.status !== 'ENABLED') fail('货源地已停用，请重新选择。');
  const id = 'Q-' + randomUUID();
  db.prepare('INSERT INTO trade_quotes(id,sourceId,priceFenPerTon,expiresAt) VALUES(?,?,?,?)').run(
    id,
    sourceId,
    positive(body.priceFenPerTon, '出厂价（分/吨）'),
    future(body.expiresAt, '截止时间'),
  );
  return { id };
}

function account(db, buyerId) {
  const row = db
    .prepare("SELECT total_fen,reserved_fen FROM accounts WHERE buyer_id=? AND status='ACTIVE'")
    .get(buyerId);
  if (!row) fail('企业账户不存在或未启用。');
  return row;
}

// All callers run inside the route's BEGIN IMMEDIATE transaction.
function post(
  db,
  buyerId,
  type,
  amountFen,
  order = null,
  paymentNo = null,
  version = order?.version || null,
) {
  positive(amountFen, '流水金额（分）');
  const balance = account(db, buyerId);
  const change = type === '解冻' ? -amountFen : ['冻结', '补冻'].includes(type) ? amountFen : 0;
  const total =
    balance.total_fen + (type === '到账' ? amountFen : type === '扣款' ? -amountFen : 0);
  if (!Number.isSafeInteger(total)) fail('账户金额超出安全范围。');
  const available = total - balance.reserved_fen;
  if (change > available)
    fail('可用余额不足，还差 ' + yuan(change - available) + '。', 'INSUFFICIENT_FUNDS');
  const reserved = balance.reserved_fen + change;
  db.prepare('UPDATE accounts SET total_fen=?,reserved_fen=? WHERE buyer_id=?').run(
    total,
    reserved,
    buyerId,
  );
  if (change) {
    db.prepare('UPDATE trade_orders SET reservedFen=reservedFen+? WHERE id=? AND buyerId=?').run(
      change,
      order.id,
      buyerId,
    );
  }
  db.prepare(
    'INSERT INTO trade_ledger(buyerId,orderId,paymentNo,version,type,amountFen,createdAt) VALUES(?,?,?,?,?,?,?)',
  ).run(buyerId, order?.id ?? null, paymentNo, version, type, amountFen, new Date().toISOString());
}
function recordAt(db, id, version) {
  return db.prepare('SELECT * FROM trade_records WHERE orderId=? AND version=?').get(id, version);
}
function deposit(db, identity, body) {
  allow(identity.role === 'ops');
  fields(body, ['buyerId', 'paymentNo', 'amountFen', 'orderId', 'version']);
  const buyerId = field(body.buyerId, '企业');
  const paymentNo = field(body.paymentNo, '付款单号');
  const amountFen = positive(body.amountFen, '实收金额（分）');
  if (db.prepare("SELECT 1 FROM trade_ledger WHERE type='到账' AND paymentNo=?").get(paymentNo))
    fail('该付款单已登记，请核对流水。', 'DUPLICATE_PAYMENT');
  let order = null;
  const version = body.version ?? null;
  if (body.orderId != null || version != null) {
    order = db
      .prepare('SELECT * FROM trade_orders WHERE id=? AND buyerId=?')
      .get(field(body.orderId, '订单号'), buyerId);
    if (!order || !recordAt(db, order.id, positive(version, '原凭证版本'))?.buyerConfirmed)
      fail('请核对补款企业、订单和原凭证版本。');
  }
  post(db, buyerId, '到账', amountFen, order, paymentNo, version);
  // 到账保留原版本，补冻只关联此刻仍有效的买家确认。
  if (order?.status === '待卖家确认') {
    const current = recordAt(db, order.id, order.version);
    const gap = current.amountFen - order.reservedFen;
    if (current.buyerConfirmed && !current.reason && gap > 0)
      post(db, buyerId, '补冻', Math.min(gap, amountFen), order, paymentNo);
  }
  return { ok: true };
}
function place(db, identity, body) {
  allow(identity.role === 'buyer');
  fields(body, [
    'requestId',
    'settlementBasis',
    'quoteId',
    'addressId',
    'deliveredFenPerTon',
    'weightKg',
    'arrivalAt',
  ]);
  const buyerId = identity.subjectId;
  const requestId = field(body.requestId, '提交标识');
  const existing = db
    .prepare('SELECT id FROM trade_orders WHERE buyerId=? AND requestId=?')
    .get(buyerId, requestId);
  if (existing) fail('此请求已建单，请查看订单 ' + existing.id + '。', 'DUPLICATE_ORDER');
  const weightKg = positive(body.weightKg, '采购重量（千克）');
  const arrivalAt = future(body.arrivalAt, '到站时间');
  const quoteId = field(body.quoteId, '报价编号');
  const addressId = field(body.addressId, '收货地');
  positive(body.deliveredFenPerTon, '到站价（分/吨）');
  const [quote] = quotes(db, identity, { quoteId, addressId });
  if (!quote) fail('报价、合同或线路不可用，请刷新后重新选择。', 'QUOTE_UNAVAILABLE');
  // Old clients only support loaded weight. Never silently change their basis.
  if (
    (body.settlementBasis === undefined ? 'LOADED_WEIGHT' : body.settlementBasis) !==
    quote.settlementBasis
  )
    fail('合同计量约定已变，请刷新报价并重新确认。', 'BASIS_CHANGED');
  const estimatedFen = amount(quote.deliveredFenPerTon, weightKg);
  if (quote.deliveredFenPerTon !== body.deliveredFenPerTon)
    fail(
      '价格已变，到站价 ' +
        yuan(quote.deliveredFenPerTon) +
        '/吨，预计货款 ' +
        yuan(estimatedFen) +
        '，请重新确认。',
      'PRICE_CHANGED',
    );
  const id = 'O-' + randomUUID();
  db.prepare(
    `INSERT INTO trade_orders(id,requestId,buyerId,sellerId,quoteId,addressId,sourceName,addressName,weightKg,arrivalAt,deliveredFenPerTon,estimatedFen)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    id,
    requestId,
    buyerId,
    quote.sellerId,
    quote.id,
    quote.addressId,
    quote.sourceName,
    quote.addressName,
    weightKg,
    arrivalAt,
    quote.deliveredFenPerTon,
    estimatedFen,
  );
  db.prepare('INSERT INTO order_metering(orderId,settlementBasis) VALUES(?,?)').run(
    id,
    quote.settlementBasis,
  );
  post(db, buyerId, '冻结', estimatedFen, { id });
  return { id };
}

function submit(db, order, body) {
  const loadedKg = positive(body.loadedKg, '实装重量（千克）');
  const unloadedKg = positive(body.unloadedKg, '实收重量（千克）');
  order.version++;
  db.prepare(
    `INSERT INTO trade_records(orderId,version,trip,loadedKg,unloadedKg,loadProof,unloadProof,amountFen)
    VALUES(?,?,?,?,?,?,?,?)`,
  ).run(
    order.id,
    order.version,
    field(body.trip, '车次'),
    loadedKg,
    unloadedKg,
    field(body.loadProof, '装货凭证'),
    field(body.unloadProof, '卸货凭证'),
    amount(
      order.deliveredFenPerTon,
      order.settlementBasis === 'UNLOADED_WEIGHT' ? unloadedKg : loadedKg,
    ),
  );
  bindProofs(db, order, body);
  order.status = '待买家确认';
}

function review(db, order, body, role) {
  const { id, buyerId, version, reservedFen } = order;
  const record = recordAt(db, id, version);
  if (body.action === 'return') {
    db.prepare('UPDATE trade_records SET reason=? WHERE orderId=? AND version=?').run(
      field(body.reason, '退回原因'),
      id,
      version,
    );
    order.status = '待更正';
  } else if (role === 'buyer') {
    const excess = reservedFen - Math.max(order.estimatedFen, record.amountFen);
    if (excess > 0) post(db, buyerId, '解冻', excess, order);
    db.prepare('UPDATE trade_records SET buyerConfirmed=1 WHERE orderId=? AND version=?').run(
      id,
      version,
    );
    order.status = '待卖家确认';
  } else {
    if (!record.buyerConfirmed || record.reason) fail('请先由买家确认当前凭证。');
    const balance = account(db, buyerId);
    const shortage = record.amountFen - reservedFen - (balance.total_fen - balance.reserved_fen);
    if (shortage > 0)
      fail('买家可用余额不足，请买家核对余额并补款到账后重试。', 'INSUFFICIENT_FUNDS');
    post(db, buyerId, '解冻', reservedFen, order);
    post(db, buyerId, '扣款', record.amountFen, order);
    db.prepare('UPDATE trade_records SET sellerConfirmed=1 WHERE orderId=? AND version=?').run(
      id,
      version,
    );
    order.status = '已完成';
    order.settledFen = record.amountFen;
  }
}

function progress(db, { role, subjectId }, body) {
  const { action } = body;
  const sellerOnly = ['accept', 'reject', 'dispatch', 'submit'];
  if (![...sellerOnly, 'cancel', 'return', 'confirm'].includes(action))
    fail('未知交易操作。', 'INVALID_INPUT', 400);
  allow(role === 'seller' || (role === 'buyer' && !sellerOnly.includes(action)));
  const extra =
    action === 'submit'
      ? ['trip', 'loadedKg', 'unloadedKg', 'loadProof', 'unloadProof', 'loadFileId', 'unloadFileId']
      : action === 'return'
        ? ['reason']
        : [];
  fields(body, ['orderId', 'version', ...extra]);
  const order = db
    .prepare(
      'SELECT o.*,m.settlementBasis FROM trade_orders o JOIN order_metering m ON o.id=m.orderId WHERE o.id=?',
    )
    .get(field(body.orderId, '订单号'));
  allow(order && (role === 'seller' ? order.sellerId : order.buyerId) === subjectId);
  if (!Number.isSafeInteger(body.version) || body.version < 0)
    fail('请提供有效的订单版本。', 'INVALID_INPUT', 400);
  const expected = {
    accept: ['待接单'],
    reject: ['待接单'],
    dispatch: ['已接单'],
    cancel: ['已接单'],
    submit: ['履约中', '待更正'],
    confirm: [role === 'buyer' ? '待买家确认' : '待卖家确认'],
    return: [role === 'buyer' ? '待买家确认' : '待卖家确认'],
  };
  if (order.version !== body.version || !expected[action].includes(order.status))
    fail('当前订单状态或凭证版本不允许此操作，请刷新。', 'STALE_ORDER');
  switch (action) {
    case 'accept':
      order.status = '已接单';
      break;
    case 'reject':
      order.status = '已拒单';
      post(db, order.buyerId, '解冻', order.reservedFen, order);
      break;
    case 'cancel':
      if (order.cancelBy === role) fail('已申请取消，请等待对方同意。');
      if (order.cancelBy) {
        order.status = '已取消';
        post(db, order.buyerId, '解冻', order.reservedFen, order);
      } else order.cancelBy = role;
      break;
    case 'dispatch':
      order.status = '履约中';
      order.cancelBy = null;
      break;
    case 'submit':
      submit(db, order, body);
      break;
    case 'return':
    case 'confirm':
      review(db, order, body, role);
      break;
  }
  db.prepare('UPDATE trade_orders SET status=?,cancelBy=?,version=?,settledFen=? WHERE id=?').run(
    order.status,
    order.cancelBy,
    order.version,
    order.settledFen,
    order.id,
  );
  return { id: order.id };
}

export function trade(db, identity, body) {
  if (!body || typeof body !== 'object' || Array.isArray(body))
    fail('请提交交易资料。', 'INVALID_INPUT', 400);
  switch (body.action) {
    case 'quote':
      return publish(db, identity, body);
    case 'deposit':
      return deposit(db, identity, body);
    case 'reverse':
      fields(body, ['paymentNo', 'reason']);
      allow(identity.role === 'ops');
      return reverseDeposit(db, identity, body);
    case 'order':
      return place(db, identity, body);
    default:
      return progress(db, identity, body);
  }
}
