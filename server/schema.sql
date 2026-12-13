CREATE TABLE buyers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  status TEXT NOT NULL
);

CREATE TABLE sellers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL
);

CREATE TABLE ops_organizations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL
);

CREATE TABLE identities (
  id TEXT PRIMARY KEY,
  role TEXT NOT NULL CHECK (role IN ('buyer', 'seller', 'ops')),
  subject_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  token TEXT NOT NULL UNIQUE
);

CREATE TABLE source_sites (
  id TEXT PRIMARY KEY,
  seller_id TEXT NOT NULL REFERENCES sellers(id),
  name TEXT NOT NULL,
  address TEXT NOT NULL,
  status TEXT NOT NULL
);

CREATE TABLE delivery_addresses (
  id TEXT PRIMARY KEY,
  buyer_id TEXT NOT NULL REFERENCES buyers(id),
  name TEXT NOT NULL,
  address TEXT NOT NULL,
  status TEXT NOT NULL
);

CREATE TABLE contracts (
  id TEXT PRIMARY KEY,
  buyer_id TEXT NOT NULL UNIQUE REFERENCES buyers(id),
  seller_id TEXT NOT NULL REFERENCES sellers(id),
  status TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE TABLE routes (
  id TEXT PRIMARY KEY,
  source_site_id TEXT NOT NULL REFERENCES source_sites(id),
  delivery_address_id TEXT NOT NULL REFERENCES delivery_addresses(id),
  freight_fen_per_ton INTEGER NOT NULL CHECK (freight_fen_per_ton >= 0),
  UNIQUE (source_site_id, delivery_address_id)
);

CREATE TABLE accounts (
  id TEXT PRIMARY KEY,
  buyer_id TEXT NOT NULL UNIQUE REFERENCES buyers(id),
  status TEXT NOT NULL,
  total_fen INTEGER NOT NULL CHECK (total_fen >= 0),
  reserved_fen INTEGER NOT NULL CHECK (reserved_fen BETWEEN 0 AND total_fen)
);
