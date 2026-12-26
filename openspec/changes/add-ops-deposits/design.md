# Design

## Context

当前项目数据库为 `v4`（含基础资料、合同、账户与报价表），卖家发价与买家查价（任务 01）已归档，工作台悬浮 AI 助手已完成（且约定运营后台不挂载 AI）。运营后台的 `/?page=ops-accounts` 已可查看买家审核状态、合同与三项余额，而 `/?page=ops-deposits` 仍处于 `pending: true`。参见 [proposal.md](proposal.md) 与 [specs/deposits/spec.md](specs/deposits/spec.md)。

## Goals / Non-Goals

**Goals:**

- 通过 `v5` 迁移新增 `deposits` 与 `ledger_entries` 表，在到账登记的单一 `BEGIN IMMEDIATE` 事务内原子写入到账记录、更新 `accounts.total_fen` 并记录 `DEPOSIT` 流水（为后续任务 06 资金流水核对奠定准确账本基础）。
- 以 `payment_no` 全局唯一索引与事务内查重实现绝对幂等防重（同单号同买家同金额只加账一次，同单号异买家/异金额返回 409 冲突）。
- 延续“列表优先 + 工具栏 `+` 模态弹窗”交互风格，在 `/?page=ops-deposits` 直接展示买家账户余额概览与可搜索到账记录表，点击 `+ 登记到账` 弹出 `<dialog>` 完成入账。
- 按前后端互斥文件边界拆分，便于多 Agent 并行开发。

**Non-Goals:**

- 不开放 `GET /api/ledger` 或 `/?page=ops-ledger` 流水查询页（留给任务 06）。
- 不实现退款、撤销到账、下单冻结或扣款（留给任务 03/05）。
- 不向运营后台挂载 AI 悬浮助手。

## Parallel Ownership Matrix（并行分轨与文件归属）

| 并行轨道                           | 归属范围                                               | 独占文件（零重叠）                                                                                                | 独立验证                                                   |
| ---------------------------------- | ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| **Track B1（后端迁移与到账服务）** | v5 迁移 + `deposits.js` + 事务/幂等/权限单测           | `server/migrations/005-deposits-ledger.sql`、`server/database.js`、`server/deposits.js`、`tests/deposits.test.js` | `node --test tests/deposits.test.js`                       |
| **Track F1（前端运营到账页）**     | 到账列表 + 余额概览 + `+ 登记到账` 模态弹窗 + 菜单挂载 | `web/features/ops-deposits.js`、`web/app.js`                                                                      | `pnpm exec eslint web/features/ops-deposits.js web/app.js` |
| **Track INT（汇合集成与验证）**    | 路由/静态资源注册 + 留白断言更新 + 端到端浏览器验收    | `server/index.js`、`tests/server.test.js`                                                                         | 全量单测 + 桌面/390px 跨角色核账点验                       |

## Decisions

### 1. 数据模型与 v5 迁移（`server/migrations/005-deposits-ledger.sql`）

将 `classroomSchemaVersion` 从 `4` 升至 `5`，在事务中执行：

```sql
CREATE TABLE deposits (
  id TEXT PRIMARY KEY,
  buyer_id TEXT NOT NULL REFERENCES buyers(id),
  account_id TEXT NOT NULL REFERENCES accounts(id),
  payment_no TEXT NOT NULL UNIQUE,
  amount_fen INTEGER NOT NULL CHECK (amount_fen > 0),
  recorded_by TEXT NOT NULL REFERENCES identities(id),
  created_at TEXT NOT NULL
);

CREATE INDEX idx_deposits_created ON deposits (created_at DESC, id DESC);
CREATE INDEX idx_deposits_buyer_created ON deposits (buyer_id, created_at DESC, id DESC);

CREATE TABLE ledger_entries (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id),
  buyer_id TEXT NOT NULL REFERENCES buyers(id),
  entry_type TEXT NOT NULL CHECK (entry_type IN ('DEPOSIT', 'FREEZE', 'UNFREEZE', 'DEDUCT')),
  reference_type TEXT NOT NULL CHECK (reference_type IN ('DEPOSIT', 'ORDER')),
  reference_id TEXT NOT NULL,
  reference_no TEXT NOT NULL,
  amount_fen INTEGER NOT NULL CHECK (amount_fen > 0),
  balance_total_fen INTEGER NOT NULL CHECK (balance_total_fen >= 0),
  balance_reserved_fen INTEGER NOT NULL CHECK (balance_reserved_fen BETWEEN 0 AND balance_total_fen),
  created_by TEXT NOT NULL REFERENCES identities(id),
  created_at TEXT NOT NULL,
  UNIQUE (entry_type, reference_type, reference_no)
);

CREATE INDEX idx_ledger_created ON ledger_entries (created_at DESC, id DESC);
CREATE INDEX idx_ledger_ref_no ON ledger_entries (reference_no);
```

- **理由**：
  - `deposits.payment_no UNIQUE` + `ledger_entries UNIQUE(entry_type, reference_type, reference_no)` 构成数据库层双保险，即使并发请求也绝不会重复入账或重复记账。
  - `ledger_entries` 预先支持 `DEPOSIT`/`FREEZE`/`UNFREEZE`/`DEDUCT` 四种标准流水类型及余额快照，后续任务 03/05/06 无需改写到账逻辑即可直接按付款单号与订单号核账。

### 2. 服务端接口契约（`server/deposits.js` + `server/index.js`）

- **`POST /api/deposits`**：
  - 权限与模式：只读模式返回 403 `READ_ONLY`；未认证返回 401 `UNAUTHORIZED`；非 `ops` 角色返回 403 `FORBIDDEN`。
  - 请求体（`application/json`，最大 16KB，白名单字段 `['buyerId', 'paymentNo', 'amountFen']`）：
    ```json
    {
      "buyerId": "buyer-01",
      "paymentNo": "PAY-20261226-001",
      "amountFen": 10000000
    }
    ```
  - 输入校验：
    - `buyerId`：非空字符串；
    - `paymentNo`：去首尾空白后长度 `1..64`，不允许空白字符或控制字符（`/^\S{1,64}$/` 且无 `\0`）；
    - `amountFen`：安全正整数分（`1 .. 100_000_000_000`，即 0.01 元至 10 亿元）。
  - `BEGIN IMMEDIATE` 事务逻辑：
    1. 查询 `deposits` 是否已存在 `payment_no = ?`：
       - 若存在：比对 `existing.buyer_id === buyerId && existing.amount_fen === amountFen`。一致则读取当前账户快照并返回 `{ created: false, duplicate: true, deposit, account }`（HTTP 200，**不改余额、不写流水**）；不一致则抛出 `DepositError(409, 'CONFLICT', '付款单号 ' + paymentNo + ' 已用于另一笔到账记录，请核对付款单号、买家企业与金额。')`。
    2. 查询 `buyers WHERE id = ?`：不存在返 404 `NOT_FOUND`；`status !== 'APPROVED'` 返 409 `CONFLICT`（未审核通过的企业不能登记到账）。
    3. 查询 `accounts WHERE buyer_id = ?`：不存在或 `status !== 'ACTIVE'` 返 409 `CONFLICT`（资金账户未开立或状态异常）。
    4. 溢出保护：校验 `Number.isSafeInteger(account.totalFen + amountFen)`，否则返 400 `INVALID_INPUT`。
    5. 成组写入：
       - `INSERT INTO deposits (...)`；
       - `UPDATE accounts SET total_fen = total_fen + ? WHERE id = ?`；
       - `INSERT INTO ledger_entries (...)`（`entry_type='DEPOSIT'`, `reference_type='DEPOSIT'`, `reference_id=depositId`, `reference_no=paymentNo`, `balance_total_fen=newTotalFen`, `balance_reserved_fen=account.reservedFen`）；
       - `COMMIT`，返回 HTTP 201 `{ duplicate: false, deposit, account }`。
- **`GET /api/deposits`**：
  - 仅允许 `ops` 身份（401 未认证，403 非运营），只读事务快照查询 `deposits` 联查 `buyers` 与 `identities`，按 `created_at DESC, id DESC` 排序返回：
    ```json
    {
      "deposits": [
        {
          "id": "deposit-...",
          "buyerId": "buyer-01",
          "buyerName": "课堂买家 A",
          "accountId": "account-01",
          "paymentNo": "PAY-20261226-001",
          "amountFen": 10000000,
          "recordedBy": "user-ops",
          "recordedByName": "运营同学",
          "createdAt": "2026-12-26T04:30:00.000Z"
        }
      ],
      "writable": true
    }
    ```
- **方法校验**：`/api/deposits` 仅支持 `GET` 与 `POST`，其余返回 405 `METHOD_NOT_ALLOWED`（`Allow: GET, POST`）。

### 3. 运营「到账登记」页面设计（`web/features/ops-deposits.js` + `web/app.js`）

- 在 `web/app.js` 中替换 `pages['ops-deposits']`（移除 `pending: true`，加入 `refresh` 按钮白名单，保留运营端不挂载 AI 助手边界）。
- `showOpsDeposits(data, requestOptions)`：
  - 请求 `GET /api/deposits` 读取已登记记录与 `writable`（`!readOnly`）；请求失败交由 `app.js` 展示统一错误态与「重新加载」按钮。
  - **区域 1（买家账户余额概览）**：复用 `showBalance`，展示当前课堂买家（单买家时默认显示，多买家时按选中企业展示）的总余额、冻结金额与可用余额，并附快捷链接「查看企业账户明细」（`/?page=ops-accounts`）。
  - **区域 2（已登记到账列表）**：复用 `searchableList`（支持按付款单号或买家名称搜索），列包括：`付款单号`（`code-column`）、`买家企业`、`实际到账金额（元）`（右对齐 `amount: true`）、`经办人`、`登记时间`。
  - **工具栏 `+ 登记到账` 按钮与原生 `<dialog>` 弹窗**（仅 `writable === true` 显示；只读模式隐藏并提示只读）：
    - 买家企业下拉（仅列出 `status === 'APPROVED'` 且存在 `status === 'ACTIVE'` 账户的买家，展示当前可用余额）；
    - 付款单号输入框（`name="paymentNo"`，placeholder 如 `例如 PAY-20261226-001`）；
    - 实际到账金额（元）输入框（`name="amountYuan"`，`inputMode="decimal"`，采用 `BigInt` 十进制字符串精确转整数分，杜绝浮点误差）；
    - 弹窗提交防重：
      - HTTP 201（首次登记）→ 关闭弹窗，重新读取 `/api/bootstrap` 与 `/api/deposits` 刷新页面余额与列表，顶部状态栏显示绿色成功提示；
      - HTTP 200（`duplicate: true`，同付款单重复登记）→ 关闭弹窗并刷新列表，状态栏清晰提示「付款单 `PAY-...` 已登记过，账户余额未重复增加。」；
      - HTTP 400 / 409 / 网络异常 → 保留弹窗输入与红色错误信息，便于运营更正重试。

## Risks / Trade-offs

- **[运营 `catalogWritable` 语义区分]** → 既有 `/api/bootstrap` 对 `ops` 角色返回 `catalogWritable: false`（表示运营不能编辑地点目录），因此到账写入权限由 `GET /api/deposits` 显式返回 `writable: !settings.readOnly`，避免误把运营当成只读实例。
- **[金额安全整数精度]** → 前后端均以字符串十进制转整数分（`BigInt` 辅助）并校验上限与总余额相加不超 `Number.MAX_SAFE_INTEGER`，避免大额转账出现精度丢失。
- **[既有测试留白断言]** → `tests/server.test.js` 原先断言 `/features/ops-deposits.js` 与 `POST /api/deposits` 返回 404，集成阶段仅替换这两处留白断言，保留 `seller-orders`、`ops-ledger`、`/api/orders`、`/api/ledger` 的 404 断言不变。
