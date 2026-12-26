# Design

## Context

需求基线见 `docs/requirements.md` v0.3，数据从 `server/schema.sql`（v3）与 `server/seed.json` 起。后台与买家 H5 由同一个 Node 24 服务提供，前端使用 ES modules 与同源请求，后端使用 `node:sqlite` 的同步 API。所有金额以整数分、重量以整数千克存储，时间以服务端 ISO 字符串落库。

## Goals / Non-Goals

- 目标：按需求文档实现完整交易闭环与运营兜底；后端按领域模块拆分；前端做到产品化（信息层级、空态、失败重试、提交中禁用、响应式、可访问）。
- 非目标：真实支付/发票、合同维护、GPS 自动采集、按车次分批结算、PDF 附件、除兜底外的争议仲裁。

## Backend Architecture

### 模块拆分

| 路径                                         | 职责                                                                                                                                                                                              |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `server/errors.js`                           | `HttpError` 与常用错误构造，统一错误码                                                                                                                                                            |
| `server/validation.js`                       | 金额/吨位十进制解析、文本校验、时间解析与格式化、安全金额计算                                                                                                                                     |
| `server/migrations/004-trading-workflow.sql` | 交易相关表与索引                                                                                                                                                                                  |
| `server/migrations/004-trading-workflow.js`  | 执行迁移 SQL                                                                                                                                                                                      |
| `server/database.js`                         | 注册 schema v4 与迁移                                                                                                                                                                             |
| `server/trading/db.js`                       | 事务包装、NOW 注入、订单号生成                                                                                                                                                                    |
| `server/trading/quotes.js`                   | 发布/修改/覆盖报价、卖家列表与修改记录、买家按提货方式查价                                                                                                                                        |
| `server/trading/deposits.js`                 | 到账登记幂等、冲突、冲正与流水                                                                                                                                                                    |
| `server/trading/orders.js`                   | 创建订单（幂等、价格确认、冻结、占用）、查询、接单、开始履约、提交交割、买家确认/退回、最终确认、运营关闭/代确认、超时关闭                                                                        |
| `server/trading/trips.js`                    | 车次增删改、报备核验、装货/铅封/在途/验封/卸货、凭证查重、车次视图                                                                                                                                |
| `server/trading/settlement.js`               | 结算量、结算金额、差异率与超差判定、交割版本快照                                                                                                                                                  |
| `server/trading/attachments.js`              | 图片校验与落盘、鉴权读取、用途校验                                                                                                                                                                |
| `server/trading/views.js`                    | 订单详情（按角色裁剪）、列表、运营对账摘要、流水与到账视图                                                                                                                                        |
| `server/trading/ledger.js`                   | 运营流水查询、对账摘要列表、运营兜底动作                                                                                                                                                          |
| `server/trading/router.js`                   | 交易 HTTP 路由分发、JSON/二进制正文读取、错误映射                                                                                                                                                 |
| `server/index.js`                            | 保留 `/api/setup`、目录写入、`/api/bootstrap`、`/api/geocode`、静态清单；交易路由接入；读取 `CLASSROOM_ACCEPT_TIMEOUT_MINUTES`、`CLASSROOM_UPLOAD_DIR`、`createClassroomServer({ now })` 便于测试 |

所有写操作使用 `BEGIN IMMEDIATE` 事务，失败回滚。`readOnly` 实例拒绝一切非 GET 交易请求与超时关闭落库；GET 查询不落库。

### 数据库表（v4）

- `quotes`：`id, quote_no UNIQUE, seller_id, source_site_id, ex_factory_fen_per_ton, available_kg, occupied_kg, sold_kg, valid_until, status('ACTIVE','SUPERSEDED'), created_by, created_at, updated_at`；约束 `occupied_kg + sold_kg <= available_kg`。查询时 `valid_until <= now` 视为「已过期」。发布新报价时同货源地旧 `ACTIVE` 置为 `SUPERSEDED`。
- `quote_revisions`：`id, quote_id, before_json, after_json, changed_by, changed_at`。
- `deposits`：`id, payment_no, buyer_id, amount_fen, status('VALID','REVERSED'), registered_by, registered_at, reversed_at, reversed_by, reverse_reason`；部分唯一索引 `UNIQUE(payment_no) WHERE status='VALID'`。
- `ledger_entries`：`id, entry_no UNIQUE, type('DEPOSIT','REVERSAL','FREEZE','CHARGE','UNFREEZE'), buyer_id, account_id, reference(付款单号或订单号), amount_fen, total_delta_fen, reserved_delta_fen, reason, operator_id, operator_role, note, created_at`。
- `orders`：`id, order_no UNIQUE, buyer_id, seller_id, contract_id, settlement_basis, quote_id, pickup_type('DELIVERY','SELF_PICKUP'), source_site_id, delivery_address_id, delivery_name, delivery_address, delivery_region, ex_factory_fen_per_ton, freight_fen_per_ton, arrival_fen_per_ton, unit_price_fen_per_ton, purchase_kg, estimated_fen, required_time, status, return_used, latest_version, buyer_confirmed_version, accepted_at, started_at, submitted_at, buyer_confirmed_at, completed_at, completed_by_role, completed_by_id, complete_reason, closed_at, close_reason('ACCEPT_TIMEOUT','OPS_CLOSE'), close_reason_text, closed_by, created_at, accept_deadline_at, updated_at`。状态：`PENDING_ACCEPT, ACCEPTED, IN_DELIVERY, PENDING_BUYER_CONFIRM, PENDING_SELLER_CONFIRM, COMPLETED, CLOSED`。
- `idempotency_keys`：`buyer_id, request_key, request_json, order_id, created_at`，主键 `(buyer_id, request_key)`。仅成功下单写入。
- `trips`：`id, order_id, seq, plate_no, driver_name, driver_phone, report_status('PENDING_VERIFY','VERIFIED','REJECTED'), reject_reason, reported_by, reported_at, verified_by, verified_at, report_updated_at, loaded_weight_kg, loaded_at, seal_no, seal_photo_id, seal_at, arrived_at, seal_check_result('NORMAL','ABNORMAL'), seal_check_note, seal_checked_at, unloaded_weight_kg, unloaded_at, created_at, updated_at`；`UNIQUE(order_id, seq)`。
- `trip_report_history`：`id, trip_id, action('CREATE','UPDATE','SUBMIT','VERIFY','REJECT','RESUBMIT'), before_json, after_json, reason, operator_id, operator_role, created_at`。
- `tickets`：`id, order_id, trip_id, type('LOAD','UNLOAD'), ticket_no, ticket_no_normalized, description, created_by, created_at`；`UNIQUE(order_id, type, ticket_no_normalized)`。
- `attachments`：`id, order_id, trip_id, purpose('SEAL','UNSEAL_EXCEPTION','LOAD_TICKET','UNLOAD_TICKET'), mime, size_bytes, storage_key, uploaded_by, created_at`。
- `ticket_photos`：`ticket_id, attachment_id`，主键 `(ticket_id, attachment_id)`。
- `trip_seal_check_photos`：`trip_id, attachment_id`，主键 `(trip_id, attachment_id)`。
- `transit_events`：`id, trip_id, type('DEPART','TRANSIT','ARRIVE'), location, note, created_at`。
- `delivery_versions`：`id, order_id, version, loaded_total_kg, unloaded_total_kg, settlement_kg, settlement_fen, trip_diff_rates_json, order_diff_rate, over_tolerance, diff_note, has_seal_issue, snapshot_json, submitted_by, submitted_at`；`UNIQUE(order_id, version)`。
- `return_records`：`id, order_id UNIQUE, reason, version_number, snapshot_json, operator_id, created_at`。
- `order_events`：`id, order_id, type, actor_id, actor_role, detail, created_at`。

## HTTP API Contract

鉴权：`Authorization: Bearer classroom-<role>`。除特别说明外，成功返回 JSON；失败返回 `{ "error": { "code", "message", "details"? } }`。错误码：`INVALID_INPUT` 400、`UNAUTHORIZED` 401、`FORBIDDEN` 403、`READ_ONLY` 403、`NOT_FOUND` 404、`CONFLICT` / `STATE_CONFLICT` / `STALE_VERSION` / `PRICE_CHANGED` / `INSUFFICIENT_BALANCE` / `INSUFFICIENT_SUPPLY` / `ACK_REQUIRED` / `RETURN_USED` / `DUPLICATE_TICKET` 409、`PAYLOAD_TOO_LARGE` 413、`UNSUPPORTED_MEDIA_TYPE` 415。输入金额/吨位使用十进制字符串（元最多 2 位小数、吨最多 3 位小数），服务端严格解析为分/千克。

### 报价

- `GET /api/quotes`（卖家）：本人全部报价，倒序；每项含 `id, quoteNo, sellerId, sourceSiteId, sourceSiteName, sourceSiteAddress, exFactoryFenPerTon, availableKg, occupiedKg, soldKg, remainingKg, validUntil, status('ACTIVE'|'EXPIRED'|'SUPERSEDED'), createdAt, updatedAt, revisions`。
- `POST /api/quotes`（卖家）：`{sourceSiteId, exFactoryYuanPerTon, validUntil, availableTons}`。校验货源归属与启用、价格>0、吨数>0、有效期晚于当前；同货源地旧有效报价置为 `SUPERSEDED`。返回 201 报价视图。
- `PATCH /api/quotes/:id`（卖家）：`{exFactoryYuanPerTon, validUntil, availableTons}`，仅 `ACTIVE` 且未过期；新有效期晚于当前、新可供 ≥ 占用中+已成交；写 1 条修改记录。返回报价视图（含 `revisions`）。
- `GET /api/quotes?pickupType=DELIVERY&deliveryAddressId=...`（买家）或 `pickupType=SELF_PICKUP`：返回 `{pickupType, deliveryAddressId, quotes:[...]}`，仅包含 5.2 全部条件满足的报价；每项含 `id, quoteNo, sourceSiteId, sourceSiteName, sourceSiteAddress, sellerId, sellerName, exFactoryFenPerTon, freightFenPerTon, arrivalFenPerTon, unitPriceFenPerTon, validUntil, availableKg, occupiedKg, soldKg, remainingKg, pickupType`。自提时 `freightFenPerTon=0, arrivalFenPerTon=null`。合同未约定计量方式或自提遇按卸合同：不返回该报价。

### 到账与流水

- `GET /api/deposits`（运营）：`{records:[{id,paymentNo,buyerId,buyerName,amountFen,status,registeredBy,registeredAt,reversedAt,reversedBy,reverseReason}], accounts:[{id,buyerId,buyerName,status,totalFen,reservedFen,availableFen}]}`。
- `POST /api/deposits`（运营）：`{buyerId, paymentNo, amountYuan}`。同号同内容有效记录返回 200 原记录（`duplicate:true`）；同号不同内容 409 并提示先冲正；无有效记录（含仅有已冲正历史）新建，201。同事务写有效到账、账户总余额增加、`DEPOSIT` 流水。
- `POST /api/deposits/:id/reverse`（运营）：`{reason}`。仅有效记录、全额冲正；校验 `0 <= reserved_fen <= total_fen - amount_fen`；同事务置原记录 `REVERSED`、账户总余额减少、写 `REVERSAL` 流水（`reference=paymentNo, amount_fen=原到账金额`）。返回更新后记录与账户。
- `GET /api/ledger`（运营）：查询参数 `type, paymentNo, orderNo, buyerId`；返回 `{entries:[...], deposits:[...]}`。entry 含 `id, entryNo, type, buyerId, buyerName, reference, amountFen, totalDeltaFen, reservedDeltaFen, reason, note, operatorId, operatorRole, createdAt, orderNo?, orderStatus?`；付款单号查询时同时返回匹配的到账记录（含状态、冲正信息）。

### 订单与履约

- `POST /api/orders`（买家）：`{requestKey, quoteId, pickupType, deliveryAddressId?, purchaseTons, requiredTime, confirmedAmountYuan}`。`requiredTime` 接受带时区 ISO 或 `YYYY-MM-DDTHH:mm`（按北京时间 +08:00 解析）；要求 `now < requiredTime <= validUntil`。校验顺序：幂等 → 资质/归属/5.2 → 时间 → 输入 → 价格确认 → 可供量 → 余额 → 生成订单/冻结/占用/流水/幂等。新订单 201，幂等重放 200（`duplicate:true`），同号不同内容 409。价格不符 409 `PRICE_CHANGED` 并带 `details` 最新价格。余额不足 409 `INSUFFICIENT_BALANCE`，`details:{requiredFen, availableFen, shortfallFen}`。返回 `{order, account?}`（买家返回 account 三值）。
- `GET /api/orders/by-request/:requestKey`（买家）：返回原下单结果 `{order, account}`；无记录 404。
- `GET /api/orders`（买家/卖家）：先按服务端时间关闭超时「待接单」订单（非只读）；返回 `{orders:[列表项]}`，买家仅本人、卖家仅本卖家。
- `GET /api/orders/:orderNo`（买家/卖家）：本人订单详情；买家含 `account`；卖家不含买家余额、不含坐标与其他收货地。
- `POST /api/orders/:orderNo/accept`（卖家）：仅 `PENDING_ACCEPT` 且 `now <= accept_deadline_at`；超时先关闭再拒绝。
- `POST /api/orders/:orderNo/start`（卖家）：`ACCEPTED -> IN_DELIVERY`。
- 车次（`/api/orders/:orderNo/trips`，订单须 `IN_DELIVERY`）：
  - `POST`：配送由卖家、自提由买家创建；`{plateNo, driverName, driverPhone}`；配送直接 `VERIFIED`，自提 `PENDING_VERIFY`；`seq` 自增，最多 20 车。
  - `PATCH /:tripId`：配送卖家、自提买家修改报备。未装货可改三项（自提改后回到 `PENDING_VERIFY` 并留痕）；已装货仅可改手机号，改车牌/司机 409。卖家不能改自提报备。
  - `DELETE /:tripId`：配送卖家；自提未装货由买家、已装货由卖家删除。
  - `POST /:tripId/verify`（卖家，仅自提）：`{approved, reason?}` → `VERIFIED` 或 `REJECTED`（驳回必填 1–200 字原因）。
  - `PUT /:tripId/load`（卖家）：`{weightTons, tickets:[{ticketNo, description, photoIds?:[]}]}`；报备须已生效；凭证至少 1 条；同订单同类型规范化编号唯一，冲突 409 `DUPLICATE_TICKET`（`details:{tripSeq}`）；已加铅封后拒绝修改装货。同订单同类型编号在其它未关闭订单出现时返回 `notice`（仅提示）。
  - `PUT /:tripId/seal`（卖家）：`{sealNo, photoAttachmentId}`；需装货完成；照片须为本单本车次 `SEAL` 用途；写入一次。
  - `POST /:tripId/transit`（卖家，仅配送）：`{type:'DEPART'|'TRANSIT'|'ARRIVE', location, note?}`；需已加铅封；`TRANSIT`/`ARRIVE` 前须有 `DEPART`；`ARRIVE` 仅 1 次且之后拒绝追加。
  - `PUT /:tripId/seal-check`（卖家，仅配送）：`{result:'NORMAL'|'ABNORMAL', note?, photoIds?:[]}`；需已到达；异常需 1–3 张 `UNSEAL_EXCEPTION` 照片与 1–300 字说明；正常不得填说明。
  - `PUT /:tripId/unload`（卖家，仅配送）：`{weightTons, tickets:[...]}`；需已到达且已验封；替换卸货重量与卸货凭证。
- `POST /api/orders/:orderNo/submit`（卖家）：`{diffNote?}`。校验车次完整、凭证无重复、装货/卸货/结算量均不超过采购吨数；配送计算车次与整单差异率（`abs(差)*1000 > 装货*5` 为超差），超差必填 `diffNote`（1–500 字）；生成新版本 `delivery_versions` 并置 `PENDING_BUYER_CONFIRM`。
- `POST /api/orders/:orderNo/buyer-confirm`（买家）：`{version, acknowledged}`；版本不等于 `latest_version` 返回 409 `STALE_VERSION`；存在超差或铅封异常且未勾选 409 `ACK_REQUIRED`；置 `PENDING_SELLER_CONFIRM` 并记录 `buyer_confirmed_version`。
- `POST /api/orders/:orderNo/buyer-return`（买家）：`{version, reason}`；版本校验同上；`return_used=1` 时 409 `RETURN_USED`；退回 `IN_DELIVERY`，写退回记录（含版本汇总快照）。
- `POST /api/orders/:orderNo/final-confirm`（卖家）：仅 `PENDING_SELLER_CONFIRM`（已完成幂等返回）；按版本结算金额扣款、解冻本单预计货款、写 `CHARGE` 流水、结清报价占用/成交、置 `COMPLETED`。
- 附件：
  - `POST /api/orders/:orderNo/attachments`（卖家）：原始二进制正文，头部 `x-purpose`、`x-trip-id`；仅 JPEG/PNG/WebP（按魔数识别）、≤ 5 MB；按状态校验用途时机；返回 201 `{id, purpose, mime, sizeBytes, url}`，文件存 `CLASSROOM_UPLOAD_DIR || data/uploads`，文件名服务端生成。
  - `GET /api/attachments/:id`（本单买家/卖家）：返回二进制，带正确 `Content-Type`；运营、其他用户 404；不泄露路径。

### 运营对账与兜底

- `GET /api/ops/orders`（运营）：先关闭超时订单（非只读）；返回 `{orders:[摘要]}`，支持 `status, pickupType` 过滤参数。
- `GET /api/ops/orders/:orderNo`（运营）：`{order: 摘要, account, entries}`；摘要含订单号、买家、卖家、提货方式、状态、采购吨数、订单单价、预计货款、最新版本号、汇总装卸量、结算量、结算金额、差异率/超差/差异说明、铅封异常标记、各节点时间、退回记录摘要、关闭/代确认原因与版本；不含收货地址、车牌/司机/手机号、照片、逐条凭证。
- `POST /api/ops/orders/:orderNo/close`（运营）：`{reason}`；允许 `PENDING_ACCEPT/ACCEPTED/IN_DELIVERY/PENDING_BUYER_CONFIRM`；`PENDING_SELLER_CONFIRM` 拒绝并提示代最终确认；解冻、释放占用、写 `UNFREEZE` 流水、置 `CLOSED`（`OPS_CLOSE`）；已关闭再次调用幂等返回。
- `POST /api/ops/orders/:orderNo/proxy-confirm`（运营）：`{reason}`；仅 `PENDING_SELLER_CONFIRM`，按版本结算金额扣款并解冻，写 `CHARGE` 流水（说明注明运营代最终确认与原因），置 `COMPLETED`；已完成幂等返回。

### 订单详情视图（`GET /api/orders/:orderNo`）

`{order: {...}}`，`order` 含：基础与价格快照、状态与节点时间、`acceptDeadlineAt`、`returnUsed`、`latestVersion`、`buyerConfirmedVersion`、`closeReason/closeReasonText`、`completeReason`、`deliveryAddress`（仅配送，含名称/详细地址/区域）、`sourceSite`（名称/地址）、`trips`（`id, seq, plateNo, driverName, driverPhone, reportStatus, rejectReason, reportedAt, verifiedAt, loadedWeightKg, loadedAt, sealNo, sealPhoto, sealAt, arrivedAt, sealCheckResult, sealCheckNote, sealCheckPhotos, unloadedWeightKg, unloadedAt, loadTickets, unloadTickets, transitEvents, history`）、`latestVersionDetail`、`returnRecord`、`timeline`。

## Frontend Architecture

### 共享层

- `web/trading-common.js`：`formatYuan/fenToYuan`、`formatTons/kgToTons`、`parseMoneyInput`、`parseTonsInput`、`formatDateTime`（Asia/Shanghai `YYYY-MM-DD HH:mm`）、`toDateTimeLocalValue`、状态/提货方式/凭证类型标签、`tradeApi(role, path, options)`（Bearer 头、JSON、错误对象、AbortSignal）、`loadAuthorizedImage(url, role, signal)`（fetch blob → objectURL，失败可重试）。
- `web/trading.css`：后台与买家共用的交易组件样式（统计条、卡片、表单栅格、状态徽标、时间线、车次卡片、图片网格、提示条、弹确认框、移动端适配），基于 `design/tokens.json` 变量。
- `web/features/trading-ui.js`：后台通用组件（`card`, `sectionHeader`, `statusBadge`, `timeline`, `confirmAction`, `notice`, `authImage`, `field`, `buttonBusy` 等）。
- `web/buyer/trading-ui.js`：买家端卡片/步骤/图片组件，复用 `trading-common.js`。

### 后台页面（`web/app.js`）

- `seller-quotes` → `features/seller-quotes.js`：顶部统计（有效/过期/覆盖），发布表单（货源地、出厂价、可供吨数、有效期），报价卡片/表格（价格、剩余可供进度、状态、修改按钮、修改记录展开）。
- `seller-orders` → `features/seller-orders.js`：状态筛选与搜索；列表卡片/表格；`?order=订单号` 进入详情：进度时间线、价格与结算摘要、车次管理（报备、装货凭证、铅封照片、在途、验封、卸货、自提核验）、提交交割（差异说明）、最终确认。
- `ops-deposits` → `features/ops-deposits.js`：到账登记表单、账户余额概览、到账记录列表（有效/已冲正、冲正表单、按付款单号查看历史）。
- `ops-ledger` → `features/ops-ledger.js`：筛选（类型、付款单号、订单号、买家）、流水表格、按付款单号显示到账/冲正记录、按订单号查看对账摘要并复算、链接订单兜底。
- `ops-orders` → `features/ops-orders.js`：未完结/已结束筛选、订单摘要列表与详情、强制关闭与代最终确认（原因 + 二次确认）。
- `web/index.html` 引入 `/trading.css`；`web/app.js` 注册页面与 `ops-orders` 菜单，将 `reload` 回调传入 `render`；`refresh.hidden = !!page.pending`。
- `web/icons.js` 如需补充图标（如 `alert`, `undo`, `image`, `lock`），保持统一描边风格。

### 买家 H5（`web/buyer/`）

- `buyer/app.js` 支持 `quotes`、`orders`、`profile`、`address-detail`、`order-detail`；保留资料页、收货地详情与 `profile.js` 的既有导出与行为（已有单元测试依赖 `readBuyerProfile` 只访问 `/api/bootstrap`）。
- `buyer/quotes.js`：提货方式切换（配送/自提）、配送选收货地、报价卡片（出厂价/运费/到站价、剩余可供、有效期）、选中报价进入下单面板（采购吨数、要求到站/提货时间、预计货款实时计算、可用余额、请求号跨刷新复用与按请求号找回、价格变动提示、余额不足详情）。
- `buyer/orders.js`：订单列表（状态、提货方式、金额、时间），`?page=order-detail&id=订单号` 详情：进度时间线、价格摘要、车次卡片（报备/核验/装货/铅封/在途/验封/卸货/凭证/照片查看）、最新版本与退回记录、确认收货（超差/铅封异常勾选）、退回一次（原因）、自提提货车次报备（新增/修改/删除、待核验/已驳回/已报备），关闭/代确认原因展示。
- 买家端 `web/buyer/index.html` 引入 `/trading.css`；`web/buyer/styles.css` 增加交易卡片细节与 390px 适配。

## Decisions

- 所有业务规则在服务端判定；前端只做展示、禁用与即时提示，动作成功后重新读取服务端数据。
- 幂等键只保存成功下单；哈希/规范化比较使用 `quoteId + pickupType + deliveryAddressId + purchaseKg + requiredTime + confirmedAmountFen` 的稳定 JSON。
- 超时关闭在各读取/写入入口按服务端时间惰性执行并落库；只读实例不落库。
- 图片以原始二进制上传（鉴权头 + 自定义用途头），避免引入 multipart 解析依赖；读取经鉴权接口流式返回。
- 前端遵循现有令牌与视觉语言，不引入构建工具或第三方 UI 库。

## Risks / Trade-offs

- 需求面大，接口与页面较多；通过共享格式化/UI 模块与固定契约降低不一致。
- 旧测试断言交易接口 404，需要替换为真实交易行为断言。
- 浏览器验收以 curl/HTTP 接口测试与前端模块静态校验为主；若环境无浏览器自动化，需如实说明未做的页面点验范围。
