ALTER TABLE orders ADD COLUMN buyer_confirmed_at TEXT;
ALTER TABLE orders ADD COLUMN seller_confirmed_at TEXT;
ALTER TABLE orders ADD COLUMN confirm_idempotency_key TEXT;

CREATE UNIQUE INDEX idx_orders_seller_confirm_idempotency
  ON orders (seller_id, confirm_idempotency_key)
  WHERE confirm_idempotency_key IS NOT NULL;
