-- 只保留期初占用总额。旧库没有对应订单，不能为它补造交易流水。
CREATE TABLE opening_reserves (
  buyer_id TEXT PRIMARY KEY REFERENCES buyers(id),
  amount_fen INTEGER NOT NULL CHECK (amount_fen >= 0)
) STRICT;
INSERT INTO opening_reserves (buyer_id, amount_fen)
SELECT buyer_id, reserved_fen FROM accounts WHERE reserved_fen > 0;

CREATE TABLE deposits (
  id TEXT PRIMARY KEY,
  buyer_id TEXT NOT NULL REFERENCES buyers(id),
  payment_no TEXT NOT NULL UNIQUE,
  amount_fen INTEGER NOT NULL CHECK (amount_fen > 0),
  status TEXT NOT NULL CHECK (status IN ('POSTED', 'REVERSED', 'REPOSTED')),
  reposted_fen INTEGER CHECK (reposted_fen > 0),
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL
) STRICT;

CREATE TABLE order_holds (
  order_id TEXT PRIMARY KEY,
  buyer_id TEXT NOT NULL REFERENCES buyers(id),
  amount_fen INTEGER NOT NULL CHECK (amount_fen >= 0)
) STRICT;
CREATE INDEX holds_by_buyer ON order_holds(buyer_id);

CREATE TABLE ledger_entries (
  id INTEGER PRIMARY KEY,
  buyer_id TEXT NOT NULL REFERENCES buyers(id),
  type TEXT NOT NULL CHECK (type IN (
    'DEPOSIT', 'REVERSE', 'REPOST', 'FREEZE', 'EXTRA_FREEZE', 'TERMINATION_FREEZE',
    'RELEASE', 'DEBIT', 'REFUND', 'ADJUSTMENT'
  )),
  total_delta_fen INTEGER NOT NULL,
  reserved_delta_fen INTEGER NOT NULL,
  payment_no TEXT REFERENCES deposits(payment_no),
  order_id TEXT,
  adjustment_id TEXT,
  review_id TEXT,
  reason TEXT,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  CHECK ((total_delta_fen = 0) <> (reserved_delta_fen = 0))
) STRICT;
CREATE INDEX ledger_by_buyer ON ledger_entries(buyer_id);
CREATE INDEX ledger_by_order ON ledger_entries(order_id);
CREATE INDEX ledger_by_payment ON ledger_entries(payment_no);
CREATE UNIQUE INDEX unique_deposit_action ON ledger_entries(payment_no, type)
  WHERE type IN ('DEPOSIT', 'REVERSE', 'REPOST');
CREATE UNIQUE INDEX unique_order_action ON ledger_entries(order_id, type)
  WHERE type IN ('FREEZE', 'RELEASE', 'DEBIT');
CREATE UNIQUE INDEX unique_adjustment ON ledger_entries(adjustment_id);

CREATE TABLE fund_reviews (
  id TEXT PRIMARY KEY,
  deposit_id TEXT NOT NULL UNIQUE REFERENCES deposits(id),
  buyer_id TEXT NOT NULL REFERENCES buyers(id),
  status TEXT NOT NULL CHECK (status IN ('OPEN', 'VERIFIED', 'CORRECTED', 'CLOSED')),
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  verification TEXT,
  resolution TEXT
) STRICT;
CREATE INDEX reviews_by_buyer ON fund_reviews(buyer_id, status);

-- 每次核实都单独留档，即使金额或交付版本变化也保留之前的依据。
CREATE TABLE fund_review_events (
  review_id TEXT NOT NULL REFERENCES fund_reviews(id),
  version INTEGER NOT NULL,
  status TEXT NOT NULL,
  detail TEXT NOT NULL,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  PRIMARY KEY (review_id, version)
) STRICT;
