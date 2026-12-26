CREATE TABLE quotes (
  id TEXT PRIMARY KEY,
  source_site_id TEXT NOT NULL REFERENCES source_sites(id),
  factory_fen_per_ton INTEGER NOT NULL CHECK (factory_fen_per_ton > 0),
  expires_at INTEGER NOT NULL
) STRICT;
CREATE INDEX quotes_source_expiry ON quotes(source_site_id, expires_at);
