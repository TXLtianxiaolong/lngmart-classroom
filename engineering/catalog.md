# 基础资料操作与接口

[返回工程资料](README.md)

## 本地实例

在项目根目录运行 `pnpm dev` 开启自动重载，或用 `pnpm start` 启动普通服务。买家 H5、卖家和运营通过同源请求访问同一个 SQLite 库。保留练习库，另用 `CLASSROOM_DB_PATH` 指定独立测试库。

课堂服务默认只监听本机，三个角色使用公开的演示身份。请只填写虚构资料。公开演示时按[部署说明](deployment.md)开启只读模式。

## 新增和编辑基础资料

三类资料保存在当前 SQLite 文件中，保存后直接生效，无需审批。保留现有合同，不提供删除。建议用新地点试操作，保留 RTE-001 的课堂金额。

| 资料           | 在哪里新增                                                             | 在哪里编辑                    |
| -------------- | ---------------------------------------------------------------------- | ----------------------------- |
| 收货地         | 买家端 → 资料 → 新增收货地                                             | 点开自己的收货地 → 编辑收货地 |
| 货源地         | 卖家后台 → 货源地 → 新增货源地                                         | 查看详情 → 编辑货源地         |
| 配送线路和运费 | 运行 `pnpm dev` 的终端 → 打开「线路与运费配置」完整链接 → 新增配送线路 | 查看详情 → 编辑配送线路       |

收货地和货源地都能在地图上定位，无需预先知道经纬度。

1. 输入地址或地标，例如「上海虹桥站」，点「搜索」或按回车，选择匹配结果。搜「太仓课堂收货站」或「启海课堂 LNG 接收站」能在对应角色下找到本地示例。
2. 也可直接点击地图，拖动图钉对准装卸口。键盘操作时用方向键移动地图，再点「选取地图中心」。经纬度会自动填入。新增时的默认地图中心不会作为站点保存。
3. 核对名称、省市区和详细地址。附近地点可能缺区县或门牌，补齐后再保存。点「清除定位」会保留地址文字。没有底图时仍可手填地址，WGS84 经纬度可成对填写或同时留空。

在线查找会发送搜索词或选取的坐标，请使用虚构课堂资料。个人练习默认使用 [Photon 演示服务](https://github.com/komoot/photon#demo-server) 做偶尔查询。多人同时上课时应设置 `CLASSROOM_PHOTON_URL` 指向自建 Photon，或设为 `off` 仅检索本方已定位站点。底图仍需联网。配置方式见[部署说明](deployment.md)。

独立配置页可将启用的货源地、有效合同覆盖的可用收货地配成一条线路。运费按元/吨输入，最多两位小数。同一对起终点只能建一条线路，调整运费时编辑原记录。新地点不会自动产生线路或报价。

课堂配置链接仅供本机数据准备使用，重启服务后要用终端输出的新链接。不要分享链接、提交凭证或把它写进网页。角色切换栏不提供配置入口。卖家只查本方货源、配送区域及运费，无法从线路目录读取收货站名称、详细地址、站点 ID、坐标或直线距离。

## 基础查询

课堂预置合同 `contract-01` 的结算方式为**按装结算**，以装货磅单上的净重作为计量依据。买家在「资料 → 采购资质」、运营在「企业账户 → 账户明细」查看。合同只读，交易保存计量依据快照并按实际结算量扣款，具体见[交易接口](trade-api.md)。

买家读取 `contract.settlementBasis`，运营读取 `buyers[].settlementBasis`。`LOADED_WEIGHT` 对应按装结算，`UNLOADED_WEIGHT` 对应按卸结算。已有合同字段为空时显示「未约定」。[v3 迁移](../server/migrations/003-contract-settlement.sql)增加字段，初始化时仅为编号和双方匹配的预置合同补充约定。

| 请求                 | 身份                      | 返回                                         |
| -------------------- | ------------------------- | -------------------------------------------- |
| `GET /api/health`    | 无                        | 服务健康状态                                 |
| `GET /api/bootstrap` | `Bearer classroom-buyer`  | 当前身份、买家企业、合同、可用收货地和账户   |
| `GET /api/bootstrap` | `Bearer classroom-seller` | 当前身份、货源与线路目录、启用货源和可选线路 |
| `GET /api/bootstrap` | `Bearer classroom-ops`    | 当前身份、演示买家和账户                     |

把以上课堂身份值放在 `Authorization` 请求头。三个身份均有 `identity` 和 `scenario.plannedTons`。`sourceDirectory`、`routeDirectory` 用于目录展示，`sourceSites`、`routes` 用于可用业务选项。

买家 H5 和后台的 Leaflet 地图都读取 `location`（WGS84）。收货地的 `wechatLocation`（GCJ-02）仅为兼容字段。未录入坐标时返回 `null`。独立课堂配置的 `straightDistanceKm` 为两端直线距离。金额字段用整数分，主线路的 `freightFenPerTon` 为 `20000`，页面显示 200 元/吨。样例、建表和查询分别见 [seed.json](../server/seed.json)、[schema.sql](../server/schema.sql)、[migrations](../server/migrations/) 和 [bootstrap.js](../server/bootstrap.js)。

## 基础资料接口

买家和卖家分别使用各自的课堂身份。配置接口只接受本次服务启动时生成的独立凭证。查询返回 `catalogWritable` 控制当前角色的编辑入口，服务端另行检查身份与归属。

| 身份     | 新增                           | 按 ID 编辑                         |
| -------- | ------------------------------ | ---------------------------------- |
| 买家     | `POST /api/delivery-addresses` | `PUT /api/delivery-addresses/{id}` |
| 卖家     | `POST /api/source-sites`       | `PUT /api/source-sites/{id}`       |
| 课堂配置 | `POST /api/routes`             | `PUT /api/routes/{id}`             |

提交 JSON，成功返回 `{ id }`。新增后由服务端生成稳定的 ID 和编码。用 `GET /api/bootstrap` 或独立的 `GET /api/setup` 回查。收货地沿用可选状态 `APPROVED`，课堂显示「可用」。失效合同下的站点不能配线。字段与例子见[保存逻辑](../server/catalog.js)和[接口测试](../tests/catalog.test.js)。

地点查询使用同源 `GET /api/geocode?q=关键词` 或 `GET /api/geocode?latitude=31.43&longitude=121.12`。仅允许可写实例中的买家或卖家访问。返回的 `results` 按 `source` 区分课堂站点和在线结果。逆查用于补充地址，保存时以选择的坐标为准。
