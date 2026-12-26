# Design

## Context

v8 课堂库已存储四类流水和每次变动后余额。运营与买家从启动接口读取当前账户。任务 06 用一次只读查询关联业务单据。

## Goals / Non-Goals

按单查账并核对实扣与冻结。沿用原有交易事务、币种与结算口径，不迁移库、不补写历史、不开放买卖双方流水权限。

## Decisions

### 接口契约

`GET /api/ledger` 支持可选的 `referenceNo`、`buyerId`、`entryType`，首尾去空白，空值忽略，非空按等值且同时满足。未知值无匹配。运营可查课堂中全部企业。响应 `{ entries: [...] }`，每行包含以下字段。

- `id, buyerId, buyerName, entryType, referenceType, referenceId, referenceNo, createdAt, createdByName`。类型为 DEPOSIT、FREEZE、UNFREEZE、DEDUCT，单据种类为 DEPOSIT 或 ORDER。
- `amountFen, balanceTotalFen, balanceReservedFen, balanceAvailableFen` 为发生额及该笔变动后总额、冻结、可用，整数分。解冻只减少冻结，扣款只减少总额。
- `orderFrozenFen, orderSettledFen` 为关联订单当前冻结和已完成时的结算金额，未完成无实扣，非订单两项均为空。订单用单据种类与 ID 关联，避免同号串单。
- 服务端导出 `readLedger(db, { referenceNo, buyerId, entryType })` 返回 `{ entries }`。路由负责身份、方法、读取和清理查询参数，查询模块只负责一次参数绑定的 SELECT。按 created_at DESC、rowid DESC 保持倒序，避免同刻按随机 UUID 排列。单条语句提供一致的历史与订单读取视图。

### 并行开发与文件归属

| 分工           | 文件                                                                                    | 验收边界                                                                        |
| -------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| 后端查询       | server/ledger.js、tests/ledger-query.test.js                                            | SQL、金额、单据关联与排序                                                       |
| 后端 HTTP      | server/index.js、tests/server.test.js                                                   | 只读方法、身份与参数、静态资源                                                  |
| 运营后台       | web/app.js、web/features/ops-ledger.js、web/features/ops-accounts.js、web/directory.css | 复用 dataTable、searchControls、formatYuan 与现有导航加载及重试，在同源页面查询 |
| 买家 H5 与集成 | tests/ledger.test.js、验收记录，按需调整 web/buyer/                                     | 保留买家资料与权限，使用真实交易 API 和浏览器核对两端                           |

## Risks / Trade-offs

金额标签区分变动后余额和当前余额。筛选结果不用于累加计算余额。课堂数据规模下直接返回匹配记录，不引入分页缓存。沿用页面请求信号，退出时停止旧请求。
