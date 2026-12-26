# Design

## Context

本项目为单进程原生 Node 24（`node:http` + `node:sqlite`）+ 原生 ES Modules 前端应用，卖家与运营后台共用 `/`，买家 H5 使用 `/buyer/`，共享 [web/tokens.css](../../../web/tokens.css)。参见 [proposal.md](proposal.md) 了解业务动机与变更范围，参见 [specs/quotes/spec.md](specs/quotes/spec.md) 了解完整行为契约。

当前数据库版本为 `v3`（`PRAGMA user_version = 3`），[server/bootstrap.js](../../../server/bootstrap.js) 已定义基于北京时间到期日的合同有效性判断 `currentContracts`，[server/catalog.js](../../../server/catalog.js) 已建立 JSON 请求体读取、字段校验与错误类型模式。

## Goals / Non-Goals

**Goals:**

- 新增独立模块 [server/quotes.js](../../../server/quotes.js) 处理报价读写与权限/状态校验，避免膨胀 `server/index.js` 和 `server/catalog.js`。
- 通过 `v4` 迁移无损新增 `quotes` 表，复用现有 `sellers`、`source_sites`、`routes`、`delivery_addresses`、`buyers`、`contracts` 关系。
- 复用前端现有 [web/ui.js](../../../web/ui.js) 组件（`element`、`button`、`formatYuan`、`dataTable`、`formField`、`choice`）与设计令牌，保证桌面和 390px 窄屏的视觉和键盘交互一致性。
- 完整覆盖新库与 v3 旧库升级、角色隔离、隐私边界、停用/过期过滤及前后端失败恢复。

**Non-Goals:**

- 不实现买家选价下单（任务 03）、到账登记（任务 02）或任何资金账户余额变动。
- 不实现报价原地编辑或物理删除（同一货源地允许卖家通过再次发价自动替代旧有效价，保留历史记录用于追溯）。
- 不引入第三方日期选择库或前端构建工具。

## Decisions

### 1. 数据模型与 v4 迁移（`server/migrations/004-quotes.sql`）

新增 `quotes` 表并将 `classroomSchemaVersion` 升至 `4`：

```sql
CREATE TABLE quotes (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  seller_id TEXT NOT NULL REFERENCES sellers(id),
  source_site_id TEXT NOT NULL REFERENCES source_sites(id),
  ex_factory_fen_per_ton INTEGER NOT NULL CHECK (ex_factory_fen_per_ton > 0),
  valid_until TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'SUPERSEDED', 'REVOKED')),
  voided_at TEXT,
  idempotency_key TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_quotes_seller_created ON quotes (seller_id, created_at DESC, id DESC);
CREATE INDEX idx_quotes_source_valid ON quotes (source_site_id, status, valid_until);
CREATE UNIQUE INDEX idx_quotes_seller_idempotency
  ON quotes (seller_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
```

- **理由**：金额以正整数分 `ex_factory_fen_per_ton` 存储，避免浮点精度误差；`valid_until`、`created_at` 与 `voided_at` 统一存 UTC ISO 8601 字符串（`YYYY-MM-DDTHH:mm:ss.sssZ`）；`status` 持久化记录 `ACTIVE` / `SUPERSEDED`（同货源新价覆盖） / `REVOKED`（货源停用永久作废），保证历史可追溯且停用恢复后旧价不会误复活；部分唯一索引 `idx_quotes_seller_idempotency` 在服务端保证重试幂等。
- **替代方案**：在 `quotes` 表冗余保存运费或到站价 → 拒绝，因为运费维护在 `routes` 表且按收货站变化，同一货源地对应多条线路，实时联查 `routes` 可保证运费修改或线路停用立即生效（后续任务 03 下单时锁定当时到站价快照）。
- **编码生成**：使用 `QTE-001` 递增编码（在 `BEGIN IMMEDIATE` 事务中按现有 `QTE-%` 最大序号 + 1 生成，类似 `server/catalog.js` 的编码策略），主键使用 `'quote-' + randomUUID()`。

### 2. API 契约与事务边界（`server/quotes.js` + `server/catalog.js` + `server/index.js`）

- **`POST /api/quotes`**：
  - 路由与鉴权：只读模式直接返回 403 `READ_ONLY`；校验 Bearer 身份（无效 401 `UNAUTHORIZED`，非 `seller` 返回 403 `FORBIDDEN`）。
  - 可选请求头 `Idempotency-Key`（去首尾空白后 1 至 128 个非空字符）：若该卖家已存在同 `idempotency_key` 记录且请求三字段一致，直接返回原记录（HTTP 200，不重复插入）；若字段不一致返回 409 `CONFLICT`。
  - 请求体（`application/json`，最大 16KB，严格校验允许字段）：
    ```json
    {
      "sourceSiteId": "source-01",
      "exFactoryFenPerTon": 480000,
      "validUntil": "2026-12-27T12:00:00.000Z"
    }
    ```
  - 校验规则：
    - `sourceSiteId` 非空字符串；在 `BEGIN IMMEDIATE` 事务内查询 `source_sites WHERE id = ? AND seller_id = ?`，不存在返回 404 `NOT_FOUND`，`status !== 'ENABLED'` 返回 409 `CONFLICT`（提示停用货源地不能发布报价）。
    - 校验当前卖家存在至少一份生效购销合同（买家 `APPROVED` 且按北京时间 `currentContracts` 为 `ACTIVE`），否则返回 409 `CONFLICT`；并校验 `validUntil` 不晚于最新生效合同到期日的北京时间 `23:59:59.999+08:00`，超期返回 400 `INVALID_INPUT`。
    - `exFactoryFenPerTon` 必须为安全正整数分（`1` 至 `100_000_000`，即 0.01 元/吨至 1,000,000.00 元/吨），否则返回 400 `INVALID_INPUT`。
    - `validUntil` 必须为带时区信息的有效 ISO 8601 时间（正则校验并 `Number.isFinite(Date.parse(...))`），归一化为 UTC ISO 字符串后必须严格大于当前服务端时间 `nowIso`，否则返回 400 `INVALID_INPUT`。
  - 写入与返回：在同一 `BEGIN IMMEDIATE` 事务内先执行 `UPDATE quotes SET status = 'SUPERSEDED', voided_at = ? WHERE seller_id = ? AND source_site_id = ? AND status = 'ACTIVE'`，再插入新报价，计算当前 `activeRouteCount` 及实时展示状态（`activeRouteCount > 0 ? 'ACTIVE' : 'UNROUTABLE'`），返回 HTTP 201 及新报价对象。

- **货源停用联动（`PUT /api/source-sites/{id}`，`server/catalog.js`）**：
  - 在 `writeCatalog` 的 `BEGIN IMMEDIATE` 事务内，当货源地保存为 `DISABLED` 时，同步将 `quotes` 中该卖家该货源地所有 `status = 'ACTIVE'` 的记录更新为 `status = 'REVOKED', voided_at = updated_at`。

- **`GET /api/quotes`**：
  - 鉴权：未认证返回 401 `UNAUTHORIZED`；`ops` 返回 403 `FORBIDDEN`。
  - **卖家视图**（`role === 'seller'`）：在只读事务快照中联查 `quotes`、`source_sites` 及关联启用线路数（沿用 `currentContracts` + 买家审核通过 + 收货地 `APPROVED` + 线路 `ENABLED` 统计数量），**严禁查询或返回任何买家站点字段**。按 `created_at DESC, id DESC` 排序，每条返回：
    ```json
    {
      "quotes": [
        {
          "id": "quote-...",
          "code": "QTE-001",
          "sourceSiteId": "source-01",
          "sourceSiteCode": "SRC-JS-001",
          "sourceSiteName": "启海课堂 LNG 接收站",
          "sourceSiteStatus": "ENABLED",
          "exFactoryFenPerTon": 480000,
          "validUntil": "2026-12-27T12:00:00.000Z",
          "createdAt": "2026-12-26T02:30:00.000Z",
          "status": "ACTIVE",
          "activeRouteCount": 1
        }
      ]
    }
    ```
    状态计算优先级：`SUPERSEDED`（已替代）→ `REVOKED`（已作废）→ `sourceSiteStatus !== 'ENABLED'` 时 `SOURCE_DISABLED`（货源已停用）→ `validUntil <= nowIso` 时 `EXPIRED`（已过期）→ `activeRouteCount === 0` 时 `UNROUTABLE`（不可配送）→ 否则 `ACTIVE`（有效中）。
  - **买家视图**（`role === 'buyer'`）：
    - 必传查询参数 `deliveryAddressId`（缺失或空白返回 400 `INVALID_INPUT`）。
    - 在只读事务快照中校验 `delivery_addresses WHERE id = ? AND buyer_id = ? AND status = 'APPROVED'`，不存在返回 404 `NOT_FOUND`。
    - 校验买家企业 `status = 'APPROVED'`，通过 `currentContracts` 联查有效合同（`c.status = 'ACTIVE'`）、`quotes q`（`q.status = 'ACTIVE'`）、`source_sites s`（`s.status = 'ENABLED'`）、`routes r`（`r.delivery_address_id = ? AND r.status = 'ENABLED'`）以及 `q.valid_until > ?`（服务端当前 UTC 时间）。
    - 按 `q.ex_factory_fen_per_ton + r.freight_fen_per_ton ASC, q.created_at DESC, q.id DESC` 排序，返回：
      ```json
      {
        "deliveryAddress": { "id": "address-01", "code": "DST-JS-001", "name": "太仓课堂收货站" },
        "quotes": [
          {
            "id": "quote-...",
            "code": "QTE-001",
            "sellerId": "seller-01",
            "sellerName": "课堂卖家 A",
            "sourceSiteId": "source-01",
            "sourceSiteCode": "SRC-JS-001",
            "sourceSiteName": "启海课堂 LNG 接收站",
            "sourceRegion": { "province": "江苏省", "city": "南通市", "district": "如东县" },
            "routeId": "route-01",
            "routeCode": "RTE-001",
            "deliveryAddressId": "address-01",
            "exFactoryFenPerTon": 480000,
            "freightFenPerTon": 20000,
            "deliveredFenPerTon": 500000,
            "validUntil": "2026-12-27T12:00:00.000Z",
            "createdAt": "2026-12-26T02:30:00.000Z"
          }
        ]
      }
      ```
  - **方法校验**：`/api/quotes` 仅支持 `GET` 与 `POST`，其余方法返回 405 `METHOD_NOT_ALLOWED`（`Allow: GET, POST`）。

### 3. 前端架构与状态管理

- **卖家后台 [web/features/seller-quotes.js](../../../web/features/seller-quotes.js)**：
  - 在 [web/app.js](../../../web/app.js) 中为 `seller-quotes` 绑定 `render: showSellerQuotes`、`summary` 并加入 `refresh` 按钮白名单；在 [server/index.js](../../../server/index.js) 注册静态脚本 `/features/seller-quotes.js`。
  - 页面包含两块面板：
    1. **发布报价表单卡片**：仅当 `data.catalogWritable === true` 时可提交（只读模式显示只读提示）。包含货源地下拉（仅来源于 `data.sourceSites`，不展示停用货源）、出厂价输入框（单位明确标注「元/吨」，前端校验正数且最多两位小数并安全换算为整数分，避免浮点乘 100 误差）、有效期 `datetime-local` 输入框（默认预填次日 18:00 或 24 小时后，提交时转为 UTC ISO 时间）。提交中禁用按钮并提示「正在发布报价…」，成功后清空出厂价并重新请求 `GET /api/quotes` 刷新列表，显示明确成功反馈；失败时展示服务端错误文案并保留表单输入。
    2. **已发布报价列表**：复用 `dataTable`，展示报价编码、货源地、出厂价（元/吨）、有效期、可配送启用线路数、状态徽章（有效中 / 已过期 / 货源已停用）与发布时间。加载时依赖 `app.js` 统一的 `loading` / `error` / `retry` 机制，空列表显示「暂未发布报价，请先在上方选择货源地发布。」。

- **买家 H5 [web/buyer/quotes.js](../../../web/buyer/quotes.js) + [web/buyer/app.js](../../../web/buyer/app.js)**：
  - 移除 `tabs.quotes` 的 `pending: true`，在 [server/index.js](../../../server/index.js) 注册 `/buyer/quotes.js`。
  - 在 `load()` 中根据 `active === 'quotes'` 分流：先读买家资料获取可用 `deliveryAddresses`（若无可用收货地，展示引导去「资料」页新增收货地的空态；若无有效合同，提示当前合同未生效）。
  - 选中收货站逻辑：优先读取 URL 查询参数 `deliveryAddressId`（若仍在可用收货地中），否则默认选第一个可用收货地；切换站点时同步 `history.replaceState` 保留当前站点、取消上一次在途请求（`AbortController`），并重新请求 `GET /api/quotes?deliveryAddressId=...`。
  - 报价卡片：清晰突出 **到站价（元/吨）**，并列显示 **出厂价（元/吨）**、**每吨运费（元/吨）**、货源地名称与区域、线路编码和有效期；同时支持加载态、空态（区分“当前站点暂无有效报价”与“暂无可用收货地”）、失败态与重试按钮。

- **金额换算**：元转分采用字符串正则解析（如 `/^\d+(?:\.\d{1,2})?$/` 拆分元和分再转整数），杜绝 `Number('4800.12') * 100` 之类的二进制浮点误差；展示全部复用 `formatYuan`。

## Risks / Trade-offs

- **[时钟与本地时区差异]** → `datetime-local` 使用浏览器本地时区，前端将其构造 `new Date(value).toISOString()` 发送 UTC 给服务端，服务端按 UTC ISO 比较并存储；展示时按 `zh-CN` 本地时间精确到分钟格式化，避免跨时区歧义。
- **[只读/测试时间边界]** → 自动化测试需要覆盖“报价刚过期”场景，可通过直接向 SQLite 插入已过期记录或在 `createClassroomServer` / `quotes.js` 中支持当前时间查询（服务端默认 `new Date().toISOString()`，无需暴露额外公共参数）来稳定复现。
- **[已有测试断言]** → `tests/server.test.js` 中原先断言 `/features/seller-quotes.js` 和 `/api/quotes` 返回 404，按开发标准需仅替换报价相关的留白断言，保留 `orders`、`deposits`、`ledger` 的留白断言不变。

## Migration Plan

1. 在 `server/database.js` 将 `classroomSchemaVersion` 从 `3` 升级为 `4`，在事务中为 `version < 4` 执行 `server/migrations/004-quotes.sql`。
2. `tests/quotes.test.js` 专门构造 v3 旧库（含自定义余额和地点）测试无损升级到 v4，并验证全新空库初始化。
3. 回滚策略：未归档前如回退代码，仅需使用新数据库路径或删去新建测试库，不改动已有表的列结构。
