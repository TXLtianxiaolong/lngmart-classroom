ALTER TABLE contracts ADD COLUMN settlement_basis TEXT
  CHECK (settlement_basis IN ('LOADED_WEIGHT', 'UNLOADED_WEIGHT'));
