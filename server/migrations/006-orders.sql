CREATE TABLE orders(
 id TEXT PRIMARY KEY,
 buyer_id TEXT NOT NULL REFERENCES accounts(buyer_id),
 seller_id TEXT NOT NULL REFERENCES sellers(id),
 request_id TEXT NOT NULL,
 quote_id TEXT NOT NULL REFERENCES quotes(id),
 delivery_address_id TEXT NOT NULL REFERENCES delivery_addresses(id),
 source_name TEXT NOT NULL, delivery_address_name TEXT NOT NULL,
 created_at INTEGER NOT NULL, arrival_at INTEGER NOT NULL,
 quantity_kg INTEGER NOT NULL CHECK(quantity_kg>0),
 factory_fen_per_ton INTEGER NOT NULL, freight_fen_per_ton INTEGER NOT NULL, delivered_fen_per_ton INTEGER NOT NULL,
 settlement_basis TEXT NOT NULL CHECK(settlement_basis IN ('LOADED_WEIGHT','UNLOADED_WEIGHT')),
 estimated_fen INTEGER NOT NULL CHECK(estimated_fen>0),
 reserved_fen INTEGER NOT NULL DEFAULT 0 CHECK(reserved_fen=0 OR reserved_fen=estimated_fen),
 status TEXT NOT NULL DEFAULT 'PENDING',
 UNIQUE(buyer_id,request_id)
) STRICT;
CREATE INDEX seller_orders ON orders(seller_id);
