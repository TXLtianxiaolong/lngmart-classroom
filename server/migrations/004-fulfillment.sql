-- 上传暂存与提交分开。只有提交业务版本时才绑定凭证，不能跨单或篡改历史附件。
CREATE TABLE evidence (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id),
  kind TEXT NOT NULL CHECK (kind IN ('load', 'unload', 'issue', 'termination', 'adjustment')),
  file_name TEXT NOT NULL,
  media_type TEXT NOT NULL CHECK (media_type IN ('image/png', 'image/jpeg', 'application/pdf')),
  content BLOB NOT NULL CHECK (length(content) BETWEEN 1 AND 2097152),
  uploaded_by TEXT NOT NULL,
  uploaded_at TEXT NOT NULL,
  submitted_at TEXT
) STRICT;
CREATE INDEX evidence_by_order ON evidence(order_id);

-- 订单文档保留逐轮业务资料。每个结算主键和在办调整单由数据库再次防重。
CREATE TABLE settlements (
  order_id TEXT PRIMARY KEY REFERENCES orders(id),
  kind TEXT NOT NULL CHECK (kind IN ('normal', 'termination')),
  basis_version INTEGER NOT NULL CHECK (basis_version > 0),
  amount_fen INTEGER NOT NULL CHECK (amount_fen >= 0),
  buyer_actor TEXT NOT NULL,
  buyer_confirmed_at TEXT NOT NULL,
  seller_actor TEXT NOT NULL,
  settled_at TEXT NOT NULL
) STRICT;

CREATE TABLE adjustments (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES settlements(order_id),
  status TEXT NOT NULL CHECK (status IN ('PENDING', 'RETURNED', 'DONE')),
  version INTEGER NOT NULL CHECK (version > 0),
  paid_fen INTEGER NOT NULL CHECK (paid_fen >= 0),
  correct_fen INTEGER NOT NULL CHECK (correct_fen >= 0),
  settled_at TEXT
) STRICT;
CREATE UNIQUE INDEX one_open_adjustment ON adjustments(order_id) WHERE status <> 'DONE';
