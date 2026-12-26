import { randomUUID } from 'node:crypto';
import { findIdentity } from './bootstrap.js';

const MAX_DEPOSIT_FEN = 100_000_000_000;
const MAX_BODY_BYTES = 16384;
const ALLOWED_CREATE_FIELDS = ['buyerId', 'paymentNo', 'amountFen'];

export class DepositError extends Error {
  constructor(status, code, message, headers) {
    super(message);
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

function invalid(message) {
  throw new DepositError(400, 'INVALID_INPUT', message);
}

function requireOpsIdentity(db, authorization, forbiddenMessage) {
  const identity = findIdentity(db, authorization);
  if (!identity) {
    throw new DepositError(401, 'UNAUTHORIZED', '请选择有效的课堂身份。', {
      'WWW-Authenticate': 'Bearer',
    });
  }
  if (identity.role !== 'ops') {
    throw new DepositError(403, 'FORBIDDEN', forbiddenMessage);
  }
  return identity;
}

async function readJsonBody(request) {
  if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new DepositError(415, 'UNSUPPORTED_MEDIA_TYPE', '请提交 JSON 格式的到账资料。');
  }
  let size = 0;
  const chunks = [];
  for await (const part of request) {
    size += part.length;
    if (size > MAX_BODY_BYTES) {
      throw new DepositError(413, 'TOO_LARGE', '提交的到账资料过长。');
    }
    chunks.push(part);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString());
  } catch {
    invalid('无法读取提交的 JSON。');
  }
}

function checkAllowedFields(data, allowed) {
  if (
    !data ||
    typeof data !== 'object' ||
    Array.isArray(data) ||
    Object.keys(data).some((key) => !allowed.includes(key))
  ) {
    invalid('提交的到账字段不正确。');
  }
}

function hasControlChar(value) {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function formatDeposit(row) {
  return {
    id: row.id,
    buyerId: row.buyerId,
    buyerName: row.buyerName,
    accountId: row.accountId,
    paymentNo: row.paymentNo,
    amountFen: row.amountFen,
    recordedBy: row.recordedBy,
    recordedByName: row.recordedByName,
    createdAt: row.createdAt,
  };
}

function formatAccount(row) {
  return {
    id: row.id,
    buyerId: row.buyerId,
    buyerName: row.buyerName,
    status: row.status,
    totalFen: row.totalFen,
    reservedFen: row.reservedFen,
    availableFen: row.totalFen - row.reservedFen,
  };
}

export async function createDeposit(db, request, { readOnly = false } = {}) {
  if (readOnly) {
    throw new DepositError(403, 'READ_ONLY', '当前实例仅供查看。');
  }
  const identity = requireOpsIdentity(
    db,
    request.headers.authorization,
    '只有运营身份可以登记到账。',
  );

  const data = await readJsonBody(request);
  checkAllowedFields(data, ALLOWED_CREATE_FIELDS);

  const buyerId = typeof data.buyerId === 'string' ? data.buyerId.trim() : '';
  if (!buyerId) invalid('请选择买家企业。');

  const paymentNo = typeof data.paymentNo === 'string' ? data.paymentNo.trim() : '';
  if (!/^\S{1,64}$/.test(paymentNo) || hasControlChar(paymentNo)) {
    invalid('付款单号请填写 1 至 64 个不含空白或控制字符的有效字符。');
  }

  const amountFen = data.amountFen;
  if (!Number.isSafeInteger(amountFen) || amountFen <= 0 || amountFen > MAX_DEPOSIT_FEN) {
    invalid('到账金额请填写大于 0 且不超过 1,000,000,000.00 元的正整数分。');
  }

  db.exec('BEGIN IMMEDIATE');
  try {
    const existing = db
      .prepare(
        `
        SELECT d.id, d.buyer_id AS buyerId, b.name AS buyerName,
               d.account_id AS accountId, d.payment_no AS paymentNo,
               d.amount_fen AS amountFen, d.recorded_by AS recordedBy,
               i.display_name AS recordedByName, d.created_at AS createdAt
          FROM deposits d
          JOIN buyers b ON b.id = d.buyer_id
          JOIN identities i ON i.id = d.recorded_by
         WHERE d.payment_no = ?
      `,
      )
      .get(paymentNo);

    if (existing) {
      if (existing.buyerId === buyerId && existing.amountFen === amountFen) {
        const currentAccount = db
          .prepare(
            `
            SELECT a.id, a.buyer_id AS buyerId, b.name AS buyerName, a.status,
                   a.total_fen AS totalFen, a.reserved_fen AS reservedFen
              FROM accounts a
              JOIN buyers b ON b.id = a.buyer_id
             WHERE a.id = ?
          `,
          )
          .get(existing.accountId);
        db.exec('COMMIT');
        return {
          created: false,
          duplicate: true,
          deposit: formatDeposit(existing),
          account: formatAccount(currentAccount),
        };
      }
      throw new DepositError(
        409,
        'CONFLICT',
        '付款单号 ' + paymentNo + ' 已用于另一笔到账记录，请核对付款单号、买家企业与金额。',
      );
    }

    const buyer = db.prepare('SELECT id, name, status FROM buyers WHERE id = ?').get(buyerId);
    if (!buyer) {
      throw new DepositError(404, 'NOT_FOUND', '买家企业不存在。');
    }
    if (buyer.status !== 'APPROVED') {
      throw new DepositError(409, 'CONFLICT', '未审核通过的买家企业不能登记到账。');
    }

    const accountRow = db
      .prepare(
        `
        SELECT id, buyer_id AS buyerId, status,
               total_fen AS totalFen, reserved_fen AS reservedFen
          FROM accounts
         WHERE buyer_id = ?
      `,
      )
      .get(buyer.id);
    if (!accountRow) {
      throw new DepositError(409, 'CONFLICT', '该买家尚未开立资金账户，不能登记到账。');
    }
    if (accountRow.status !== 'ACTIVE') {
      throw new DepositError(409, 'CONFLICT', '该买家资金账户状态异常，不能登记到账。');
    }

    const newTotalFen = accountRow.totalFen + amountFen;
    if (!Number.isSafeInteger(accountRow.totalFen) || !Number.isSafeInteger(newTotalFen)) {
      invalid('入账后账户总余额超出可计算范围。');
    }

    const nowIso = new Date().toISOString();
    const depositId = 'deposit-' + randomUUID();
    const ledgerId = 'ledger-' + randomUUID();

    db.prepare(
      `
      INSERT INTO deposits (
        id, buyer_id, account_id, payment_no, amount_fen, recorded_by, created_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `,
    ).run(depositId, buyer.id, accountRow.id, paymentNo, amountFen, identity.id, nowIso);

    db.prepare('UPDATE accounts SET total_fen = total_fen + ? WHERE id = ?').run(
      amountFen,
      accountRow.id,
    );

    db.prepare(
      `
      INSERT INTO ledger_entries (
        id, account_id, buyer_id, entry_type, reference_type, reference_id, reference_no,
        amount_fen, balance_total_fen, balance_reserved_fen, created_by, created_at
      )
      VALUES (?, ?, ?, 'DEPOSIT', 'DEPOSIT', ?, ?, ?, ?, ?, ?, ?)
    `,
    ).run(
      ledgerId,
      accountRow.id,
      buyer.id,
      depositId,
      paymentNo,
      amountFen,
      newTotalFen,
      accountRow.reservedFen,
      identity.id,
      nowIso,
    );

    db.exec('COMMIT');

    return {
      created: true,
      duplicate: false,
      deposit: {
        id: depositId,
        buyerId: buyer.id,
        buyerName: buyer.name,
        accountId: accountRow.id,
        paymentNo,
        amountFen,
        recordedBy: identity.id,
        recordedByName: identity.displayName,
        createdAt: nowIso,
      },
      account: {
        id: accountRow.id,
        buyerId: buyer.id,
        buyerName: buyer.name,
        status: accountRow.status,
        totalFen: newTotalFen,
        reservedFen: accountRow.reservedFen,
        availableFen: newTotalFen - accountRow.reservedFen,
      },
    };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function readDeposits(db, request, { readOnly = false } = {}) {
  requireOpsIdentity(db, request.headers.authorization, '只有运营身份可以查看已登记到账。');

  db.exec('BEGIN');
  try {
    const rows = db
      .prepare(
        `
        SELECT d.id, d.buyer_id AS buyerId, b.name AS buyerName,
               d.account_id AS accountId, d.payment_no AS paymentNo,
               d.amount_fen AS amountFen, d.recorded_by AS recordedBy,
               i.display_name AS recordedByName, d.created_at AS createdAt
          FROM deposits d
          JOIN buyers b ON b.id = d.buyer_id
          JOIN identities i ON i.id = d.recorded_by
         ORDER BY d.created_at DESC, d.id DESC
      `,
      )
      .all();
    db.exec('COMMIT');

    return {
      deposits: rows.map(formatDeposit),
      writable: !readOnly,
    };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
