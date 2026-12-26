# 配送交易接口与服务端规则

## 运行与数据

Node 24.15 至 24.x，使用仓库锁定 pnpm 9。SQLite 升级为版本 4，空库和旧版 1、2、3 依序迁移，旧地点、ID、合同和账户余额保持不变，不构造不存在的历史流水。测试使用内存或临时库，不修改 `data/classroom.sqlite`。

所有接口同源，身份采用 `Authorization: Bearer classroom-buyer`、`classroom-seller`、`classroom-ops`。主体从服务端身份确定，请求不能自报角色绕过权限。演示凭证适用于课堂，不构成生产认证。`CLASSROOM_READ_ONLY=1` 拒绝写入、允许已有授权读取。

## 数值与时间

- 写入金额和单价使用无千位分组十进制字符串，分别为 `amountYuan` 与 `factoryPriceYuanPerTon`，最多两位小数。到账必须正数，出厂单价可为零。
- `quantityTons`、`loadedTons`、`unloadedTons`、`settlementTons` 必须为正，最多三位小数。存储和返回使用整数千克，即 `quantityKg`、`loadedKg` 等。
- 账户和货款、单价返回整数分或分/吨，字段标注 `Fen` 或 `FenPerTon`。
- 到站分单价先由出厂分单价加运费分单价，再乘整单千克数，按 `(乘积 + 500) / 1000` 的整数除法得到四舍五入后的分值。使用 BigInt 精确计算，写入前验证安全整数。不得分别舍入气款和运费后相加。
- `validUntil` 和 `requestedArrivalAt` 为含时区标准日期时间，例如 `2026-12-26T16:00:00+08:00`，返回 UTC ISO 时刻。页面明确北京时间。报价在截止时刻本身已过期，发布截止时间须晚于当前时刻。要求到站时间只作格式及时区校验，没有新增仅限未来限制。

## 响应与错误

列表响应分别为 `{ quotes }`、`{ orders }` 和 `{ entries, accounts }`。创建报价返回 `{ quote }`，到账返回 `{ deposit, account, repeated }`，订单详情与动作返回 `{ order }`，买家响应另含自己的 `account`。卖家不能读取买家资金账户或精确站点，目的地仅展示配送区域。

错误为 `{ error: { code, message } }`。资金不足额外返回 `error.shortfallFen`，单位为分。无有效身份返回 401，角色不符或只读禁写返回 403，记录不存在或不属于本主体返回 404，已知路径错误方法返回 405，业务状态或重复标识冲突返回 409，正文或文件过大返回 413，不支持的类型返回 415，非法输入返回 400。JSON 正文上限 64 KiB。

## 接口清单

| 方法及路径                                                 | 操作者与输入                                                                               | 结果                                   |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------ | -------------------------------------- |
| GET /api/quotes                                            | 卖家，或买家传 `deliveryAddressId`                                                         | 卖家本方报价，买家本站可选报价         |
| POST /api/quotes                                           | 卖家传 `sourceSiteId`、`factoryPriceYuanPerTon`、`validUntil`                              | 持久报价，不改变资金                   |
| POST /api/deposits                                         | 运营传 `buyerId`、`paymentReference`、`amountYuan`                                         | 唯一到账与账户增加                     |
| GET /api/orders                                            | 买家或卖家                                                                                 | 本方订单列表                           |
| POST /api/orders                                           | 买家传 `quoteId`、`deliveryAddressId`、`quantityTons`、`requestedArrivalAt`、`requestId`   | 下单、冻结与流水成组成功               |
| GET /api/orders/:id                                        | 本单买卖双方                                                                               | 本单成交依据、状态和允许查看的交货资料 |
| POST /api/orders/:id/accept                                | 本单卖家                                                                                   | 待接单变为已接单                       |
| POST /api/orders/:id/start-delivery                        | 本单卖家                                                                                   | 已接单变为履约中                       |
| POST /api/orders/:id/attachments?kind=loading 或 unloading | 本单卖家，履约中                                                                           | 上传原始二进制，返回 `{ attachment }`  |
| GET /api/orders/:id/attachments/:attachmentId              | 本单买卖双方                                                                               | 授权后的真实字节，买家仅已提交引用凭证 |
| DELETE /api/orders/:id/attachments/:attachmentId           | 本单卖家，履约中                                                                           | 删除未锁定文件及草稿引用               |
| PUT /api/orders/:id/fulfillment                            | 本单卖家传 `draftVersion`、`loadedTons`、`unloadedTons`、`settlementTons`、`attachmentIds` | 保存草稿，仍履约中                     |
| POST /api/orders/:id/submit-fulfillment                    | 本单卖家传 `draftVersion`                                                                  | 校验草稿、合同及凭证，锁定并待买家确认 |
| POST /api/orders/:id/buyer-confirm                         | 本单买家                                                                                   | 待卖家确认，资金不变                   |
| POST /api/orders/:id/seller-confirm                        | 本单卖家                                                                                   | 完成、释放本单冻结、实际扣款           |
| GET /api/ledger                                            | 运营，`buyerId`、`paymentReference`、`orderNumber` 可选                                    | 多个精确筛选取交集，返回流水及账户     |

## 买家比价与提交前试算

买家请求 `GET /api/quotes?deliveryAddressId=address-02&includeStations=1` 可同时读取本站按到站价升序排列的报价和本企业各可用站点的 `stations` 摘要。每项包含 `deliveryAddressId`、可选报价数 `count` 和空结果原因 `reason`。有报价时原因为 null。没有启用的配送线路或货源返回 NO_ROUTE，没有合格合同返回 NO_CONTRACT，可配送货源未发价返回 UNPUBLISHED，仅有过期报价返回 EXPIRED。网络错误由页面单独提示。卖家响应和不请求摘要时的字段保持不变。

按可用余额 B（分）和到站价 P（分/吨），当 P 大于零时，最大可购千克数取 (1000 × B + 499) 除以 P 的整数商，并限制在安全整数范围内。这个上限与整单四舍五入到分一致。到站价为零时不受余额限制。试算只供核对，最终下单仍由服务端检查资格、价格及资金。

## 下单核对、版本冲突和资金时点

- 买家用 `GET /api/orders?requestId=原请求号` 只读核对。仅查已登录买家，命中返回订单和账户，未命中返回 200 及 `{ "order": null }`。查不到不代表迟到请求已撤销。再次确认才按原号 POST。页面传入 `confirmedFenPerTon` 作为到站分单价保护，原单优先返回，新单与最新价格不符时返回 409。
- 履约中的卖家从订单读取 `draftVersion`。保存时随 JSON 传入，删除凭证使用 `X-Draft-Version` 请求头，成功后采用响应订单的新版本。上传仅新增候选文件，保存时选定引用。提交 JSON 只含 `draftVersion`，必须来自刚保存并核对的草稿。服务端按订单、重量和引用集比较，失配或缺失返回 409 STALE_DRAFT。旧页面须重新加载，核对后再提交。已锁定的重量和凭证不可变。
- 待卖家确认时卖家详情额外返回 `settlementCheck`，包含 `checkedAt` 和本单 `shortfallFen`。只读查询不触发扣款。最终确认失败时缺口也附计算时刻。买家余额由本方启动查询读取。
- 首次登记返回 201 及 `repeated=false`，同内容重试返回 200 及 `repeated=true`，仍为原到账及当前账户。内容冲突仍返回 409。

## 字段与状态

报价包含 `id`、`sellerId`、`sourceSiteId`、`sourceSiteName`、`factoryFenPerTon`、`validUntil`、`createdAt`、`selectable`。买家查询额外包含 `freightFenPerTon` 和 `deliveredFenPerTon`。

订单包含 `id`、`orderNumber`、`status`、`quantityKg`、`requestedArrivalAt`、`sourceSiteName`、`deliveryRegion`、三项分单价、`expectedFen`、`settlementBasis`、`loadedKg`、`unloadedKg`、`settlementKg`、`settlementFen`、`attachmentIds`、`attachments`、`lockedAt`、`buyerConfirmedAt`、`completedAt`、`createdAt`。买家另含本方 `deliveryAddressId`、`deliveryAddressName`。附件元数据为 `id`、`kind`、`originalName`、`contentType`、`byteLength`。

| 枚举                         | 中文状态   |
| ---------------------------- | ---------- |
| PENDING_ACCEPTANCE           | 待接单     |
| ACCEPTED                     | 已接单     |
| FULFILLING                   | 履约中     |
| AWAITING_BUYER_CONFIRMATION  | 待买家确认 |
| AWAITING_SELLER_CONFIRMATION | 待卖家确认 |
| COMPLETED                    | 已完成     |

未锁定草稿仅卖家可读，买家查看已提交同一份交货资料。成功提交后文件内容、附件引用、装卸量和结算量保持锁定，旧页面及直接请求均无法修改。合同计量方式保存于订单，预置 `LOADED_WEIGHT` 按装货净重。已有明确 `UNLOADED_WEIGHT` 条款按卸货净重，未约定或无法识别的条款拒绝下单，不修改旧合同。

## 附件与权限

上传正文为文件原始字节，`Content-Type` 为 `image/jpeg`、`image/png` 或 `application/pdf`，`X-File-Name` 为 `encodeURIComponent(原文件名)`。扩展名、声明类型和文件标识必须匹配。每份最多 5 MiB，每类最多 5 份，空文件拒绝。真实文件保存在 SQLite BLOB，文件不进入静态资源白名单。

下载校验本单主体和引用，设置 `nosniff`、`no-store` 及安全编码文件名。浏览器携带身份读取 Blob 后打开临时 URL，身份令牌不放进 URL。格式标识校验不能证明单据真实性，也不代替病毒扫描。本方案适用本地课堂容量。

## 事务、重试与资金恢复

到账、下单、资料提交、最终扣款等各使用同步 `BEGIN IMMEDIATE` 事务，同组结果一起提交或回滚。付款单去首尾空白后全局唯一，保留大小写。相同买家、金额重试返回已有到账，不同内容冲突。

同一买家 `requestId` 与规范化报价、站点、数量、到站时刻关联。同标识同内容返回原订单，内容变化返回冲突。下单时重新校验可选性，保存成交价格及计量依据快照。下单失败不产生订单或冻结。

最终结算以总额 T、全部冻结 R、本单冻结 E、实际金额 C 校验 `T - C >= R - E`。不够时返回尚缺分值，订单仍待卖家确认，原冻结及资料不变，无成功扣款流水。运营新到账不自动结算，卖家须主动重试。成功时总额变为 `T-C`、冻结为 `R-E`，只释放本单全部冻结，DEBIT 流水与订单完成同一事务。已完成重试返回原结果，不二次扣款。

## 调用示例

卖家向 `POST /api/quotes` 提交以下 JSON，买家通过 `GET /api/quotes?deliveryAddressId=address-01` 读取该报价的 ID 和到站价。一次业务操作使用同一服务端时刻，与报价截止时间比较并据此换算合同的北京时间日期。

```json
{
  "sourceSiteId": "source-01",
  "factoryPriceYuanPerTon": "3800",
  "validUntil": "2099-12-30T12:00+08:00"
}
```

运营向 `POST /api/deposits` 提交下列到账，按 `GET /api/ledger?paymentReference=P001` 查询一次到账。按订单号查询用 `GET /api/ledger?buyerId=buyer-01&orderNumber=LNG-实际编号`，替换为接口返回的完整订单号。

```json
{ "buyerId": "buyer-01", "paymentReference": "P001", "amountYuan": "100000" }
```

买家将报价 ID 填入下列请求，向 `POST /api/orders` 提交。同一采购重试使用原 requestId。接单、开始配送和双方确认只接受空正文或空 JSON 对象。提交履约资料必须带保存返回的版本。未完成的装卸与结算重量可暂以 null 保存草稿，正式提交需完整正数和两类凭证。

```json
{
  "quoteId": "替换为报价ID",
  "deliveryAddressId": "address-01",
  "quantityTons": "20",
  "requestedArrivalAt": "2026-12-27T16:00+08:00",
  "requestId": "classroom-001"
}
```

## 可复跑验证

运行 `node --test tests/trade-values.test.js tests/trade-migrations.test.js tests/trade.test.js`。覆盖精度与舍入、时间、v0/v1/v2/v3 无损迁移、迁移故障回滚、状态及资金事务故障、真实文件持久、HTTP 权限/readonly、重复到账、请求幂等、确认顺序、资料锁定、资金不足补款重试和保留其他订单冻结。页面与完整质量检查由集成验收另记。
