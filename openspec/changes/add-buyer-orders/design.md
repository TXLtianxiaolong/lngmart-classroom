# Design

## Context

当前数据库为 `v5`（含基础资料、合同、账户、报价、到账与 `ledger_entries` 流水表），任务 01（发价查价）、工作台悬浮 AI 助手与任务 02（运营登记到账）均已就绪。现在推进任务 03（买家选价下单），使买家能从报价卡片发起下单、服务端原子锁价并冻结预计货款、买卖双方同步查看同一笔「待接单」订单，并同步打通悬浮 AI 助手的真实订单查询工具。详见 [proposal.md](proposal.md) 与 [specs/orders/spec.md](specs/orders/spec.md)。

## Goals / Non-Goals

**Goals:**

- 通过 `v6` 迁移新增 `orders` 表，下单瞬时固化单价快照（出厂价、运费、到站价）、采购吨数（百分吨整数）、预计货款、冻结金额与合同结算口径。
- 在单个 `BEGIN IMMEDIATE` 事务内原子写入 `orders`、增加 `accounts.reserved_fen`（总余额不变）并记入一条 `FREEZE` 流水到 `ledger_entries`，配合 `Idempotency-Key` 杜绝重复下单重复冻结。
- 延续列表优先 + 原生 `<dialog>` 弹窗交互：买家在报价卡片点击「选此报价下单」弹出核价弹窗；买家「我的订单」与卖家「订单履约」直接展示真实订单列表。
- 按前后端与 AI 模块互斥文件边界拆为 4 条并行轨道 + 1 条汇合轨道。

**Non-Goals:**

- 不实现卖家接单、开始配送、提交装卸凭证（任务 04）、买卖双方交割确认与扣款解冻（任务 05）或取消订单；`/api/orders/{id}/*` 继续返回 404。
- 不开放运营 `GET /api/ledger` 或 `/?page=ops-ledger`（留给任务 06）。

## Parallel Ownership Matrix（并行分轨与文件归属）

| 并行轨道                      | 归属范围                                                              | 独占文件（零重叠）                                                                                                              | 独立验证                                                                                             |
| ----------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| **Track B1（后端订单核心）**  | v6 迁移 + `orders.js` + 事务冻结/幂等/锁价单测                        | `server/migrations/006-orders.sql`、`server/database.js`、`server/orders.js`、`tests/orders.test.js`                            | `node --test tests/orders.test.js`                                                                   |
| **Track B2（AI 查订单工具）** | 升级卖家 `list_orders` 与买家 `list_buyer_orders` 读真实 `orders` 表  | `server/ai/seller-tools.js`、`server/ai/buyer-tools.js`、`tests/ai-seller-tools.test.js`、`tests/ai-buyer-tools.test.js`        | `node --test tests/ai-seller-tools.test.js tests/ai-buyer-tools.test.js`                             |
| **Track F1（前端买家端）**    | 报价卡片下单弹窗 + 买家「我的订单」列表页                             | `web/buyer/order-modal.js`、`web/buyer/orders.js`、`web/buyer/quotes.js`、`web/buyer/app.js`、`web/buyer/styles.css`            | `pnpm exec eslint web/buyer/order-modal.js web/buyer/orders.js web/buyer/quotes.js web/buyer/app.js` |
| **Track F2（前端卖家端）**    | 卖家「订单履约」列表页 + 菜单接入                                     | `web/features/seller-orders.js`、`web/app.js`                                                                                   | `pnpm exec eslint web/features/seller-orders.js web/app.js`                                          |
| **Track INT（汇合集成）**     | `server/index.js` 路由与静态注册 + 留白/版本断言同步 + 双端浏览器验收 | `server/index.js`、`tests/server.test.js`、`tests/catalog.test.js`、`tests/deposits.test.js`、`tests/ai-assistant-http.test.js` | 全量单测 + 桌面/390px 跨三角色联调点验                                                               |

## Decisions

### 1. 数据模型与 v6 迁移（`server/migrations/006-orders.sql`）

将 `classroomSchemaVersion` 升至 `6`，创建 `orders` 表：

```sql
CREATE TABLE orders (
  id TEXT PRIMARY KEY,
  order_no TEXT NOT NULL UNIQUE,
  buyer_id TEXT NOT NULL REFERENCES buyers(id),
  seller_id TEXT NOT NULL REFERENCES sellers(id),
  account_id TEXT NOT NULL REFERENCES accounts(id),
  contract_id TEXT NOT NULL REFERENCES contracts(id),
  quote_id TEXT NOT NULL REFERENCES quotes(id),
  source_site_id TEXT NOT NULL REFERENCES source_sites(id),
  delivery_address_id TEXT NOT NULL REFERENCES delivery_addresses(id),
  route_id TEXT NOT NULL REFERENCES routes(id),
  settlement_basis TEXT,
  ex_factory_fen_per_ton INTEGER NOT NULL CHECK (ex_factory_fen_per_ton > 0),
  freight_fen_per_ton INTEGER NOT NULL CHECK (freight_fen_per_ton >= 0),
  delivered_fen_per_ton INTEGER NOT NULL CHECK (delivered_fen_per_ton = ex_factory_fen_per_ton + freight_fen_per_ton),
  planned_tons_hundredths INTEGER NOT NULL CHECK (planned_tons_hundredths BETWEEN 10 AND 50000),
  estimated_fen INTEGER NOT NULL CHECK (estimated_fen > 0),
  frozen_fen INTEGER NOT NULL CHECK (frozen_fen >= 0),
  required_arrival_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (
    status IN (
      'PENDING_ACCEPTANCE',
      'ACCEPTED',
      'IN_FULFILLMENT',
      'PENDING_BUYER_CONFIRM',
      'PENDING_SELLER_CONFIRM',
      'COMPLETED',
      'CANCELLED'
    )
  ),
  idempotency_key TEXT,
  created_by TEXT NOT NULL REFERENCES identities(id),
  created_at TEXT NOT NULL
);

CREATE INDEX idx_orders_buyer_created ON orders (buyer_id, created_at DESC, id DESC);
CREATE INDEX idx_orders_seller_created ON orders (seller_id, created_at DESC, id DESC);
CREATE UNIQUE INDEX idx_orders_buyer_idempotency
  ON orders (buyer_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
```

- **金额与吨数精度**：`planned_tons_hundredths` 存整数百分吨（例如 `20` 吨存 `2000`，范围 `10..50000` 即 `0.10..500.00` 吨）。预计货款使用 `BigInt` 精确计算：
  `estimatedFen = Number((BigInt(deliveredFenPerTon) * BigInt(plannedTonsHundredths) + 50n) / 100n)`。
- **瞬时锁价**：`ex_factory_fen_per_ton`、`freight_fen_per_ton`、`delivered_fen_per_ton` 与 `settlement_basis` 在建单时固化写入 `orders`，后续调运费、替代报价或合同到期都不会篡改已成立订单。
- **订单号生成**：在 `BEGIN IMMEDIATE` 事务中按现有 `ORD-[0-9]*` 最大序号 + 1 生成 `ORD-001` 递增编号。

### 2. 服务端接口契约（`server/orders.js` + `server/index.js`）

- **`POST /api/orders`**：
  - 鉴权与只读：只读返 403 `READ_ONLY`；未认证返 401 `UNAUTHORIZED`；非 `buyer` 返 403 `FORBIDDEN`。
  - 可选 `Idempotency-Key` 请求头（1..128 有效字符）。
  - 请求体（`application/json`，≤ 16KB，白名单字段 `['quoteId', 'deliveryAddressId', 'plannedTons', 'requiredArrivalAt']`）：
    ```json
    {
      "quoteId": "quote-...",
      "deliveryAddressId": "address-01",
      "plannedTons": 20,
      "requiredArrivalAt": "2026-12-27T08:00:00.000Z"
    }
    ```
  - `plannedTons` 校验：接受数字或合法十进制字符串（最多两位小数），转换后 `plannedTonsHundredths` 必须在 `10 .. 50000`（`0.10 .. 500.00` 吨）。
  - `requiredArrivalAt` 校验：严格 ISO 8601 带时区时间戳，解析后必须严格晚于当前时间 `nowMs`。
  - `BEGIN IMMEDIATE` 事务步骤：
    1. 若提供 `Idempotency-Key`：查 `orders WHERE buyer_id = ? AND idempotency_key = ?`，存在且 4 项输入一致 → 返回 `{ created: false, order, account }`（HTTP 200，不重复冻结）；不一致 → 409 `CONFLICT`。
    2. 校验 `delivery_addresses WHERE id = ? AND buyer_id = ? AND status = 'APPROVED'`（否则 404 `NOT_FOUND`）。
    3. 校验买家 `buyers.status = 'APPROVED'`、账户 `accounts.status = 'ACTIVE'`（否则 409 `CONFLICT`）。
    4. 校验报价 `quotes WHERE id = ?`：不存在返 404；`status !== 'ACTIVE'` 或 `valid_until <= nowIso` 返 409 `CONFLICT`（报价已失效或过期）。
    5. 校验货源 `source_sites.status = 'ENABLED'`、线路 `routes WHERE source_site_id = ? AND delivery_address_id = ? AND status = 'ENABLED'`、合同 `currentContracts`（`buyer_id = ?, seller_id = ?, status = 'ACTIVE'`），任一不满足返 409 `CONFLICT`。
    6. 计算 `deliveredFenPerTon = quote.exFactoryFenPerTon + route.freightFenPerTon` 与 `estimatedFen`，校验 `Number.isSafeInteger(estimatedFen)` 与 `Number.isSafeInteger(account.reservedFen + estimatedFen)`。
    7. **余额守卫**：`availableFen = account.totalFen - account.reservedFen`；若 `availableFen < estimatedFen`，抛出 `OrderError(409, 'INSUFFICIENT_BALANCE', '可用余额不足：本单预计货款 ' + yuan(estimatedFen) + ' 元，当前可用余额 ' + yuan(availableFen) + ' 元，还差 ' + yuan(estimatedFen - availableFen) + ' 元。')`。
    8. 原子写入：`INSERT INTO orders`（`status = 'PENDING_ACCEPTANCE'`, `frozen_fen = estimatedFen`）→ `UPDATE accounts SET reserved_fen = reserved_fen + ? WHERE id = ?` → `INSERT INTO ledger_entries`（`entry_type = 'FREEZE'`, `reference_type = 'ORDER'`, `reference_id = orderId`, `reference_no = orderNo`, `amount_fen = estimatedFen`, `balance_total_fen = account.totalFen`, `balance_reserved_fen = newReservedFen`）→ `COMMIT`。
    9. 返回 HTTP 201 `{ order, account }`。
- **`GET /api/orders`**：
  - 未认证返 401；`ops` 返 403 `FORBIDDEN`。
  - `buyer` 返回 `WHERE o.buyer_id = ?` 的订单数组；`seller` 返回 `WHERE o.seller_id = ?` 的订单数组；按 `o.created_at DESC, o.id DESC` 排序。
  - 每条订单视图包含：`id`、`orderNo`、`status`（`PENDING_ACCEPTANCE` 等）、`buyerId`、`buyerName`、`sellerId`、`sellerName`、`quoteId`、`quoteCode`、`sourceSiteId`、`sourceSiteCode`、`sourceSiteName`、`deliveryAddressId`、`deliveryAddressCode`、`deliveryAddressName`、`deliveryAddress`、`routeId`、`routeCode`、`settlementBasis`、`exFactoryFenPerTon`、`freightFenPerTon`、`deliveredFenPerTon`、`plannedTons`、`plannedTonsHundredths`、`estimatedFen`、`frozenFen`、`requiredArrivalAt`、`createdAt`。
- **方法校验**：`/api/orders` 仅支持 `GET`/`POST`，其余返 405 `Allow: GET, POST`。

### 3. 前端与 AI 协同设计

- **买家下单弹窗 (`web/buyer/order-modal.js` + `web/buyer/quotes.js`)**：
  - 报价卡片底部当 `view.catalogWritable === true` 时展示主按钮「选此报价下单」（只读隐藏）。
  - 弹窗复用 `<dialog class="catalog-dialog order-dialog">`，顶部展示货源地 → 收货站、锁定到站价（元/吨）、当前可用余额；表单含 `采购吨数（吨）`（默认 `view.plannedTons || 20`）与 `要求到站时间`（默认次日 16:00）；输入吨数时实时用 `BigInt` 试算显示「预计货款（元）」和「下单后预计剩余可用余额（元）」，余额不足时标红提示；提交带草稿级 `Idempotency-Key` 防重，成功后显示订单号并提供「查看我的订单」（`/buyer/?page=orders`）链接，同时刷新买家当前可用余额。
- **买家「我的订单」页 (`web/buyer/orders.js` + `web/buyer/app.js`)**：
  - 移除 `tabs.orders.pending`，在 `load()` 中 `active === 'orders'` 分支拉取 `GET /api/orders`，渲染订单卡片列表（突出订单号、`待接单` 状态徽章、货源地 → 收货站、采购吨数、到站价、预计货款/已冻结金额、要求到站时间与下单时间），空态提供「前往采购报价」按钮。
- **卖家「订单履约」页 (`web/features/seller-orders.js` + `web/app.js`)**：
  - 移除 `pages['seller-orders'].pending` 并加入 `refresh` 按钮白名单；调用 `GET /api/orders`，复用 `searchableList` 展示订单号、状态徽章、买家企业、货源地、收货站、采购吨数、到站价（元/吨）、预计货款（元）、要求到站时间与下单时间（暂不展示任务 04/05 动作按钮）。
- **AI 助手订单查询 (`server/ai/seller-tools.js` & `server/ai/buyer-tools.js`)**：
  - 检查 `orders` 表存在时（测试/运行时均有 v6 表），`list_orders` 与 `list_buyer_orders` 查询真实归属订单（支持状态/订单号展示），无订单时友好引导下单或等待买家下单，有订单时返回订单号、状态「待接单」、货源/收货站与预计货款，附带直达 `/?page=seller-orders` 或 `/buyer/?page=orders` 的跳转动作。

## Risks / Trade-offs

- **[既有测试断言更新]** → `tests/server.test.js`（`/features/seller-orders.js`、`/api/orders` 404）、`tests/catalog.test.js`（`POST /api/orders` 404）、`tests/deposits.test.js`（`version === 5`）和 `tests/ai-assistant-http.test.js`（原先断言 `list_orders`/`list_buyer_orders` 含「尚未开放」）需在 Track INT 中精确同步，同时严格保留 `/api/orders/{id}/accept|start|fulfill|buyer-confirm|confirm|cancel` 与 `/api/ledger` 返回 404 的留白断言。
- **[小数吨数金额四舍五入]** → 使用 `BigInt` 百分吨计算并四舍五入到分，前后端采用完全一致的算式，保证弹窗试算与服务端冻结金额一分不差。
