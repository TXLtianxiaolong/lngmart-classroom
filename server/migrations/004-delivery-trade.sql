CREATE TABLE quotes (
  id TEXT PRIMARY KEY, seller_id TEXT NOT NULL REFERENCES sellers(id),
  source_site_id TEXT NOT NULL REFERENCES source_sites(id),
  factory_fen_per_ton INTEGER NOT NULL CHECK(factory_fen_per_ton >= 0),
  valid_until TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE deposits (
  id TEXT PRIMARY KEY, buyer_id TEXT NOT NULL REFERENCES buyers(id),
  payment_reference TEXT NOT NULL UNIQUE, amount_fen INTEGER NOT NULL CHECK(amount_fen > 0),
  ops_id TEXT NOT NULL REFERENCES identities(id), created_at TEXT NOT NULL
);
CREATE TABLE orders (
  id TEXT PRIMARY KEY, order_number TEXT NOT NULL UNIQUE,
  buyer_id TEXT NOT NULL REFERENCES buyers(id), seller_id TEXT NOT NULL REFERENCES sellers(id),
  quote_id TEXT NOT NULL REFERENCES quotes(id), address_id TEXT NOT NULL REFERENCES delivery_addresses(id),
  contract_id TEXT NOT NULL REFERENCES contracts(id), settlement_basis TEXT NOT NULL,
  source_site_name TEXT NOT NULL, address_name TEXT NOT NULL, region_json TEXT NOT NULL,
  factory_fen_per_ton INTEGER NOT NULL, freight_fen_per_ton INTEGER NOT NULL, delivered_fen_per_ton INTEGER NOT NULL,
  quantity_kg INTEGER NOT NULL CHECK(quantity_kg > 0), requested_arrival_at TEXT NOT NULL,
  expected_fen INTEGER NOT NULL CHECK(expected_fen >= 0),
  status TEXT NOT NULL CHECK(status IN ('PENDING_ACCEPTANCE','ACCEPTED','FULFILLING','AWAITING_BUYER_CONFIRMATION','AWAITING_SELLER_CONFIRMATION','COMPLETED')),
  loaded_kg INTEGER, unloaded_kg INTEGER, settlement_kg INTEGER, settlement_fen INTEGER,
  attachment_ids TEXT NOT NULL DEFAULT '[]', locked_at TEXT, buyer_confirmed_at TEXT, completed_at TEXT, created_at TEXT NOT NULL
);
CREATE TABLE order_reservations (
  order_id TEXT PRIMARY KEY REFERENCES orders(id), account_id TEXT NOT NULL REFERENCES accounts(id),
  amount_fen INTEGER NOT NULL CHECK(amount_fen >= 0), released_at TEXT
);
CREATE TABLE fund_entries (
  id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id),
  type TEXT NOT NULL CHECK(type IN ('DEPOSIT','RESERVE','DEBIT')), amount_fen INTEGER NOT NULL CHECK(amount_fen >= 0),
  payment_reference TEXT, order_id TEXT REFERENCES orders(id),
  total_fen INTEGER NOT NULL, reserved_fen INTEGER NOT NULL, created_at TEXT NOT NULL,
  UNIQUE(type, payment_reference), UNIQUE(type, order_id)
);
CREATE TABLE order_attachments (
  id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id),
  kind TEXT NOT NULL CHECK(kind IN ('loading','unloading')), original_name TEXT NOT NULL,
  content_type TEXT NOT NULL, byte_length INTEGER NOT NULL CHECK(byte_length > 0 AND byte_length <= 5242880),
  content BLOB NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE order_requests (
  buyer_id TEXT NOT NULL REFERENCES buyers(id), request_id TEXT NOT NULL,
  content TEXT NOT NULL, order_id TEXT NOT NULL REFERENCES orders(id), PRIMARY KEY(buyer_id,request_id)
);
CREATE INDEX orders_buyer ON orders(buyer_id,created_at);
CREATE INDEX orders_seller ON orders(seller_id,created_at);
CREATE INDEX attachments_order ON order_attachments(order_id);
CREATE INDEX entries_account ON fund_entries(account_id,created_at);
