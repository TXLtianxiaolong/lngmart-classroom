CREATE TABLE command_results (
  identity_id TEXT NOT NULL REFERENCES identities(id),
  path TEXT NOT NULL,
  request_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  result TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (identity_id, path, request_id)
);
CREATE TABLE quotes (
  id TEXT PRIMARY KEY,
  seller_id TEXT NOT NULL REFERENCES sellers(id),
  source_site_id TEXT NOT NULL REFERENCES source_sites(id),
  price INTEGER NOT NULL CHECK(price > 0),
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX quotes_seller ON quotes(seller_id,created_at);
CREATE TABLE address_contacts (
  address_id TEXT PRIMARY KEY REFERENCES delivery_addresses(id),
  name TEXT NOT NULL,
  phone TEXT NOT NULL
);
CREATE TABLE orders (
  id TEXT PRIMARY KEY,
  buyer_id TEXT NOT NULL REFERENCES buyers(id),
  seller_id TEXT NOT NULL REFERENCES sellers(id),
  status TEXT NOT NULL,
  version INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  document TEXT NOT NULL CHECK(json_valid(document))
);
CREATE INDEX orders_buyer ON orders(buyer_id,created_at);
CREATE INDEX orders_seller ON orders(seller_id,created_at);
CREATE TABLE notices (
  order_id TEXT NOT NULL REFERENCES orders(id),
  stage TEXT NOT NULL,
  kind TEXT NOT NULL,
  at TEXT NOT NULL,
  message TEXT NOT NULL,
  PRIMARY KEY (order_id, stage, kind)
);
CREATE TABLE coordination (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id),
  at TEXT NOT NULL,
  role TEXT NOT NULL,
  message TEXT NOT NULL
);