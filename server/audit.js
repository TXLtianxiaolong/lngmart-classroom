// The migration and trade router own the transactions. Never edit the original receipt.
export function initAudit(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS trade_reversals (
      paymentNo TEXT PRIMARY KEY,
      reason TEXT NOT NULL,
      operatorId TEXT NOT NULL REFERENCES identities(id),
      createdAt TEXT NOT NULL
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS trade_reversed_once
      ON trade_ledger(paymentNo) WHERE type='冲正';
  `);
}

function reject(message, status = 409, code = 'CONFLICT') {
  throw Object.assign(new Error(message), { status, code });
}

function validText(value, limit) {
  return (
    typeof value === 'string' &&
    value.trim() &&
    value.length <= limit &&
    value.isWellFormed() &&
    !value.includes('\0')
  );
}

export function reverseDeposit(db, identity, body) {
  if (identity.role !== 'ops') reject('仅运营可以冲正到账。', 403, 'FORBIDDEN');
  if (
    Object.keys(body).some((k) => !['action', 'paymentNo', 'reason'].includes(k)) ||
    !validText(body.paymentNo, 1024) ||
    !validText(body.reason, 200)
  ) {
    reject('请提供付款单号及 1 至 200 字的冲正原因，不可改写金额或企业。', 400, 'INVALID_INPUT');
  }
  const paymentNo = body.paymentNo.trim();
  const receipt = db
    .prepare("SELECT * FROM trade_ledger WHERE type='到账' AND paymentNo=?")
    .get(paymentNo);
  if (!receipt) reject('未找到原到账，请核对付款单号。', 404, 'NOT_FOUND');
  if (db.prepare('SELECT 1 FROM trade_reversals WHERE paymentNo=?').get(paymentNo))
    reject('该笔到账已冲正，请勿重复提交。', 409, 'ALREADY_REVERSED');
  if (db.prepare("SELECT 1 FROM trade_ledger WHERE paymentNo=? AND type='补冻'").get(paymentNo))
    reject('款项已用于补冻，不能直接冲正。');
  const { buyerId, amountFen, orderId, version } = receipt;
  const debit = db
    .prepare(
      `UPDATE accounts SET total_fen=total_fen-?
    WHERE buyer_id=? AND status='ACTIVE' AND total_fen-reserved_fen>=?`,
    )
    .run(amountFen, buyerId, amountFen);
  if (debit.changes !== 1) reject('账户不可用或可用余额不足，无法全额冲正。');
  const now = new Date().toISOString();
  db.prepare(
    'INSERT INTO trade_reversals(paymentNo,reason,operatorId,createdAt) VALUES (?,?,?,?)',
  ).run(paymentNo, body.reason.trim(), identity.id, now);
  db.prepare(
    `INSERT INTO trade_ledger(buyerId,orderId,paymentNo,version,type,amountFen,createdAt)
    VALUES (?,?,?,?,'冲正',?,?)`,
  ).run(buyerId, orderId, paymentNo, version, amountFen, now);
  return { ok: true };
}

function checkOrder(order, entries, issues) {
  const report = (message) => issues.push({ orderId: order.id, buyerId: order.buyerId, message });
  const holds = entries.filter((row) => row.type === '冻结');
  const debits = entries.filter((row) => row.type === '扣款');
  if (holds.length !== 1 || holds[0].amountFen !== order.estimatedFen)
    report('建单冻结次数或金额不符');
  let frozen = 0n;
  for (const row of entries) {
    if (row.buyerId !== order.buyerId) report('流水企业与订单不符');
    if (row.type === '冻结' || row.type === '补冻') frozen += BigInt(row.amountFen);
    if (row.type === '解冻') frozen -= BigInt(row.amountFen);
    if (frozen < 0n) report('解冻超出本单已冻结金额');
  }
  if (frozen !== BigInt(order.reservedFen)) report('本单冻结与流水净额不符');
  const closed = ['已完成', '已取消', '已拒单'].includes(order.status);
  if (closed && order.reservedFen !== 0) report('终止订单仍占用冻结');
  if (!closed && order.reservedFen < order.estimatedFen) report('订单冻结不足');
  if (!['LOADED_WEIGHT', 'UNLOADED_WEIGHT'].includes(order.settlementBasis))
    report('缺少成交计量约定');
  if (order.status !== '已完成') {
    if (debits.length || order.settledFen !== null) report('未完成订单已有扣款或结算金额');
    return;
  }
  if (
    debits.length !== 1 ||
    debits[0].amountFen !== order.settledFen ||
    debits[0].version !== order.version
  )
    report('扣款次数、金额或版本与结算不符');
  const kg = order.settlementBasis === 'UNLOADED_WEIGHT' ? order.unloadedKg : order.loadedKg;
  if (
    !kg ||
    !order.buyerConfirmed ||
    !order.sellerConfirmed ||
    order.reason ||
    order.amountFen !== order.settledFen ||
    (BigInt(kg) * BigInt(order.deliveredFenPerTon) + 500n) / 1000n !== BigInt(order.amountFen)
  )
    report('结算与合同计量或最终确认版本不符');
}

// Read inside the same snapshot as the operations ledger. Discrepancies never trigger writes.
export function readAudit(db) {
  const issues = [];
  const reversals = db
    .prepare(
      `SELECT r.*,i.display_name AS operatorName FROM trade_reversals r
        JOIN identities i ON i.id=r.operatorId ORDER BY r.rowid DESC`,
    )
    .all();
  const reversed = new Set(reversals.map((r) => r.paymentNo));
  const orders = db
    .prepare(
      `SELECT o.*,m.settlementBasis,r.loadedKg,r.unloadedKg,r.buyerConfirmed,r.sellerConfirmed,r.reason,r.amountFen
    FROM trade_orders o LEFT JOIN trade_records r ON r.orderId=o.id AND r.version=o.version
    LEFT JOIN order_metering m ON m.orderId=o.id`,
    )
    .all();
  const balances = new Map();
  const byOrder = new Map();
  const credits = new Map();
  const toppedUp = new Set();
  for (const row of db.prepare('SELECT * FROM trade_ledger ORDER BY rowid').iterate()) {
    const balance = balances.get(row.buyerId) ?? { total: 0n, held: 0n };
    const amount = BigInt(row.amountFen);
    if (row.type === '到账') {
      credits.set(row.paymentNo, row);
      balance.total += amount;
    } else if (row.type === '扣款' || row.type === '冲正') balance.total -= amount;
    else if (row.type === '冻结' || row.type === '补冻') balance.held += amount;
    else if (row.type === '解冻') balance.held -= amount;
    else issues.push({ buyerId: row.buyerId, message: '未识别的流水类型' });
    if (row.type === '补冻') {
      // A late payment may carry an older version than the effective top-up.
      const original = credits.get(row.paymentNo);
      if (
        !original ||
        !row.paymentNo ||
        toppedUp.has(row.paymentNo) ||
        original.buyerId !== row.buyerId ||
        original.orderId !== row.orderId ||
        original.amountFen < row.amountFen
      )
        issues.push({
          buyerId: row.buyerId,
          orderId: row.orderId,
          paymentNo: row.paymentNo,
          message: '补冻重复或与原到账不符',
        });
      toppedUp.add(row.paymentNo);
    }
    if (row.type === '冲正') {
      const original = credits.get(row.paymentNo);
      if (
        !reversed.delete(row.paymentNo) ||
        toppedUp.has(row.paymentNo) ||
        !original ||
        original.amountFen !== row.amountFen ||
        original.buyerId !== row.buyerId ||
        original.orderId !== row.orderId ||
        original.version !== row.version
      )
        issues.push({
          buyerId: row.buyerId,
          paymentNo: row.paymentNo,
          message: '冲正与原付款单或操作记录不符',
        });
    }
    balances.set(row.buyerId, balance);
    if (row.orderId) {
      if (!byOrder.has(row.orderId)) byOrder.set(row.orderId, []);
      byOrder.get(row.orderId).push(row);
    } else if (!['到账', '冲正'].includes(row.type))
      issues.push({ buyerId: row.buyerId, message: '订单资金流水缺少订单号' });
  }
  for (const paymentNo of reversed) issues.push({ paymentNo, message: '冲正记录缺少反向流水' });
  for (const order of orders) {
    checkOrder(order, byOrder.get(order.id) ?? [], issues);
    byOrder.delete(order.id);
  }
  for (const orderId of byOrder.keys())
    issues.push({ orderId, message: '订单资金流水没有对应订单' });
  const accounts = db.prepare('SELECT buyer_id,total_fen,reserved_fen FROM accounts').all();
  for (const account of accounts) {
    const buyerId = account.buyer_id;
    const balance = balances.get(buyerId) ?? { total: 0n, held: 0n };
    if (
      balance.total !== BigInt(account.total_fen) ||
      balance.held !== BigInt(account.reserved_fen)
    )
      issues.push({ buyerId, message: '账户总额或冻结与现有流水不符，请核对期初及交易记录' });
    balances.delete(buyerId);
  }
  for (const buyerId of balances.keys())
    issues.push({ buyerId, message: '存在交易流水但没有对应账户' });
  return { issues, reversals, accountCount: accounts.length, orderCount: orders.length };
}
