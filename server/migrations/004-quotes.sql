CREATE TABLE quotes (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  seller_id TEXT NOT NULL REFERENCES sellers(id),
  source_site_id TEXT NOT NULL REFERENCES source_sites(id),
  ex_factory_fen_per_ton INTEGER NOT NULL CHECK (ex_factory_fen_per_ton > 0),
  valid_until TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'SUPERSEDED', 'REVOKED')),
  voided_at TEXT,
  idempotency_key TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_quotes_seller_created ON quotes (seller_id, created_at DESC, id DESC);
CREATE INDEX idx_quotes_source_valid ON quotes (source_site_id, status, valid_until);
CREATE UNIQUE INDEX idx_quotes_seller_idempotency
  ON quotes (seller_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
