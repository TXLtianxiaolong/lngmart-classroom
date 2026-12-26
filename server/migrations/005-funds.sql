CREATE TABLE deposits(
 payment_no TEXT PRIMARY KEY, buyer_id TEXT NOT NULL REFERENCES accounts(buyer_id),
 amount_fen INTEGER NOT NULL CHECK(amount_fen>0), operator_id TEXT NOT NULL REFERENCES identities(id),
 created_at INTEGER NOT NULL
) STRICT;
CREATE TABLE ledger(
 id INTEGER PRIMARY KEY, buyer_id TEXT NOT NULL REFERENCES accounts(buyer_id),
 type TEXT NOT NULL CHECK(type IN ('DEPOSIT','FREEZE','DEBIT','RELEASE')),
 reference TEXT NOT NULL, amount_fen INTEGER NOT NULL CHECK(amount_fen>0),
 created_at INTEGER NOT NULL, UNIQUE(type,reference)
) STRICT;
