-- 迁移 004：课堂交易底座（add-trading-foundation）。
-- 一次性建齐后续 7 个后端模块所需的全部新表；schema.sql 基线保持不动。
-- 字段与约束以《LNG课堂交易-需求文档-v0.2》§6.2 数据模型为准。

ALTER TABLE contracts ADD COLUMN tolerance_bp INTEGER CHECK (tolerance_bp >= 0);

-- 报价：remaining_kg 由下单扣减、拒单/撤单回补；related_quote_id 记录作废重发关联。
-- request_id 支撑发布幂等（作用域=卖家，UNIQUE 允许多个 NULL）。
CREATE TABLE quotes (
  id TEXT PRIMARY KEY,
  seller_id TEXT NOT NULL REFERENCES sellers(id),
  source_site_id TEXT NOT NULL REFERENCES source_sites(id),
  ex_works_fen_per_ton INTEGER NOT NULL CHECK (ex_works_fen_per_ton > 0),
  supply_kg INTEGER NOT NULL CHECK (supply_kg > 0),
  remaining_kg INTEGER NOT NULL CHECK (remaining_kg BETWEEN 0 AND supply_kg),
  pickup_modes TEXT NOT NULL CHECK (pickup_modes IN ('DELIVERY', 'SELF_PICKUP', 'BOTH')),
  deliver_by TEXT,
  expires_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ACTIVE', 'VOIDED')),
  voided_at TEXT,
  related_quote_id TEXT REFERENCES quotes(id),
  request_id TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (seller_id, request_id)
);

-- 到账登记：payment_ref 全局唯一；reversed_by_id 冲正后回填（指向 REVERSAL 流水）。
CREATE TABLE deposits (
  id TEXT PRIMARY KEY,
  payment_ref TEXT NOT NULL UNIQUE,
  buyer_id TEXT NOT NULL REFERENCES buyers(id),
  account_id TEXT NOT NULL REFERENCES accounts(id),
  amount_fen INTEGER NOT NULL CHECK (amount_fen > 0),
  receipt_ref TEXT,
  note TEXT,
  operator_id TEXT NOT NULL REFERENCES identities(id),
  created_at TEXT NOT NULL,
  reversed_by_id TEXT REFERENCES ledger_entries(id)
);

-- 订单：order_no 唯一、买家侧 requestId 幂等；价格/口径/允差/单车载量全部快照（R3.6）。
-- over_tolerance、seal_abnormal、arrival_overdue、待补款为派生只读，不落列。
-- top_up_authorized_fen：买家确认收货时记录的补差授权额（分）；代确认/未授权为 NULL。
CREATE TABLE orders (
  id TEXT PRIMARY KEY,
  order_no TEXT NOT NULL UNIQUE,
  buyer_id TEXT NOT NULL REFERENCES buyers(id),
  seller_id TEXT NOT NULL REFERENCES sellers(id),
  quote_id TEXT NOT NULL REFERENCES quotes(id),
  contract_id TEXT NOT NULL REFERENCES contracts(id),
  request_id TEXT NOT NULL,
  source_site_id TEXT NOT NULL REFERENCES source_sites(id),
  delivery_address_id TEXT NOT NULL REFERENCES delivery_addresses(id),
  pickup_mode TEXT NOT NULL CHECK (pickup_mode IN ('DELIVERY', 'SELF_PICKUP')),
  quantity_kg INTEGER NOT NULL CHECK (quantity_kg > 0),
  required_arrival_at TEXT NOT NULL,
  ex_works_fen_per_ton INTEGER NOT NULL CHECK (ex_works_fen_per_ton > 0),
  freight_fen_per_ton INTEGER NOT NULL CHECK (freight_fen_per_ton >= 0),
  unit_price_fen_per_ton INTEGER NOT NULL CHECK (unit_price_fen_per_ton > 0),
  truck_capacity_kg INTEGER NOT NULL CHECK (truck_capacity_kg > 0),
  estimated_fen INTEGER NOT NULL CHECK (estimated_fen > 0),
  frozen_fen INTEGER NOT NULL CHECK (frozen_fen >= 0),
  settlement_basis TEXT NOT NULL CHECK (settlement_basis IN ('LOADED_WEIGHT', 'UNLOADED_WEIGHT')),
  tolerance_bp INTEGER NOT NULL CHECK (tolerance_bp >= 0),
  settlement_source TEXT NOT NULL DEFAULT 'CONTRACT'
    CHECK (settlement_source IN ('CONTRACT', 'ADJUDICATED')),
  dispute_id TEXT REFERENCES disputes(id),
  settlement_kg INTEGER CHECK (settlement_kg IS NULL OR settlement_kg > 0),
  settled_fen INTEGER CHECK (settled_fen IS NULL OR settled_fen >= 0),
  waived_fen INTEGER NOT NULL DEFAULT 0 CHECK (waived_fen >= 0),
  top_up_authorized_fen INTEGER CHECK (top_up_authorized_fen IS NULL OR top_up_authorized_fen >= 0),
  status TEXT NOT NULL CHECK (status IN (
    'PENDING_ACCEPT', 'ACCEPTED', 'FULFILLING', 'PENDING_BUYER_CONFIRM',
    'PENDING_SELLER_CONFIRM', 'DISPUTED', 'COMPLETED', 'REJECTED', 'CANCELLED'
  )),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (buyer_id, request_id)
);

-- 履约记录版本化：按 (order_id, version) 追加不覆盖，当前版本 = max(version)。
-- 自提模式卸货相关字段为 NULL；净重由服务端算差后写入。
CREATE TABLE fulfillments (
  order_id TEXT NOT NULL REFERENCES orders(id),
  version INTEGER NOT NULL CHECK (version >= 1),
  vehicle_plate TEXT,
  driver_name TEXT,
  driver_phone TEXT,
  registered_by TEXT REFERENCES identities(id),
  registered_at TEXT,
  load_before_kg INTEGER,
  load_after_kg INTEGER,
  loaded_kg INTEGER CHECK (loaded_kg IS NULL OR loaded_kg > 0),
  load_ticket_no TEXT,
  load_ticket_photo_ref TEXT,
  loaded_at TEXT,
  seal_no TEXT,
  seal_photo_ref TEXT,
  unload_before_kg INTEGER,
  unload_after_kg INTEGER,
  unloaded_kg INTEGER CHECK (unloaded_kg IS NULL OR unloaded_kg > 0),
  unload_ticket_no TEXT,
  unload_ticket_photo_ref TEXT,
  unloaded_at TEXT,
  unload_seal_no TEXT,
  seal_check TEXT CHECK (seal_check IN ('OK', 'ABNORMAL')),
  seal_check_photo_ref TEXT,
  seal_check_note TEXT,
  unload_recorded_by TEXT REFERENCES identities(id),
  submitted_by TEXT REFERENCES identities(id),
  created_at TEXT NOT NULL,
  PRIMARY KEY (order_id, version)
);

-- 追加式账本：金额恒正，方向由 type 表达；balance_after_fen 为交易后总余额快照。
-- 每单恰好一 FREEZE + 恰好一 DEDUCT 或 RELEASE（互斥由状态机事务保证），
-- 一笔到账至多一条 DEPOSIT、至多冲正一次，由部分唯一索引兜底。
CREATE TABLE ledger_entries (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id),
  buyer_id TEXT NOT NULL REFERENCES buyers(id),
  type TEXT NOT NULL CHECK (type IN ('DEPOSIT', 'FREEZE', 'DEDUCT', 'RELEASE', 'REVERSAL')),
  amount_fen INTEGER NOT NULL CHECK (amount_fen > 0),
  released_fen INTEGER CHECK (released_fen IS NULL OR released_fen >= 0),
  balance_after_fen INTEGER NOT NULL CHECK (balance_after_fen >= 0),
  payment_ref TEXT,
  order_id TEXT REFERENCES orders(id),
  reversal_of_id TEXT REFERENCES deposits(id),
  settlement_kg INTEGER,
  unit_price_fen_per_ton INTEGER,
  operator_id TEXT NOT NULL REFERENCES identities(id),
  note TEXT,
  created_at TEXT NOT NULL,
  CHECK (
    (type = 'DEPOSIT' AND payment_ref IS NOT NULL AND reversal_of_id IS NULL AND order_id IS NULL)
    OR (type = 'REVERSAL' AND reversal_of_id IS NOT NULL AND order_id IS NULL)
    OR (type IN ('FREEZE', 'DEDUCT', 'RELEASE')
        AND order_id IS NOT NULL AND payment_ref IS NULL AND reversal_of_id IS NULL)
  )
);

CREATE UNIQUE INDEX ledger_one_freeze_per_order
  ON ledger_entries(order_id) WHERE type = 'FREEZE';
CREATE UNIQUE INDEX ledger_one_deduct_per_order
  ON ledger_entries(order_id) WHERE type = 'DEDUCT';
CREATE UNIQUE INDEX ledger_one_release_per_order
  ON ledger_entries(order_id) WHERE type = 'RELEASE';
CREATE UNIQUE INDEX ledger_one_deposit_per_ref
  ON ledger_entries(payment_ref) WHERE type = 'DEPOSIT';
CREATE UNIQUE INDEX ledger_one_reversal_per_deposit
  ON ledger_entries(reversal_of_id) WHERE type = 'REVERSAL';

-- 订单事件：每次迁移与关键数据提交留痕（操作者、角色、动作、前后状态、数据版本引用）。
CREATE TABLE order_events (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id),
  actor_id TEXT NOT NULL REFERENCES identities(id),
  actor_role TEXT NOT NULL CHECK (actor_role IN ('buyer', 'seller', 'ops')),
  action TEXT NOT NULL,
  from_status TEXT,
  to_status TEXT,
  detail_json TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX order_events_by_order ON order_events(order_id, created_at);

-- 异议：每单至多一次（order_id UNIQUE）；一次终局裁决。
CREATE TABLE disputes (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL UNIQUE REFERENCES orders(id),
  raised_by TEXT NOT NULL REFERENCES identities(id),
  reason TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('OPEN', 'RESOLVED')),
  resolver_id TEXT REFERENCES identities(id),
  resolution TEXT CHECK (resolution IN ('KEEP', 'ADJUST')),
  reason_category TEXT,
  resolved_settlement_kg INTEGER CHECK (resolved_settlement_kg IS NULL OR resolved_settlement_kg > 0),
  fulfillment_version INTEGER,
  resolution_note TEXT,
  created_at TEXT NOT NULL,
  resolved_at TEXT
);

-- 争议证据：异议与补证均追加记录，双方互相可见。
CREATE TABLE dispute_evidence (
  id TEXT PRIMARY KEY,
  dispute_id TEXT NOT NULL REFERENCES disputes(id),
  party_role TEXT NOT NULL CHECK (party_role IN ('buyer', 'seller')),
  kind TEXT NOT NULL,
  ref TEXT,
  note TEXT,
  created_at TEXT NOT NULL
);

-- 账户事件：停用/恢复/冲正审计。
CREATE TABLE account_events (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id),
  action TEXT NOT NULL CHECK (action IN ('DISABLE', 'ENABLE', 'REVERSAL')),
  operator_id TEXT NOT NULL REFERENCES identities(id),
  reason TEXT,
  created_at TEXT NOT NULL
);
