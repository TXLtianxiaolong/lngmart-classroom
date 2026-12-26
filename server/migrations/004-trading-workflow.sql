-- schema v4: 交易闭环（报价、到账与流水、订单、车次、凭证、附件、交割版本、退回记录）
CREATE TABLE quotes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  quote_no TEXT NOT NULL UNIQUE,
  seller_id TEXT NOT NULL REFERENCES sellers(id),
  source_site_id TEXT NOT NULL REFERENCES source_sites(id),
  ex_factory_fen_per_ton INTEGER NOT NULL CHECK (ex_factory_fen_per_ton > 0),
  available_kg INTEGER NOT NULL CHECK (available_kg > 0),
  occupied_kg INTEGER NOT NULL DEFAULT 0 CHECK (occupied_kg >= 0),
  sold_kg INTEGER NOT NULL DEFAULT 0 CHECK (sold_kg >= 0),
  valid_until TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'SUPERSEDED')),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (occupied_kg + sold_kg <= available_kg)
);
CREATE INDEX idx_quotes_seller ON quotes (seller_id, id);
CREATE INDEX idx_quotes_source ON quotes (source_site_id, status);

CREATE TABLE quote_revisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  quote_id INTEGER NOT NULL REFERENCES quotes(id),
  before_json TEXT NOT NULL,
  after_json TEXT NOT NULL,
  changed_by TEXT NOT NULL,
  changed_at TEXT NOT NULL
);
CREATE INDEX idx_quote_revisions_quote ON quote_revisions (quote_id, id);

CREATE TABLE deposits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  payment_no TEXT NOT NULL,
  buyer_id TEXT NOT NULL REFERENCES buyers(id),
  amount_fen INTEGER NOT NULL CHECK (amount_fen > 0),
  status TEXT NOT NULL DEFAULT 'VALID' CHECK (status IN ('VALID', 'REVERSED')),
  registered_by TEXT NOT NULL,
  registered_at TEXT NOT NULL,
  reversed_at TEXT,
  reversed_by TEXT,
  reverse_reason TEXT
);
CREATE UNIQUE INDEX idx_deposits_valid_payment_no ON deposits (payment_no) WHERE status = 'VALID';
CREATE INDEX idx_deposits_payment_no ON deposits (payment_no, id);
CREATE INDEX idx_deposits_buyer ON deposits (buyer_id, id);

CREATE TABLE ledger_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entry_no TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL CHECK (type IN ('DEPOSIT', 'REVERSAL', 'FREEZE', 'CHARGE', 'UNFREEZE')),
  buyer_id TEXT NOT NULL REFERENCES buyers(id),
  account_id TEXT NOT NULL REFERENCES accounts(id),
  reference TEXT NOT NULL,
  amount_fen INTEGER NOT NULL CHECK (amount_fen >= 0),
  total_delta_fen INTEGER NOT NULL DEFAULT 0,
  reserved_delta_fen INTEGER NOT NULL DEFAULT 0,
  reason TEXT,
  operator_id TEXT,
  operator_role TEXT NOT NULL,
  note TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_ledger_reference ON ledger_entries (reference, id);
CREATE INDEX idx_ledger_buyer ON ledger_entries (buyer_id, id);
CREATE INDEX idx_ledger_type ON ledger_entries (type, id);

CREATE TABLE orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_no TEXT NOT NULL UNIQUE,
  buyer_id TEXT NOT NULL REFERENCES buyers(id),
  seller_id TEXT NOT NULL REFERENCES sellers(id),
  contract_id TEXT NOT NULL REFERENCES contracts(id),
  settlement_basis TEXT NOT NULL CHECK (settlement_basis IN ('LOADED_WEIGHT', 'UNLOADED_WEIGHT')),
  quote_id INTEGER NOT NULL REFERENCES quotes(id),
  pickup_type TEXT NOT NULL CHECK (pickup_type IN ('DELIVERY', 'SELF_PICKUP')),
  source_site_id TEXT NOT NULL REFERENCES source_sites(id),
  delivery_address_id TEXT REFERENCES delivery_addresses(id),
  delivery_name TEXT,
  delivery_address TEXT,
  delivery_region TEXT,
  ex_factory_fen_per_ton INTEGER NOT NULL CHECK (ex_factory_fen_per_ton > 0),
  freight_fen_per_ton INTEGER NOT NULL DEFAULT 0 CHECK (freight_fen_per_ton >= 0),
  arrival_fen_per_ton INTEGER,
  unit_price_fen_per_ton INTEGER NOT NULL CHECK (unit_price_fen_per_ton > 0),
  purchase_kg INTEGER NOT NULL CHECK (purchase_kg > 0),
  estimated_fen INTEGER NOT NULL CHECK (estimated_fen > 0),
  required_time TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN (
    'PENDING_ACCEPT', 'ACCEPTED', 'IN_DELIVERY', 'PENDING_BUYER_CONFIRM',
    'PENDING_SELLER_CONFIRM', 'COMPLETED', 'CLOSED'
  )),
  return_used INTEGER NOT NULL DEFAULT 0 CHECK (return_used IN (0, 1)),
  latest_version INTEGER NOT NULL DEFAULT 0,
  buyer_confirmed_version INTEGER,
  accepted_at TEXT,
  started_at TEXT,
  submitted_at TEXT,
  buyer_confirmed_at TEXT,
  completed_at TEXT,
  completed_by_role TEXT CHECK (completed_by_role IN ('SELLER', 'OPS')),
  completed_by_id TEXT,
  complete_reason TEXT,
  closed_at TEXT,
  close_reason TEXT CHECK (close_reason IN ('ACCEPT_TIMEOUT', 'OPS_CLOSE')),
  close_reason_text TEXT,
  closed_by TEXT,
  created_at TEXT NOT NULL,
  accept_deadline_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (pickup_type = 'DELIVERY' OR delivery_address_id IS NULL)
);
CREATE INDEX idx_orders_buyer ON orders (buyer_id, id);
CREATE INDEX idx_orders_seller ON orders (seller_id, id);
CREATE INDEX idx_orders_status ON orders (status, accept_deadline_at);

CREATE TABLE idempotency_keys (
  buyer_id TEXT NOT NULL REFERENCES buyers(id),
  request_key TEXT NOT NULL,
  request_json TEXT NOT NULL,
  order_id INTEGER NOT NULL REFERENCES orders(id),
  created_at TEXT NOT NULL,
  PRIMARY KEY (buyer_id, request_key)
);
CREATE INDEX idx_idempotency_order ON idempotency_keys (order_id);

CREATE TABLE trips (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id),
  seq INTEGER NOT NULL CHECK (seq > 0),
  plate_no TEXT NOT NULL,
  driver_name TEXT NOT NULL,
  driver_phone TEXT NOT NULL,
  report_status TEXT NOT NULL CHECK (report_status IN ('PENDING_VERIFY', 'VERIFIED', 'REJECTED')),
  reject_reason TEXT,
  reported_by TEXT NOT NULL,
  reported_at TEXT NOT NULL,
  verified_by TEXT,
  verified_at TEXT,
  report_updated_at TEXT NOT NULL,
  loaded_weight_kg INTEGER CHECK (loaded_weight_kg IS NULL OR loaded_weight_kg > 0),
  loaded_at TEXT,
  seal_no TEXT,
  seal_photo_id INTEGER REFERENCES attachments(id),
  seal_at TEXT,
  arrived_at TEXT,
  seal_check_result TEXT CHECK (seal_check_result IN ('NORMAL', 'ABNORMAL')),
  seal_check_note TEXT,
  seal_checked_at TEXT,
  unloaded_weight_kg INTEGER CHECK (unloaded_weight_kg IS NULL OR unloaded_weight_kg > 0),
  unloaded_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (order_id, seq)
);

CREATE TABLE trip_report_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  trip_id INTEGER NOT NULL REFERENCES trips(id),
  action TEXT NOT NULL CHECK (action IN ('CREATE', 'UPDATE', 'SUBMIT', 'VERIFY', 'REJECT', 'RESUBMIT')),
  before_json TEXT,
  after_json TEXT,
  reason TEXT,
  operator_id TEXT NOT NULL,
  operator_role TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_trip_history_trip ON trip_report_history (trip_id, id);

CREATE TABLE tickets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id),
  trip_id INTEGER NOT NULL REFERENCES trips(id),
  type TEXT NOT NULL CHECK (type IN ('LOAD', 'UNLOAD')),
  ticket_no TEXT NOT NULL,
  ticket_no_normalized TEXT NOT NULL,
  description TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (order_id, type, ticket_no_normalized)
);
CREATE INDEX idx_tickets_trip ON tickets (trip_id, type, id);
CREATE INDEX idx_tickets_normalized ON tickets (type, ticket_no_normalized);

CREATE TABLE attachments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id),
  trip_id INTEGER NOT NULL,
  purpose TEXT NOT NULL CHECK (purpose IN ('SEAL', 'UNSEAL_EXCEPTION', 'LOAD_TICKET', 'UNLOAD_TICKET')),
  mime TEXT NOT NULL,
  size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
  storage_key TEXT NOT NULL UNIQUE,
  uploaded_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_attachments_order ON attachments (order_id, id);
CREATE INDEX idx_attachments_trip ON attachments (trip_id, purpose);

CREATE TABLE ticket_photos (
  ticket_id INTEGER NOT NULL REFERENCES tickets(id),
  attachment_id INTEGER NOT NULL REFERENCES attachments(id),
  PRIMARY KEY (ticket_id, attachment_id)
);

CREATE TABLE trip_seal_check_photos (
  trip_id INTEGER NOT NULL REFERENCES trips(id),
  attachment_id INTEGER NOT NULL REFERENCES attachments(id),
  PRIMARY KEY (trip_id, attachment_id)
);

CREATE TABLE transit_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  trip_id INTEGER NOT NULL REFERENCES trips(id),
  type TEXT NOT NULL CHECK (type IN ('DEPART', 'TRANSIT', 'ARRIVE')),
  location TEXT NOT NULL,
  note TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_transit_trip ON transit_events (trip_id, id);

CREATE TABLE delivery_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id),
  version INTEGER NOT NULL CHECK (version > 0),
  loaded_total_kg INTEGER NOT NULL CHECK (loaded_total_kg >= 0),
  unloaded_total_kg INTEGER NOT NULL CHECK (unloaded_total_kg >= 0),
  settlement_kg INTEGER NOT NULL CHECK (settlement_kg > 0),
  settlement_fen INTEGER NOT NULL CHECK (settlement_fen >= 0),
  trip_diff_rates_json TEXT NOT NULL,
  order_diff_rate REAL,
  over_tolerance INTEGER NOT NULL DEFAULT 0 CHECK (over_tolerance IN (0, 1)),
  diff_note TEXT,
  has_seal_issue INTEGER NOT NULL DEFAULT 0 CHECK (has_seal_issue IN (0, 1)),
  snapshot_json TEXT NOT NULL,
  submitted_by TEXT NOT NULL,
  submitted_at TEXT NOT NULL,
  UNIQUE (order_id, version)
);

CREATE TABLE return_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL UNIQUE REFERENCES orders(id),
  reason TEXT NOT NULL,
  version_number INTEGER NOT NULL,
  snapshot_json TEXT NOT NULL,
  operator_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE order_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id),
  type TEXT NOT NULL,
  actor_id TEXT,
  actor_role TEXT NOT NULL,
  detail TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_order_events_order ON order_events (order_id, id);
