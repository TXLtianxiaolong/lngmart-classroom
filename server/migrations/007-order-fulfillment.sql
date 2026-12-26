ALTER TABLE orders ADD COLUMN accepted_at TEXT;
ALTER TABLE orders ADD COLUMN started_at TEXT;
ALTER TABLE orders ADD COLUMN fulfilled_at TEXT;
ALTER TABLE orders ADD COLUMN loaded_tons_hundredths INTEGER CHECK (
  loaded_tons_hundredths IS NULL
  OR (loaded_tons_hundredths >= 10 AND loaded_tons_hundredths <= 50000)
);
ALTER TABLE orders ADD COLUMN unloaded_tons_hundredths INTEGER CHECK (
  unloaded_tons_hundredths IS NULL
  OR (unloaded_tons_hundredths >= 10 AND unloaded_tons_hundredths <= 50000)
);
ALTER TABLE orders ADD COLUMN settlement_tons_hundredths INTEGER CHECK (
  settlement_tons_hundredths IS NULL
  OR (settlement_tons_hundredths >= 10 AND settlement_tons_hundredths <= 50000)
);
ALTER TABLE orders ADD COLUMN settlement_fen INTEGER CHECK (
  settlement_fen IS NULL OR settlement_fen > 0
);
ALTER TABLE orders ADD COLUMN loading_voucher_no TEXT;
ALTER TABLE orders ADD COLUMN unloading_voucher_no TEXT;
ALTER TABLE orders ADD COLUMN vehicle_plate TEXT;
ALTER TABLE orders ADD COLUMN seal_no TEXT;
ALTER TABLE orders ADD COLUMN fulfillment_note TEXT;
