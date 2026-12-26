# Proposal

## Why

目前课堂底座已提供货源地、收货地、配送线路和合同等基础资料，但卖家「发布报价」与买家「采购报价」仍处于「待实现」占位状态，无法形成 LNG 配送交易的第一步。按[学生任务卡 01](../../../docs/student-tasks/README.md)实现发价与查价闭环，使卖家能针对启用货源地发布出厂价与有效期，买家能按收货站实时查看出厂价、每吨运费和到站价。

## What Changes

- **数据库与迁移**：新增 `quotes` 表（数据库版本升级至 v4），持久化保存报价编码、归属卖家、货源地、出厂价（整数分/吨）、有效期、发布时间、在架状态（`ACTIVE` / `SUPERSEDED` / `REVOKED`）、作废时间与可选提交幂等键；兼容新库初始化与已有 v3 课堂库的无损升级，不改动既有企业、合同、地点、线路与账户余额。
- **服务端接口**：
  - `POST /api/quotes`：仅允许卖家身份（且非只读模式）在存在生效购销合同时为本方**已启用**货源地发布报价，校验正整数分出厂价与晚于当前时间且不晚于生效合同到期日（北京时间 23:59:59.999）的有效期；同一货源地重发自动将旧 `ACTIVE` 报价标记为 `SUPERSEDED`（已替代），支持 `Idempotency-Key` 防止断网超时重试产生重复报价。
  - 货源停用联动（`PUT /api/source-sites/{id}`）：卖家停用货源地时，在同一事务内将该货源下的 `ACTIVE` 报价永久标记为 `REVOKED`（已作废），后续重新启用货源地不会自动复活旧报价。
  - `GET /api/quotes`：卖家身份返回本方已发布报价及实时状态（`ACTIVE` 有效中 / `UNROUTABLE` 不可配送 / `EXPIRED` 已过期 / `SUPERSEDED` 已替代 / `REVOKED` 已作废 / `SOURCE_DISABLED` 货源已停用），继续严守卖家不读取买家站点详情的隐私边界；买家身份按 `deliveryAddressId` 返回状态为 `ACTIVE`、有效期内、货源已启用、路线已启用且合同生效中的可查报价，由服务端统一按整数分计算 `deliveredFenPerTon = exFactoryFenPerTon + freightFenPerTon`。
- **卖家后台 `/?page=seller-quotes`**：替换待实现占位，提供发布报价表单（仅可选启用货源地）与已发布报价列表，支持刷新重读、加载/空态/错误与重试，并在只读模式下禁用写入。
- **买家 H5 `/buyer/?page=quotes`**：替换待实现占位，提供收货站选择器与报价列表，清晰展示出厂价、每吨运费、到站价及有效期；切换收货站时重新查价，无可用报价时给出明确空态提示，支持加载/错误与重试。
- **保留其余边界**：卖家「订单履约」、运营「到账登记」「资金流水」及买家「我的订单」仍保留待实现占位与 404 接口边界；仅更新 `tests/server.test.js` 中与报价相关的留白断言，并新增报价全场景自动化测试。

## Capabilities

### New Capabilities

- `quotes`: 覆盖卖家发布与查看报价、买家按收货站查询有效报价与到站价计算、角色权限与归属校验、货源/线路/合同/有效期过滤及失败恢复。

### Modified Capabilities

- `classroom-foundation`: 更新「保留课堂实现边界」「卖家和运营交易准备页」「买家交易准备页」，开放卖家发布报价与买家采购报价入口，保留其余交易入口的待实现占位。

## Impact

- **服务端**：[server/database.js](../../../server/database.js)、新增 `server/migrations/004-quotes.sql`、新增 `server/quotes.js`、[server/catalog.js](../../../server/catalog.js)、[server/index.js](../../../server/index.js)。
- **前端**：[web/app.js](../../../web/app.js)、新增 `web/features/seller-quotes.js`、[web/styles.css](../../../web/styles.css)（或复用共享样式）、[web/buyer/app.js](../../../web/buyer/app.js)、新增 `web/buyer/quotes.js`、[web/buyer/styles.css](../../../web/buyer/styles.css)。
- **测试**：[tests/server.test.js](../../../tests/server.test.js) 及新增 `tests/quotes.test.js`。
- **共享令牌与依赖**：复用现有 [web/tokens.css](../../../web/tokens.css)，不新增第三方运行时依赖。
