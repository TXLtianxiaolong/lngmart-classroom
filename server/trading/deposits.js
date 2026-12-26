import { conflict, invalid, notFound, stateConflict } from '../errors.js';
import { parseId, parseYuanToFen, requireObject, requireText } from '../validation.js';
import { insertLedgerEntry, readAccountView, requireRole, withTransaction } from './db.js';

const DEPOSIT_SELECT = `
  SELECT d.*, b.name AS buyer_name,
         i.display_name AS registered_by_name,
         r.display_name AS reversed_by_name
    FROM deposits d
    JOIN buyers b ON b.id = d.buyer_id
    LEFT JOIN identities i ON i.id = d.registered_by
    LEFT JOIN identities r ON r.id = d.reversed_by
`;

export function depositView(row) {
  return {
    id: row.id,
    paymentNo: row.payment_no,
    buyerId: row.buyer_id,
    buyerName: row.buyer_name ?? null,
    amountFen: row.amount_fen,
    status: row.status,
    registeredBy: row.registered_by,
    registeredByName: row.registered_by_name ?? null,
    registeredAt: row.registered_at,
    reversedAt: row.reversed_at,
    reversedBy: row.reversed_by,
    reversedByName: row.reversed_by_name ?? null,
    reverseReason: row.reverse_reason,
  };
}

export function readDepositView(db, id) {
  const row = db.prepare(`${DEPOSIT_SELECT} WHERE d.id = ?`).get(id);
  return row ? depositView(row) : null;
}

export function listDeposits(ctx) {
  const { db, identity } = ctx;
  requireRole(identity, 'ops', '仅运营可以查看到账记录。');
  const records = db
    .prepare(`${DEPOSIT_SELECT} ORDER BY d.registered_at DESC, d.id DESC`)
    .all()
    .map(depositView);
  const accounts = db
    .prepare(
      `
    SELECT a.id, a.buyer_id, b.name AS buyer_name, a.status, a.total_fen, a.reserved_fen,
           a.total_fen - a.reserved_fen AS available_fen
      FROM accounts a JOIN buyers b ON b.id = a.buyer_id
     ORDER BY a.id
  `,
    )
    .all()
    .map((row) => ({
      id: row.id,
      buyerId: row.buyer_id,
      buyerName: row.buyer_name,
      status: row.status,
      totalFen: row.total_fen,
      reservedFen: row.reserved_fen,
      availableFen: row.available_fen,
    }));
  return { status: 200, body: { records, accounts } };
}

export function registerDeposit(ctx) {
  const { db, identity, body, nowIso, nowMs } = ctx;
  requireRole(identity, 'ops', '仅运营可以登记到账。');
  const data = requireObject(body, ['buyerId', 'paymentNo', 'amountYuan'], '到账登记');
  const buyerId = requireText(data.buyerId, '买家', { min: 1, max: 80 });
  const paymentNo = requireText(data.paymentNo, '付款单号', { min: 1, max: 64 });
  const amountFen = parseYuanToFen(data.amountYuan, '到账金额（元）');
  return withTransaction(db, () => {
    const buyer = db.prepare('SELECT id, status FROM buyers WHERE id = ?').get(buyerId);
    if (!buyer) throw invalid('买家企业不存在，请重新选择。');
    const account = db.prepare('SELECT * FROM accounts WHERE buyer_id = ?').get(buyerId);
    if (!account) throw invalid('该买家没有企业账户，不能登记到账。');
    if (account.status !== 'ACTIVE') throw invalid('该买家账户状态异常，不能登记到账。');

    const existing = db
      .prepare(`${DEPOSIT_SELECT} WHERE d.payment_no = ? AND d.status = 'VALID'`)
      .get(paymentNo);
    if (existing) {
      if (existing.buyer_id === buyerId && existing.amount_fen === amountFen) {
        return {
          status: 200,
          body: {
            record: depositView(existing),
            account: readAccountView(db, buyerId),
            duplicate: true,
          },
        };
      }
      throw conflict(
        'CONFLICT',
        '该付款单号已有有效到账记录（买家或金额不同），如原登记有误，请先冲正原记录后再重新登记。',
        { existing: depositView(existing) },
      );
    }

    const info = db
      .prepare(
        `
      INSERT INTO deposits (payment_no, buyer_id, amount_fen, status, registered_by, registered_at)
      VALUES (?, ?, ?, 'VALID', ?, ?)
    `,
      )
      .run(paymentNo, buyerId, amountFen, identity.id, nowIso);
    const depositId = Number(info.lastInsertRowid);
    const newTotal = account.total_fen + amountFen;
    if (!Number.isSafeInteger(newTotal)) throw invalid('到账金额超出账户可记录范围。');
    db.prepare('UPDATE accounts SET total_fen = ? WHERE id = ?').run(newTotal, account.id);
    insertLedgerEntry(db, {
      type: 'DEPOSIT',
      buyerId,
      accountId: account.id,
      reference: paymentNo,
      amountFen,
      totalDeltaFen: amountFen,
      reservedDeltaFen: 0,
      reason: null,
      operatorId: identity.id,
      operatorRole: identity.role,
      note: '到账入账',
      nowIso,
      nowMs,
    });
    return {
      status: 201,
      body: { record: readDepositView(db, depositId), account: readAccountView(db, buyerId) },
    };
  });
}

export function reverseDeposit(ctx) {
  const { db, identity, body, params, nowIso, nowMs } = ctx;
  requireRole(identity, 'ops', '仅运营可以冲正到账。');
  const data = requireObject(body, ['reason'], '到账冲正');
  const reason = requireText(data.reason, '冲正原因', { min: 1, max: 200 });
  let depositId;
  try {
    depositId = parseId(params.id, '到账记录');
  } catch {
    throw notFound('到账记录不存在。');
  }
  return withTransaction(db, () => {
    const deposit = db.prepare(`${DEPOSIT_SELECT} WHERE d.id = ?`).get(depositId);
    if (!deposit) throw notFound('到账记录不存在。');
    if (deposit.status !== 'VALID') {
      throw stateConflict('该到账记录已冲正，不能重复冲正。', { status: deposit.status });
    }
    const account = db.prepare('SELECT * FROM accounts WHERE buyer_id = ?').get(deposit.buyer_id);
    if (!account) throw stateConflict('买家账户不存在，无法冲正。');
    if (account.reserved_fen > account.total_fen - deposit.amount_fen) {
      throw conflict('CONFLICT', '原到账资金已被占用，请先处理占用中的订单后再冲正。', {
        reservedFen: account.reserved_fen,
        totalFen: account.total_fen,
        amountFen: deposit.amount_fen,
      });
    }
    db.prepare(
      `
      UPDATE deposits
         SET status = 'REVERSED', reversed_at = ?, reversed_by = ?, reverse_reason = ?
       WHERE id = ? AND status = 'VALID'
    `,
    ).run(nowIso, identity.id, reason, deposit.id);
    db.prepare('UPDATE accounts SET total_fen = ? WHERE id = ?').run(
      account.total_fen - deposit.amount_fen,
      account.id,
    );
    insertLedgerEntry(db, {
      type: 'REVERSAL',
      buyerId: deposit.buyer_id,
      accountId: account.id,
      reference: deposit.payment_no,
      amountFen: deposit.amount_fen,
      totalDeltaFen: -deposit.amount_fen,
      reservedDeltaFen: 0,
      reason,
      operatorId: identity.id,
      operatorRole: identity.role,
      note: '到账冲正',
      nowIso,
      nowMs,
    });
    return {
      status: 200,
      body: {
        record: readDepositView(db, deposit.id),
        account: readAccountView(db, deposit.buyer_id),
      },
    };
  });
}
