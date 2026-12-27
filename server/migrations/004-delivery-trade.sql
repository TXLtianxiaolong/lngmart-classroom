CREATE TABLE quotes (
  id TEXT PRIMARY KEY, source_id TEXT NOT NULL REFERENCES source_sites(id),
  price_fen INTEGER NOT NULL CHECK (price_fen > 0),
  expires_at TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE orders (
  id TEXT PRIMARY KEY, buyer_id TEXT NOT NULL REFERENCES buyers(id),
  seller_id TEXT NOT NULL REFERENCES sellers(id),
  quote_id TEXT NOT NULL REFERENCES quotes(id),
  address_id TEXT NOT NULL REFERENCES delivery_addresses(id),
  account_id TEXT NOT NULL REFERENCES accounts(id),
  request_key TEXT NOT NULL, request_body TEXT NOT NULL,
  buyer_name TEXT NOT NULL, source_name TEXT NOT NULL,
  address_name TEXT NOT NULL, address_text TEXT NOT NULL,
  quantity_kg INTEGER NOT NULL CHECK (quantity_kg > 0), arrival_at TEXT NOT NULL,
  price_fen INTEGER NOT NULL, freight_fen INTEGER NOT NULL,
  expected_fen INTEGER NOT NULL CHECK (expected_fen > 0),
  basis TEXT NOT NULL CHECK (basis IN ('LOADED_WEIGHT','UNLOADED_WEIGHT')),
  status TEXT NOT NULL CHECK (status IN ('PENDING','ACCEPTED','IN_TRANSIT','BUYER_CONFIRM','SELLER_CONFIRM','COMPLETE','REJECTED')),
  version INTEGER NOT NULL DEFAULT 0, reject_reason TEXT, return_reason TEXT,
  buyer_confirmed_at TEXT, seller_confirmed_at TEXT, created_at TEXT NOT NULL,
  UNIQUE (buyer_id, request_key)
);
CREATE TABLE delivery_versions (
  order_id TEXT NOT NULL REFERENCES orders(id), version INTEGER NOT NULL,
  loaded_kg INTEGER NOT NULL CHECK (loaded_kg > 0),
  unloaded_kg INTEGER NOT NULL CHECK (unloaded_kg > 0),
  settlement_kg INTEGER NOT NULL, settlement_fen INTEGER NOT NULL,
  loaded_name TEXT NOT NULL, loaded_type TEXT NOT NULL, loaded_data BLOB NOT NULL,
  unloaded_name TEXT NOT NULL, unloaded_type TEXT NOT NULL, unloaded_data BLOB NOT NULL,
  submitted_at TEXT NOT NULL, returned_at TEXT, return_reason TEXT,
  PRIMARY KEY (order_id, version)
);
CREATE TABLE trade_ledger (
  id INTEGER PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id),
  order_id TEXT REFERENCES orders(id), payment_ref TEXT UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('DEPOSIT','FREEZE','RELEASE','DEBIT')),
  amount_fen INTEGER NOT NULL CHECK (amount_fen > 0),
  total_fen INTEGER NOT NULL, reserved_fen INTEGER NOT NULL, created_at TEXT NOT NULL,
  UNIQUE (order_id, kind)
);
