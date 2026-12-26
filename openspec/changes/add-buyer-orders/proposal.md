# Proposal

## Why

目前卖家发价、买家查价（任务 01）与运营登记到账（任务 02）均已就绪，但买家仍无法选定报价并提交订单，卖家「订单履约」（`/?page=seller-orders`）与买家「我的订单」（`/buyer/?page=orders`）仍处于待实现占位。按[学生任务卡 03](../../../docs/student-tasks/README.md)实现买家选价下单闭环，使买家核对预计货款后提交订单、服务端单事务锁价并冻结预计货款、余额不足时清晰拦截，买卖双方即时看到相同订单号及「待接单」状态。

## What Changes

- **数据库 v6 迁移（`006-orders.sql`）**：
  - 新增 `orders` 表，持久化保存订单号（`order_no` 唯一，如 `ORD-001`）、买卖双方、报价与线路引用、**下单瞬时锁价快照**（出厂价、运费、到站价，均为整数分/吨）、采购吨数（百分吨整数 `planned_tons_hundredths`）、预计货款（`estimated_fen`）、冻结金额（`frozen_fen`）、要求到站时间（`required_arrival_at`）、合同结算口径快照、状态（`PENDING_ACCEPTANCE` 待接单，并为后续任务 04/05 预留履约与确认状态）及可选 `idempotency_key` 防重键。
  - 兼容全新空库与已有 v5 课堂库无损升级，保留既有企业、合同、地点、线路、报价、到账与余额。
- **服务端订单接口（`server/orders.js`）**：
  - `POST /api/orders`：仅允许买家身份（且非只读模式）提交订单；校验报价有效（`ACTIVE` 且未过期）、货源启用、直达所选收货地的线路启用、合同生效、要求到站时间晚于当前时间、采购吨数合法（`0.1 .. 500` 吨，最多两位小数），按整数分精确计算预计货款并校验账户可用余额充足（不足返回 HTTP 409 `INSUFFICIENT_BALANCE` 且不建单不改余额）；支持 `Idempotency-Key` 防止断网重试重复冻结。校验通过后在同一 `BEGIN IMMEDIATE` 事务内原子写入 `orders`、累加 `accounts.reserved_fen`（`total_fen` 不变，可用余额同步减少）并写入一条 `FREEZE` 流水到 `ledger_entries`。
  - `GET /api/orders`：买家返回本企业订单列表，卖家返回归属本卖家的订单列表（买卖双方看到相同的订单号、状态与金额）；运营身份返回 403 `FORBIDDEN`。
- **买家与卖家前端页面**：
  - **买家 H5 报价页（`/buyer/?page=quotes`）**：每张有效报价卡片增加「选此报价下单」主按钮，弹出原生 `<dialog>` 下单弹窗，展示当前可用余额、默认 20 吨与次日 16:00 要求到站时间，实时按整数分试算预计货款与下单后剩余可用余额，余额不足时醒目提示并由服务端兜底拦截；提交成功后展示订单号并可一键前往「我的订单」。
  - **买家 H5 订单页（`/buyer/?page=orders`）**：移除待实现占位，展示买家订单列表卡片（订单号、状态「待接单」、货源地 → 收货站、采购吨数、到站价、预计货款与已冻结金额、要求到站时间、下单时间），支持加载、空态与错误重试。
  - **卖家后台订单履约页（`/?page=seller-orders`）**：移除待实现占位并启用顶部刷新按钮，展示本卖家可搜索的订单列表（订单号、状态「待接单」、买家企业、货源地、收货站、采购吨数、到站价、预计货款、要求到站时间与下单时间）。
- **同步打通底部悬浮 AI 查订单工具**：升级 `server/ai/seller-tools.js` 的 `list_orders` 与 `server/ai/buyer-tools.js` 的 `list_buyer_orders`，改为读取真实 SQLite 订单记录。
- **保留任务 04/05/06 边界**：接单、开始配送、提交装卸凭证、双方确认、取消与运营资金流水查询接口（`/api/orders/{id}/*`、`/api/ledger`）继续返回 404，留给后续任务实现。

## Capabilities

### New Capabilities

- `orders`: 覆盖买家选价下单、下单瞬时锁价与整数分预计货款计算、余额不足拦截、单事务原子建单/冻结/记冻结流水、`Idempotency-Key` 防重、买卖双方查看订单、v6 无损迁移及双端下单与订单列表页面体验。

### Modified Capabilities

- `classroom-foundation`: 更新「保留课堂实现边界」「卖家和运营交易准备页」「买家交易准备页」，开放买家报价下单入口、买家「我的订单」列表与卖家「订单履约」列表，保留运营「资金流水」及后续配送/交割动作的待实现边界。

## Impact

- **服务端**：新增 `server/migrations/006-orders.sql`、新增 `server/orders.js`，更新 [server/database.js](../../../server/database.js)、[server/index.js](../../../server/index.js)、[server/ai/seller-tools.js](../../../server/ai/seller-tools.js)、[server/ai/buyer-tools.js](../../../server/ai/buyer-tools.js)。
- **前端**：
  - 买家端：新增 `web/buyer/order-modal.js`、`web/buyer/orders.js`，更新 [web/buyer/quotes.js](../../../web/buyer/quotes.js)、[web/buyer/app.js](../../../web/buyer/app.js)、[web/buyer/styles.css](../../../web/buyer/styles.css)。
  - 卖家端：新增 `web/features/seller-orders.js`，更新 [web/app.js](../../../web/app.js)。
- **测试**：新增 `tests/orders.test.js`，更新 [tests/server.test.js](../../../tests/server.test.js)、[tests/catalog.test.js](../../../tests/catalog.test.js)、[tests/deposits.test.js](../../../tests/deposits.test.js)、[tests/ai-seller-tools.test.js](../../../tests/ai-seller-tools.test.js)、[tests/ai-buyer-tools.test.js](../../../tests/ai-buyer-tools.test.js) 与 [tests/ai-assistant-http.test.js](../../../tests/ai-assistant-http.test.js)。
