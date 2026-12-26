ALTER TABLE orders ADD COLUMN closed_at INTEGER;
ALTER TABLE orders ADD COLUMN closed_by TEXT REFERENCES identities(id);
ALTER TABLE orders ADD COLUMN close_reason TEXT;
