ALTER TABLE source_sites ADD COLUMN code TEXT;
ALTER TABLE source_sites ADD COLUMN kind TEXT
  CHECK (kind IN ('RECEIVING_TERMINAL', 'LIQUEFACTION_PLANT', 'DISTRIBUTION_DEPOT'));
ALTER TABLE source_sites ADD COLUMN province TEXT;
ALTER TABLE source_sites ADD COLUMN city TEXT;
ALTER TABLE source_sites ADD COLUMN district TEXT;
ALTER TABLE source_sites ADD COLUMN updated_at TEXT;
ALTER TABLE source_sites ADD COLUMN latitude REAL CHECK (latitude BETWEEN -90 AND 90);
ALTER TABLE source_sites ADD COLUMN longitude REAL CHECK (longitude BETWEEN -180 AND 180);

ALTER TABLE delivery_addresses ADD COLUMN code TEXT;
ALTER TABLE delivery_addresses ADD COLUMN province TEXT;
ALTER TABLE delivery_addresses ADD COLUMN city TEXT;
ALTER TABLE delivery_addresses ADD COLUMN district TEXT;
ALTER TABLE delivery_addresses ADD COLUMN updated_at TEXT;
ALTER TABLE delivery_addresses ADD COLUMN latitude REAL CHECK (latitude BETWEEN -90 AND 90);
ALTER TABLE delivery_addresses ADD COLUMN longitude REAL CHECK (longitude BETWEEN -180 AND 180);
ALTER TABLE delivery_addresses ADD COLUMN wechat_latitude REAL CHECK (wechat_latitude BETWEEN -90 AND 90);
ALTER TABLE delivery_addresses ADD COLUMN wechat_longitude REAL CHECK (wechat_longitude BETWEEN -180 AND 180);

ALTER TABLE routes ADD COLUMN code TEXT;
ALTER TABLE routes ADD COLUMN status TEXT NOT NULL DEFAULT 'ENABLED'
  CHECK (status IN ('ENABLED', 'DISABLED'));
ALTER TABLE routes ADD COLUMN updated_at TEXT;
