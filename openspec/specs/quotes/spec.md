# quotes Specification

## Purpose

规范 LNG 配送报价的发布、替代、作废、查询与展示行为，覆盖卖家按启用货源地发布出厂价与有效期、同货源重发覆盖与提交防重、货源停用永久作废旧价、买家按可用收货站查看有效报价及到站价，以及全链路的身份权限、记录归属、状态过滤和失败恢复。

## Requirements

### Requirement: 卖家发布报价

服务端 SHALL 提供 `POST /api/quotes`，仅允许已认证且处于可写实例中的卖家身份在存在生效购销合同时为归属本方的已启用货源地发布报价。出厂价 MUST 使用正安全整数分（`exFactoryFenPerTon`），有效期截止时间 MUST 为合法 ISO 8601 时间戳、晚于服务端当前时间且不晚于该卖家最新生效合同的北京时间到期日终（`23:59:59.999+08:00`）。同一货源地发布新报价时，服务端 MUST 在同一事务内将本方该货源地原有的 `ACTIVE` 报价置为 `SUPERSEDED`（已替代）。服务端 SHALL 支持 `Idempotency-Key` 请求头防止同一发布提交重复写入。

#### Scenario: 卖家为已启用货源地发布有效报价

- **WHEN** 卖家以 `Bearer classroom-seller` 提交归属本方的已启用货源地（如 `source-01`）、正整数分出厂价（如 `480000`，即 4,800.00 元/吨）及合法未来有效期
- **THEN** 服务端返回 HTTP 201 及包含稳定 `id`、编码 `code`、`exFactoryFenPerTon`、`validUntil`、`createdAt` 与 `status: "ACTIVE"` 的报价记录
- **AND** 该报价持久化保存在 SQLite 中，刷新页面或重启服务后仍可读回

#### Scenario: 同货源重发自动替代旧有效价且幂等键防重

- **WHEN** 卖家对 `source-01` 先发布 400,000 分/吨报价，再发布 480,000 分/吨新报价
- **THEN** 旧报价在同一事务内转为 `SUPERSEDED`（已替代），买家查 `address-01` 仅见 480,000 分/吨新报价，不再见到 400,000 分/吨旧价
- **WHEN** 卖家携相同 `Idempotency-Key` 与相同内容重复提交 `POST /api/quotes`
- **THEN** 服务端返回原有报价记录，不创建重复记录；若相同 `Idempotency-Key` 携不同报价内容提交，返回 HTTP 409 与 `CONFLICT`

#### Scenario: 拒绝停用货源地、无生效合同、超合同有效期、越权归属与非法参数

- **WHEN** 卖家提交已停用货源地（如 `source-08`）或当前卖家无生效购销合同
- **THEN** 服务端返回 HTTP 409 与结构化错误，不写入数据库
- **WHEN** 卖家提交不存在或不属于当前卖家的货源地
- **THEN** 服务端返回 HTTP 404 与结构化错误，不写入数据库
- **WHEN** 卖家提交非正整数分出厂价、超范围金额、缺失字段、早于等于当前时间的有效期，或晚于生效合同北京时间到期日终的有效期
- **THEN** 服务端返回 HTTP 400 与结构化错误，不写入数据库

#### Scenario: 拒绝非卖家身份、未认证与只读实例

- **WHEN** 未提供有效课堂凭证请求 `POST /api/quotes`
- **THEN** 服务端返回 HTTP 401 与 `UNAUTHORIZED`
- **WHEN** 买家或运营身份请求 `POST /api/quotes`
- **THEN** 服务端返回 HTTP 403 与 `FORBIDDEN`，不写入数据库
- **WHEN** 服务以只读模式（`CLASSROOM_READ_ONLY=1`）运行且卖家提交发价请求
- **THEN** 服务端返回 HTTP 403 与 `READ_ONLY`，不写入数据库

### Requirement: 货源停用永久作废关联报价

卖家通过 `PUT /api/source-sites/{id}` 停用货源地时，服务端 MUST 在同一事务内将该货源地下所有 `ACTIVE` 报价永久标记为 `REVOKED`（已作废）。重新启用货源地后，已作废的旧报价 MUST 保持 `REVOKED` 而不自动恢复生效。

#### Scenario: 货源停用再启用后旧报价不复活

- **WHEN** 卖家为 `source-01` 发布有效报价后，将 `source-01` 停用再重新启用
- **THEN** 停用时该报价状态变为 `REVOKED`；重新启用后该报价仍为 `REVOKED`，买家查询 `address-01` 不再见到该旧报价，卖家须重新发布新报价方能生效

### Requirement: 卖家查看本方已发布报价

服务端 SHALL 在 `GET /api/quotes` 下为卖家身份返回归属当前卖家的全部已发布报价（按发布时间倒序），并按持久化作废状态、货源状态、当前时间与可用启用线路数计算展示状态（`ACTIVE` 有效中、`UNROUTABLE` 不可配送、`EXPIRED` 已过期、`SUPERSEDED` 已替代、`REVOKED` 已作废、`SOURCE_DISABLED` 货源已停用）。当某条未作废、未过期的报价没有可用启用线路（含线路全停用或合同失效）时，状态 MUST 显示为 `UNROUTABLE` 而非 `ACTIVE`。响应 MUST 不包含任何买家收货地名称、编码、ID、详细地址、坐标或直线距离。

#### Scenario: 卖家查询已发布报价及状态变化

- **WHEN** 卖家请求 `GET /api/quotes`
- **THEN** 返回 HTTP 200 与本方报价数组，包含报价编码、货源地名称与状态、出厂价（整数分/吨）、有效期、发布时间、实时计算状态及当前可用启用线路数
- **AND** 若某条报价被同货源新报价替代则显示 `SUPERSEDED`，因货源停用被作废则显示 `REVOKED`，超过 `validUntil` 则显示 `EXPIRED`，无可用启用线路或合同失效则显示 `UNROUTABLE`
- **AND** 响应中不出现任何买家收货站明细字段

#### Scenario: 运营身份无权访问报价接口

- **WHEN** 运营身份请求 `GET /api/quotes`
- **THEN** 服务端返回 HTTP 403 与 `FORBIDDEN`

### Requirement: 买家按收货站查价与到站价计算

服务端 SHALL 在 `GET /api/quotes?deliveryAddressId=<id>` 下为买家身份返回可配送至所选可用收货站的有效报价。服务端 MUST 校验收货地归属当前买家且状态为 `APPROVED`，并仅返回同时满足报价自身状态为 `ACTIVE`、合同生效、货源已启用、直达所选收货地的线路已启用且报价未过期的记录。到站价 MUST 在服务端按整数分计算为 `deliveredFenPerTon = exFactoryFenPerTon + freightFenPerTon`。

#### Scenario: 买家查询有效报价并核对三项价格

- **WHEN** 卖家已为 `source-01` 发布出厂价 480,000 分/吨（4,800.00 元/吨）的有效报价，买家以 `deliveryAddressId=address-01` 查询（`route-01` 运费 20,000 分/吨）
- **THEN** 服务端返回 HTTP 200，列表包含该报价，其中 `exFactoryFenPerTon` 为 `480000`、`freightFenPerTon` 为 `20000`、`deliveredFenPerTon` 为 `500000`（5,000.00 元/吨）
- **AND** 有效期内刷新页面仍可读回相同结果

#### Scenario: 切换收货站及过滤不可选报价

- **WHEN** 买家将收货站从 `address-01` 切换为 `address-02`
- **THEN** 仅返回通往 `address-02` 且线路启用的有效报价，`source-01` 的报价因无通往 `address-02` 的启用线路而不再出现
- **WHEN** 某条报价已被新报价替代、因货源停用作废、对应线路被停用、报价超过有效期，或买家与卖家的合同过期/失效
- **THEN** 买家查价结果 MUST 排除该条报价

#### Scenario: 拒绝缺失或越权的收货站查询

- **WHEN** 买家请求 `GET /api/quotes` 未提供 `deliveryAddressId`
- **THEN** 服务端返回 HTTP 400 与 `INVALID_INPUT`
- **WHEN** 买家传入不属于本企业或未处于 `APPROVED` 状态的 `deliveryAddressId`
- **THEN** 服务端返回 HTTP 404 与 `NOT_FOUND`

### Requirement: 报价表无损迁移

课堂 SQLite 数据库 SHALL 通过版本迁移创建 `quotes` 表，确保新库初始化与已存在的 v3 课堂库升级均正常可用。升级过程 MUST 保留既有的企业、合同、货源地、收货地、线路与账户余额数据。

#### Scenario: v3 已有课堂库升级到 v4

- **WHEN** 使用包含自定义地点与非零余额的 v3 课堂数据库启动服务
- **THEN** 数据库无损升级到 v4 并创建 `quotes` 表，原有余额与基础资料保持不变，并可立即发布与查询报价

### Requirement: 卖家发价与买家查价页面体验

卖家后台 `/?page=seller-quotes` 与买家 H5 `/buyer/?page=quotes` SHALL 复用共享设计变量与同源接口，提供加载、空数据、错误与重试状态，并在桌面与 390px 窄屏宽度下均可正常操作且键盘焦点可见。

#### Scenario: 卖家在后台发价并刷新验证

- **WHEN** 卖家打开 `/?page=seller-quotes`，选择启用货源地、填写出厂价（元/吨）和有效期并提交
- **THEN** 提交过程携带稳定 `Idempotency-Key` 防重并禁用按钮，成功后刷新已发布报价列表显示新报价（同货源旧价显示「已替代」）；刷新浏览器后列表仍能读回
- **AND** 停用货源地不会出现在发价下拉选项中；无可用启用线路的报价在列表中显示「不可配送」；只读模式下不展示或禁用发价提交

#### Scenario: 买家在 H5 切换收货站查看报价与空态恢复

- **WHEN** 买家打开 `/buyer/?page=quotes` 选择不同收货站
- **THEN** 页面清晰展示出厂价（元/吨）、运费（元/吨）、到站价（元/吨）与有效期；若当前站无可用报价，显示引导切换站点或等待发价的空态提示
- **AND** 若请求失败，隐藏旧数据并展示重试按钮，点击重试后恢复展示最新报价；在 390px 窄屏下底部导航不遮挡报价内容
