# Tasks

## 1. 报备与配送

- [x] 1.1 实现 vehicle 报备/修改与 dispatch。tests/order-fulfillment.test.js：未报备配送 409 NOT_REGISTERED；报备可改且 VEHICLE_CHANGED 留痕、对单取最新；自提由买家报备、卖家可见，角色错误 403；运行 `node --test tests/order-fulfillment.test.js`。

## 2. 装卸登记与版本化

- [x] 2.1 实现 load：实装量服务端算差；装 20,000 kg 成功、装 20,500 kg 422 LOAD_EXCEEDS_CAP、恰好等于上限放行；磅单/铅封/照片引用保存。
- [x] 2.2 实现 unload（买家，配送）：实收量服务端算差、卸货封号与装货封号比对；ABNORMAL 留证不阻断；自提无卸货字段；买家卸货生成新版本。
- [x] 2.3 验证版本化：装货→卸货→撤回重提各生成新版本、旧版本可回查；撤回重提仅一次，第二次 409。

## 3. 结算量提交与派生标记

- [x] 3.1 实现 fulfillment 提交：按装口径结算量=装货净重 20,000 kg；口径不符 422 SETTLEMENT_BASIS_MISMATCH；配送缺卸货 409 UNLOAD_NOT_RECORDED；ADJUDICATED 例外取复核量（已与 add-dispute-module 真实 HTTP 全链路联测：异议 WEIGHT→运营 ADJUST 19,950 kg→settlement_source=ADJUDICATED→撤回重提取复核量成功、旧量 422 SETTLEMENT_BASIS_MISMATCH，见 tests/order-fulfillment.test.js）。
- [x] 3.2 验封异常/超差提交仍到 PENDING_BUYER_CONFIRM 且带标记不自动 DISPUTED；超时完成单 arrival_overdue 派生正确。运行 `pnpm check`（波次边界由主协调者统一执行；本模块已跑 node --test tests/order-fulfillment.test.js 与 openspec validate --strict）。
