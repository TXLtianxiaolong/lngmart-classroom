CREATE TABLE orders (
  id TEXT PRIMARY KEY,
  order_no TEXT NOT NULL UNIQUE,
  buyer_id TEXT NOT NULL REFERENCES buyers(id),
  seller_id TEXT NOT NULL REFERENCES sellers(id),
  account_id TEXT NOT NULL REFERENCES accounts(id),
  contract_id TEXT NOT NULL REFERENCES contracts(id),
  quote_id TEXT NOT NULL REFERENCES quotes(id),
  source_site_id TEXT NOT NULL REFERENCES source_sites(id),
  delivery_address_id TEXT NOT NULL REFERENCES delivery_addresses(id),
  route_id TEXT NOT NULL REFERENCES routes(id),
  settlement_basis TEXT,
  ex_factory_fen_per_ton INTEGER NOT NULL CHECK (ex_factory_fen_per_ton > 0),
  freight_fen_per_ton INTEGER NOT NULL CHECK (freight_fen_per_ton >= 0),
  delivered_fen_per_ton INTEGER NOT NULL CHECK (delivered_fen_per_ton = ex_factory_fen_per_ton + freight_fen_per_ton),
  planned_tons_hundredths INTEGER NOT NULL CHECK (planned_tons_hundredths BETWEEN 10 AND 50000),
  estimated_fen INTEGER NOT NULL CHECK (estimated_fen > 0),
  frozen_fen INTEGER NOT NULL CHECK (frozen_fen >= 0),
  required_arrival_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (
    status IN (
      'PENDING_ACCEPTANCE',
      'ACCEPTED',
      'IN_FULFILLMENT',
      'PENDING_BUYER_CONFIRM',
      'PENDING_SELLER_CONFIRM',
      'COMPLETED',
      'CANCELLED'
    )
  ),
  idempotency_key TEXT,
  created_by TEXT NOT NULL REFERENCES identities(id),
  created_at TEXT NOT NULL
);

CREATE INDEX idx_orders_buyer_created ON orders (buyer_id, created_at DESC, id DESC);
CREATE INDEX idx_orders_seller_created ON orders (seller_id, created_at DESC, id DESC);
CREATE UNIQUE INDEX idx_orders_buyer_idempotency
  ON orders (buyer_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
