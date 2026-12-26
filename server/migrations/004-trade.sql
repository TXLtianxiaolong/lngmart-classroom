CREATE TABLE trade_quotes (
  id TEXT PRIMARY KEY,
  sourceId TEXT NOT NULL REFERENCES source_sites(id),
  factoryFenPerTon INTEGER NOT NULL CHECK(factoryFenPerTon > 0),
  expiresAt TEXT NOT NULL
);

CREATE TABLE trade_orders (
  id TEXT PRIMARY KEY,
  requestId TEXT NOT NULL,
  buyerId TEXT NOT NULL REFERENCES buyers(id),
  sellerId TEXT NOT NULL REFERENCES sellers(id),
  quoteId TEXT NOT NULL REFERENCES trade_quotes(id),
  addressId TEXT NOT NULL REFERENCES delivery_addresses(id),
  destination TEXT NOT NULL,
  sourceName TEXT NOT NULL,
  arrivalAt TEXT NOT NULL,
  priceFenPerTon INTEGER NOT NULL,
  quantityKg INTEGER NOT NULL,
  reservedFen INTEGER NOT NULL,
  basis TEXT NOT NULL,
  status TEXT NOT NULL,
  loadedKg INTEGER,
  unloadedKg INTEGER,
  settlementKg INTEGER,
  settlementFen INTEGER,
  UNIQUE(buyerId, requestId)
);

CREATE TABLE trade_proofs (
  orderId TEXT PRIMARY KEY REFERENCES trade_orders(id),
  loadedImage TEXT NOT NULL,
  unloadedImage TEXT NOT NULL
);

CREATE TABLE trade_ledger (
  buyerId TEXT NOT NULL REFERENCES buyers(id),
  kind TEXT NOT NULL CHECK(kind IN ('deposit','reserve','debit')),
  reference TEXT NOT NULL,
  amountFen INTEGER NOT NULL CHECK(amountFen > 0),
  createdAt TEXT NOT NULL,
  PRIMARY KEY(kind, reference)
);
