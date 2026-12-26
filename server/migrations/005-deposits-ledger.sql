CREATE TABLE deposits (
  id TEXT PRIMARY KEY,
  buyer_id TEXT NOT NULL REFERENCES buyers(id),
  account_id TEXT NOT NULL REFERENCES accounts(id),
  payment_no TEXT NOT NULL UNIQUE,
  amount_fen INTEGER NOT NULL CHECK (amount_fen > 0),
  recorded_by TEXT NOT NULL REFERENCES identities(id),
  created_at TEXT NOT NULL
);

CREATE INDEX idx_deposits_created ON deposits (created_at DESC, id DESC);
CREATE INDEX idx_deposits_buyer_created ON deposits (buyer_id, created_at DESC, id DESC);

CREATE TABLE ledger_entries (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id),
  buyer_id TEXT NOT NULL REFERENCES buyers(id),
  entry_type TEXT NOT NULL CHECK (entry_type IN ('DEPOSIT', 'FREEZE', 'UNFREEZE', 'DEDUCT')),
  reference_type TEXT NOT NULL CHECK (reference_type IN ('DEPOSIT', 'ORDER')),
  reference_id TEXT NOT NULL,
  reference_no TEXT NOT NULL,
  amount_fen INTEGER NOT NULL CHECK (amount_fen > 0),
  balance_total_fen INTEGER NOT NULL CHECK (balance_total_fen >= 0),
  balance_reserved_fen INTEGER NOT NULL CHECK (balance_reserved_fen BETWEEN 0 AND balance_total_fen),
  created_by TEXT NOT NULL REFERENCES identities(id),
  created_at TEXT NOT NULL,
  UNIQUE (entry_type, reference_type, reference_no)
);

CREATE INDEX idx_ledger_created ON ledger_entries (created_at DESC, id DESC);
CREATE INDEX idx_ledger_ref_no ON ledger_entries (reference_no);
