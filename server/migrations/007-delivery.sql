CREATE TABLE evidence(
 order_id TEXT NOT NULL REFERENCES orders(id),version INTEGER NOT NULL,
 loaded_no TEXT NOT NULL,unloaded_no TEXT NOT NULL,
 loaded_kg INTEGER NOT NULL,unloaded_kg INTEGER NOT NULL,
 loaded_image BLOB NOT NULL,unloaded_image BLOB NOT NULL,
 seal_no TEXT,note TEXT,settlement_kg INTEGER NOT NULL,settlement_fen INTEGER NOT NULL,
 created_at INTEGER NOT NULL,created_by TEXT NOT NULL REFERENCES identities(id),
 returned_at INTEGER,returned_by TEXT REFERENCES identities(id),return_reason TEXT,
 PRIMARY KEY(order_id,version)
) STRICT;
CREATE TABLE settlements(
 order_id TEXT PRIMARY KEY,version INTEGER NOT NULL,settlement_kg INTEGER NOT NULL,payable_fen INTEGER NOT NULL,
 confirmed_by TEXT NOT NULL REFERENCES identities(id),confirmed_at INTEGER NOT NULL,
 completed_by TEXT REFERENCES identities(id),completed_at INTEGER,
 FOREIGN KEY(order_id,version) REFERENCES evidence(order_id,version)
) STRICT;
CREATE TABLE pauses(
 order_id TEXT NOT NULL REFERENCES orders(id),round INTEGER NOT NULL,
 reason TEXT,created_by TEXT NOT NULL REFERENCES identities(id),created_at INTEGER NOT NULL,
 buyer_at INTEGER,seller_at INTEGER,PRIMARY KEY(order_id,round)
) STRICT;
