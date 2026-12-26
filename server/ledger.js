export function record(db, buyerId, type, reference, amountFen, now = Date.now()) {
  db.prepare(
    'INSERT INTO ledger(buyer_id,type,reference,amount_fen,created_at) VALUES(?,?,?,?,?)',
  ).run(buyerId, type, reference, amountFen, now);
}

export function readLedger(db, query) {
  const [buyer, payment, order] = ['buyerId', 'paymentNo', 'orderNo'].map(
    (k) => query.get(k)?.trim() || null,
  );
  const entries = db
    .prepare(
      `SELECT l.buyer_id AS buyerId,b.name AS buyerName,l.created_at AS createdAt,l.type,
 CASE WHEN l.type='DEPOSIT' THEN l.reference END AS paymentNo,
 CASE WHEN l.type!='DEPOSIT' THEN l.reference END AS orderNo,l.amount_fen AS amountFen
 FROM ledger l JOIN buyers b ON b.id=l.buyer_id WHERE (? IS NULL OR l.buyer_id=?)
 AND (? IS NULL OR (l.type='DEPOSIT' AND l.reference=?))
 AND (? IS NULL OR (l.type!='DEPOSIT' AND l.reference=?)) ORDER BY l.id DESC`,
    )
    .all(buyer, buyer, payment, payment, order, order);
  const summary =
    order && !payment
      ? db
          .prepare(
            `SELECT o.id AS orderNo,o.reserved_fen AS reservedFen,s.payable_fen AS payableFen,
 (SELECT sum(amount_fen) FROM ledger WHERE type='DEBIT' AND reference=o.id AND buyer_id=o.buyer_id) AS debitedFen
 FROM orders o LEFT JOIN settlements s ON s.order_id=o.id WHERE o.id=? AND (? IS NULL OR o.buyer_id=?)`,
          )
          .get(order, buyer, buyer)
      : null;
  if (summary)
    summary.differenceFen =
      summary.payableFen === null || summary.debitedFen === null
        ? null
        : summary.debitedFen - summary.payableFen;
  return { entries, summary: summary ?? null };
}
