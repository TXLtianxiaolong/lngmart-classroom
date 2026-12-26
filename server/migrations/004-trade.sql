CREATE TABLE trade_quotes (
  id TEXT PRIMARY KEY, source_id TEXT NOT NULL REFERENCES source_sites(id),
  price INTEGER NOT NULL CHECK(price > 0), expires TEXT NOT NULL
);
CREATE TABLE trade_orders (
  id TEXT PRIMARY KEY, buyer TEXT NOT NULL REFERENCES buyers(id),
  seller TEXT NOT NULL REFERENCES sellers(id), snapshot TEXT NOT NULL CHECK(json_valid(snapshot))
);
CREATE INDEX trade_by_buyer ON trade_orders(buyer);
CREATE INDEX trade_by_seller ON trade_orders(seller);
CREATE TABLE trade_files (
  id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES trade_orders(id),
  mime TEXT NOT NULL, content BLOB NOT NULL
);
CREATE TABLE trade_ledger (
  id INTEGER PRIMARY KEY, buyer TEXT NOT NULL REFERENCES buyers(id),
  order_id TEXT REFERENCES trade_orders(id), payment TEXT,
  kind TEXT NOT NULL, amount INTEGER NOT NULL CHECK(amount > 0), created TEXT NOT NULL
);
CREATE UNIQUE INDEX trade_payment ON trade_ledger(payment) WHERE kind='DEPOSIT';
CREATE UNIQUE INDEX trade_once ON trade_ledger(order_id,kind) WHERE kind IN ('RESERVE','RELEASE','DEBIT');
CREATE TABLE trade_requests (
  actor TEXT NOT NULL, request TEXT NOT NULL, fingerprint TEXT NOT NULL,
  result TEXT NOT NULL, PRIMARY KEY(actor,request)
);
