import { randomUUID } from 'node:crypto';
import { currentContracts } from './bootstrap.js';

export class TradeError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}
function check(ok, message = '请检查填写内容。', status = 400) {
  if (!ok) throw new TradeError(message, status);
}
function positive(n) {
  check(Number.isSafeInteger(n) && n > 0, '金额或重量必须为正数且在允许范围内。');
  return n;
}
function amount(price, kg) {
  return positive(Number((BigInt(price) * BigInt(positive(kg)) + 500n) / 1000n));
}
function future(value) {
  check(typeof value === 'string' && Date.parse(value) > Date.now(), '请选择未来时间。');
  return new Date(value).toISOString();
}
function reference(value) {
  check(
    typeof value === 'string' && /^[\p{L}\p{N}._/-]{1,64}$/u.test(value),
    '单号须为 1 至 64 位字母、数字或 . _ / -。',
  );
  return value;
}
async function body(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    check(size <= 6 * 1024 * 1024, '提交内容过大。', 413);
    chunks.push(chunk);
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (data && typeof data === 'object' && !Array.isArray(data)) return data;
  } catch {
    /* 统一返回输入错误 */
  }
  throw new TradeError('请求内容无效。', 400);
}

function available(db, buyerId, addressId) {
  return db
    .prepare(
      `SELECT q.*,s.name sourceName,s.seller_id sellerId,a.name || ' · ' || a.address destination,
 r.freight_fen_per_ton freightFenPerTon, q.factoryFenPerTon+r.freight_fen_per_ton priceFenPerTon
 FROM trade_quotes q JOIN source_sites s ON q.sourceId=s.id
 JOIN routes r ON r.source_site_id=s.id JOIN delivery_addresses a ON r.delivery_address_id=a.id
 WHERE a.buyer_id=? AND a.id=? AND a.status='APPROVED' AND s.status='ENABLED'
 AND r.status='ENABLED' AND q.factoryFenPerTon<=9007199254740991-r.freight_fen_per_ton
 AND q.expiresAt>? ORDER BY priceFenPerTon`,
    )
    .all(buyerId, addressId, new Date().toISOString());
}
function read(db, { role, subjectId: id }, action, params) {
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  if (role === 'ops' && action === 'ledger') {
    const ref = params.get('reference')?.trim() || '';
    return {
      accounts: all(
        `SELECT a.buyer_id id,b.name,a.total_fen totalFen,a.reserved_fen reservedFen FROM accounts a JOIN buyers b ON a.buyer_id=b.id`,
      ),
      entries: all(
        `SELECT l.*,b.name FROM trade_ledger l JOIN buyers b ON b.id=l.buyerId WHERE ?='' OR reference=? ORDER BY l.rowid DESC`,
        ref,
        ref,
      ),
    };
  }
  if (action === 'quotes' && role === 'seller')
    return {
      sources: all("SELECT id,name FROM source_sites WHERE seller_id=? AND status='ENABLED'", id),
      quotes: all(
        'SELECT q.*,s.name sourceName,s.status FROM trade_quotes q JOIN source_sites s ON s.id=q.sourceId WHERE s.seller_id=? ORDER BY q.rowid DESC',
        id,
      ),
    };
  if (action === 'quotes' && role === 'buyer') {
    const addresses = all(
      "SELECT id,name FROM delivery_addresses WHERE buyer_id=? AND status='APPROVED' ORDER BY id",
      id,
    );
    const addressId = params.get('addressId') ?? addresses[0]?.id ?? '';
    return { addresses, addressId, quotes: available(db, id, addressId) };
  }
  if (role === 'buyer' || role === 'seller') {
    const owner = role === 'buyer' ? 'buyerId' : 'sellerId';
    if (action === 'orders')
      return all('SELECT * FROM trade_orders WHERE ' + owner + '=? ORDER BY rowid DESC', id);
    if (action === 'proofs') {
      const proof = db
        .prepare(
          'SELECT p.* FROM trade_proofs p JOIN trade_orders o ON p.orderId=o.id WHERE o.id=? AND o.' +
            owner +
            '=?',
        )
        .get(params.get('orderId'), id);
      check(proof, '无法查看该凭证。', 403);
      return proof;
    }
  }
  throw new TradeError('无权查看。', 403);
}

function account(db, id) {
  const row = db.prepare("SELECT * FROM accounts WHERE buyer_id=? AND status='ACTIVE'").get(id);
  check(row, '账户不可用。', 409);
  return row;
}
function post(db, id, kind, ref, fen) {
  const a = account(db, id);
  const total = a.total_fen + (kind === 'deposit' ? fen : 0);
  check(Number.isSafeInteger(total), '账户金额超出允许范围。');
  let reserved = a.reserved_fen;
  if (kind === 'reserve') reserved += fen;
  if (kind === 'debit')
    reserved -= db.prepare('SELECT reservedFen FROM trade_orders WHERE id=?').get(ref).reservedFen;
  const balance = total - (kind === 'debit' ? fen : 0);
  check(
    reserved >= 0 && balance >= reserved,
    '可用余额不足，还差 ' + ((reserved - balance) / 100).toFixed(2) + ' 元，请登记到账后重试。',
    409,
  );
  db.prepare('UPDATE accounts SET total_fen=?,reserved_fen=? WHERE id=?').run(
    balance,
    reserved,
    a.id,
  );
  db.prepare('INSERT INTO trade_ledger VALUES (?,?,?,?,?)').run(
    id,
    kind,
    ref,
    fen,
    new Date().toISOString(),
  );
}

function place(db, id, b) {
  const key = reference(b.requestId);
  check(
    !db.prepare('SELECT id FROM trade_orders WHERE buyerId=? AND requestId=?').get(id, key),
    '订单已提交，请查看我的订单。',
    409,
  );
  const q = available(db, id, b.addressId).find((v) => v.id === b.quoteId);
  check(q && q.priceFenPerTon === b.priceFenPerTon, '报价失效或价格已变，请刷新后重新选价。', 409);
  const day = new Date(Date.now() + 28800000).toISOString().slice(0, 10);
  const contract = db
    .prepare(
      `SELECT settlement_basis FROM (${currentContracts}) c JOIN buyers b ON c.buyer_id=b.id
 WHERE b.id=? AND b.status='APPROVED' AND c.seller_id=? AND c.status='ACTIVE'`,
    )
    .get(day, id, q.sellerId);
  check(contract?.settlement_basis, '请先核对采购资质与生效合同。', 409);
  const fen = amount(positive(q.priceFenPerTon), b.quantityKg);
  const orderId = 'LNG-' + randomUUID();
  db.prepare(
    `INSERT INTO trade_orders (id,requestId,buyerId,sellerId,quoteId,addressId,destination,sourceName,arrivalAt,priceFenPerTon,quantityKg,reservedFen,basis,status)
 VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,'pending')`,
  ).run(
    orderId,
    key,
    id,
    q.sellerId,
    q.id,
    b.addressId,
    q.destination,
    q.sourceName,
    future(b.arrivalAt),
    q.priceFenPerTon,
    b.quantityKg,
    fen,
    contract.settlement_basis,
  );
  post(db, id, 'reserve', orderId, fen);
  return { orderId };
}

const steps = {
  accept: ['seller', 'pending', 'accepted'],
  start: ['seller', 'accepted', 'delivering'],
  fulfill: ['seller', 'delivering', 'received'],
  receive: ['buyer', 'received', 'confirmed'],
  settle: ['seller', 'confirmed', 'completed'],
};
function image(value) {
  check(
    typeof value === 'string' && /^data:image\/(png|jpeg);base64,[a-zA-Z0-9+/]+={0,2}$/.test(value),
    '请上传 PNG 或 JPEG 图片。',
  );
  const bytes = Buffer.from(value.split(',')[1], 'base64');
  check(
    bytes.length <= 2097152 &&
      bytes.length > 24 &&
      (value.startsWith('data:image/png')
        ? bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' &&
          bytes.subarray(-8).toString('hex') === '49454e44ae426082'
        : bytes.readUInt16BE() === 65496 && bytes.readUInt16BE(bytes.length - 2) === 65497),
    '凭证图片无效或超过 2 MiB。',
  );
  return value;
}
function advance(db, user, action, b) {
  const [role, from, to] = steps[action];
  const order = db.prepare('SELECT * FROM trade_orders WHERE id=?').get(b.orderId);
  check(user.role === role && order?.[role + 'Id'] === user.subjectId, '无权操作该订单。', 403);
  check(order.status === from, '订单状态已变化，请刷新。', 409);
  if (action === 'fulfill') {
    const kg = order.basis === 'LOADED_WEIGHT' ? positive(b.loadedKg) : positive(b.unloadedKg);
    db.prepare('INSERT INTO trade_proofs VALUES(?,?,?)').run(
      order.id,
      image(b.loadedImage),
      image(b.unloadedImage),
    );
    db.prepare(
      'UPDATE trade_orders SET loadedKg=?,unloadedKg=?,settlementKg=?,settlementFen=? WHERE id=?',
    ).run(
      positive(b.loadedKg),
      positive(b.unloadedKg),
      kg,
      amount(order.priceFenPerTon, kg),
      order.id,
    );
  }
  if (action === 'settle') post(db, order.buyerId, 'debit', order.id, order.settlementFen);
  db.prepare('UPDATE trade_orders SET status=? WHERE id=?').run(to, order.id);
  return { status: to };
}
function write(db, user, action, b) {
  const { role, subjectId: id } = user;
  if (role === 'seller' && action === 'quotes') {
    check(
      db
        .prepare("SELECT id FROM source_sites WHERE id=? AND seller_id=? AND status='ENABLED'")
        .get(b.sourceId, id),
      '请选择自己的启用货源地。',
      403,
    );
    const freight = db
      .prepare(
        'SELECT COALESCE(MAX(freight_fen_per_ton),0) AS max FROM routes WHERE source_site_id=?',
      )
      .get(b.sourceId);
    positive(positive(b.factoryFenPerTon) + freight.max);
    const quoteId = randomUUID();
    db.prepare('INSERT INTO trade_quotes VALUES(?,?,?,?)').run(
      quoteId,
      b.sourceId,
      positive(b.factoryFenPerTon),
      future(b.expiresAt),
    );
    return { quoteId };
  }
  if (role === 'ops' && action === 'deposits') {
    const ref = reference(b.paymentNo?.trim());
    check(
      !db.prepare("SELECT 1 FROM trade_ledger WHERE kind='deposit' AND reference=?").get(ref),
      '付款单已登记，请核对流水。',
      409,
    );
    post(db, b.buyerId, 'deposit', ref, positive(b.amountFen));
    return { paymentNo: ref };
  }
  if (role === 'buyer' && action === 'orders') return place(db, id, b);
  if (Object.hasOwn(steps, action)) return advance(db, user, action, b);
  throw new TradeError('无权执行此操作。', 403);
}

export async function trade(db, request, user) {
  const { pathname, searchParams } = new URL(request.url, 'http://localhost');
  const action = pathname.slice('/api/trade/'.length);
  if (request.method === 'GET') return read(db, user, action, searchParams);
  check(request.method === 'POST', '请求方法无效。', 405);
  const b = await body(request);
  for (const field of ['sourceId', 'buyerId', 'orderId', 'addressId', 'paymentNo'])
    check(b[field] === undefined || typeof b[field] === 'string');
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = write(db, user, action, b);
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    if (error.code === 'ERR_INVALID_ARG_TYPE') throw new TradeError('请填写完整信息。', 400);
    throw error;
  }
}
