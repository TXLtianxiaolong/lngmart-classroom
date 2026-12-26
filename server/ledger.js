export function readLedger(db, { referenceNo, buyerId, entryType } = {}) {
  const filters = [
    ['l.reference_no = ?', referenceNo],
    ['l.buyer_id = ?', buyerId],
    ['l.entry_type = ?', entryType],
  ].filter(([, value]) => value);

  const where = filters.length ? 'WHERE ' + filters.map(([clause]) => clause).join(' AND ') : '';
  const entries = db
    .prepare(
      `
      SELECT l.id, l.buyer_id AS buyerId, b.name AS buyerName,
             l.entry_type AS entryType, l.reference_type AS referenceType,
             l.reference_id AS referenceId, l.reference_no AS referenceNo,
             l.created_at AS createdAt, i.display_name AS createdByName,
             l.amount_fen AS amountFen, l.balance_total_fen AS balanceTotalFen,
             l.balance_reserved_fen AS balanceReservedFen,
             l.balance_total_fen - l.balance_reserved_fen AS balanceAvailableFen,
             o.frozen_fen AS orderFrozenFen,
             CASE WHEN o.status = 'COMPLETED' THEN o.settlement_fen END AS orderSettledFen
        FROM ledger_entries l
        JOIN buyers b ON b.id = l.buyer_id
        JOIN identities i ON i.id = l.created_by
        LEFT JOIN orders o ON l.reference_type = 'ORDER' AND o.id = l.reference_id
        ${where}
       ORDER BY l.created_at DESC, l.rowid DESC
    `,
    )
    .all(...filters.map(([, value]) => value));
  return { entries };
}
