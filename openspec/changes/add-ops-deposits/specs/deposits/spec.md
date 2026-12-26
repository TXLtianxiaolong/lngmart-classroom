# Spec Delta

## Purpose

规范平台运营为买家企业登记打款到账的业务行为，覆盖权限与只读控制、企业与账户前置状态校验、付款单号幂等防重与冲突拦截、账户余额与资金流水的原子事务写入、v5 无损迁移及运营与买家余额一致展示。

## ADDED Requirements

### Requirement: 运营登记买家到账与事务一致性

服务端 SHALL 提供 `POST /api/deposits`，仅允许已认证且处于可写实例中的运营身份为已审核通过（`APPROVED`）且资金账户正常（`ACTIVE`）的买家企业登记实际到账金额。金额 MUST 使用正安全整数分（`amountFen`）且入账后不溢出安全整数范围。首次登记成功后 MUST 在同一 SQLite 事务内写入到账记录、增加 `accounts.total_fen`（保持 `reserved_fen` 不变使可用余额同步增加）并写入一条对应 `DEPOSIT` 流水记录。

#### Scenario: 运营登记到账后运营与买家余额实时一致

- **WHEN** 运营以 `Bearer classroom-ops` 提交买家 `buyer-01`、付款单号 `PAY-20261226-001` 与到账金额 `10000000` 分（100,000.00 元）
- **THEN** 服务端返回 HTTP 201 及包含稳定 `id`、付款单号、到账金额、入账时间与最新账户余额快照（总余额 `10000000`、冻结 `0`、可用 `10000000`）的结果
- **AND** 运营查询 `GET /api/bootstrap`（企业账户）与买家查询 `GET /api/bootstrap`（买家资料）看到的 `totalFen`、`reservedFen`、`availableFen` 完全一致，重启服务后余额与到账记录均保持不变

#### Scenario: 拒绝非运营角色、未认证、只读实例与非法前置状态

- **WHEN** 未提供有效课堂凭证请求 `POST /api/deposits`
- **THEN** 服务端返回 HTTP 401 与 `UNAUTHORIZED`
- **WHEN** 买家或卖家身份请求 `POST /api/deposits`
- **THEN** 服务端返回 HTTP 403 与 `FORBIDDEN`，账户余额不变
- **WHEN** 服务以只读模式（`CLASSROOM_READ_ONLY=1`）运行且运营请求 `POST /api/deposits`
- **THEN** 服务端返回 HTTP 403 与 `READ_ONLY`，账户余额不变
- **WHEN** 运营提交不存在的买家返回 404，提交未审核通过的买家或无正常资金账户的买家返回 409，提交空白/非法付款单号或非正整数分/超限金额返回 400
- **THEN** 请求被拒绝且账户余额与流水不发生任何变更

### Requirement: 付款单号幂等防重与冲突保护

服务端 MUST 以标准化后的付款单号（`paymentNo`）作为唯一入账依据。同一付款单号携带相同买家与相同金额重复提交时，服务端 MUST 不重复增加余额、不新增流水并返回原有到账记录；同一付款单号携带不同买家或不同金额提交时，服务端 MUST 返回 HTTP 409 冲突错误并保持账户余额不变。

#### Scenario: 同一付款单重复提交账户只增加一次

- **WHEN** 运营使用 `PAY-20261226-001` 为 `buyer-01` 成功登记 `10000000` 分后，再次提交相同的 `buyerId`、`paymentNo` 与 `amountFen`
- **THEN** 服务端返回 HTTP 200、`duplicate: true` 与原有到账记录，企业总余额与可用余额仍为 `10000000` 分（不变成 `20000000` 分），且 `ledger_entries` 中仍只有 1 条该付款单号的 `DEPOSIT` 流水

#### Scenario: 同一付款单号用于不同企业或不同金额时拒绝冲突

- **WHEN** 运营使用已登记的 `PAY-20261226-001` 但提交不同金额（如 `5000000` 分）或不同买家企业
- **THEN** 服务端返回 HTTP 409 与 `CONFLICT` 错误提示，原到账记录、账户余额与流水保持不变

### Requirement: 运营查询已登记到账列表

服务端 SHALL 提供 `GET /api/deposits`，仅允许运营身份查询已登记的到账记录列表（按入账时间倒序），返回付款单号、买家名称、到账金额（分）、经办身份与入账时间。非运营身份 MUST 被拒绝。

#### Scenario: 运营查询与非运营拦截

- **WHEN** 运营请求 `GET /api/deposits`
- **THEN** 返回 HTTP 200 与已登记到账数组（按入账时间倒序），刷新页面后仍可读回全部历史记录
- **WHEN** 买家或卖家请求 `GET /api/deposits`
- **THEN** 返回 HTTP 403 与 `FORBIDDEN`；非 `GET`/`POST` 方法返回 HTTP 405 与 `Allow: GET, POST`

### Requirement: 到账与流水表无损迁移

课堂 SQLite 数据库 SHALL 通过 v5 迁移创建 `deposits` 与 `ledger_entries` 表及唯一索引，兼容全新空库初始化与已有 v4 课堂库升级，并 MUST 保留既有基础资料、报价记录与账户余额。

#### Scenario: v4 已有课堂库升级到 v5

- **WHEN** 使用包含已有报价与账户余额的 v4 课堂数据库启动服务
- **THEN** 数据库无损升级到 v5 并创建 `deposits` 与 `ledger_entries` 表，原有报价、地点、合同与余额均保持不变

### Requirement: 运营到账登记页面体验

运营后台 `/?page=ops-deposits` SHALL 复用共享设计变量与同源接口，展示买家账户余额概览与可搜索的已登记到账列表，并在可写模式下通过工具栏 `+ 登记到账` 模态弹窗完成核对入账（只读模式隐藏写入入口），同时保持运营后台不挂载 AI 悬浮助手。页面 MUST 在桌面与 390px 窄屏宽度下均可正常操作并具备加载、空态、错误与重试状态。

#### Scenario: 运营在后台弹窗登记到账、处理重复提示并核对余额

- **WHEN** 运营打开 `/?page=ops-deposits`，点击 `+ 登记到账` 弹窗选择买家企业、填写付款单号与实收金额（元，最多两位小数）并提交
- **THEN** 提交中按钮防重，成功后关闭弹窗、刷新到账列表与余额概览并给出明确成功反馈；刷新浏览器后记录与余额保持不变
- **WHEN** 运营用相同付款单号再次提交相同金额
- **THEN** 页面明确提示该付款单已登记且余额未重复增加；当网络或接口失败时保留重试能力且在 390px 窄屏无横向溢出
