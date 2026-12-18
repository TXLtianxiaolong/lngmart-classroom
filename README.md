# 易采气课堂 · 项目底座

课堂目标是独立完成一笔 LNG 配送订单。学员从只读演示开始，在浏览器里用买家 H5 和卖家、运营后台核对同一份课堂资料。页面和 API 由同一个 Node.js 服务提供，三个角色共用本机的 SQLite 数据库。

底座提供演示企业、合同、货源地、已审核收货地、配送线路及零余额账户。学员负责发价、登记到账、选价下单、配送履约、双方确认和结算查账。

## 启动

准备 Node.js 24.15 或更高的 24.x 版本、pnpm 9.12.3 和浏览器。在项目根目录运行以下命令。

```sh
pnpm install --frozen-lockfile
pnpm dev
```

也可用 `pnpm start` 启动普通服务。保持终端运行，在浏览器分别打开下面的入口。后台默认地址是 [http://127.0.0.1:3000/](http://127.0.0.1:3000/)。买家 H5 可在桌面直接操作，也可用浏览器的设备模式查看 390px 宽的布局。

| 入口                                                 | 启动后先核对                                                                                                                                                                                                                   |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [买家 H5](http://127.0.0.1:3000/buyer/)              | 默认打开「资料」，核对企业、合同、余额和已审核收货地。进入[太仓收货地详情](http://127.0.0.1:3000/buyer/?page=address-detail&id=address-01)查看地址、坐标和地图。                                                               |
| [卖家后台](http://127.0.0.1:3000/?page=sources)      | 筛选[配送线路](http://127.0.0.1:3000/?page=routes&q=RTE-001)，打开[货源地详情](http://127.0.0.1:3000/?page=source-detail&id=source-01)和[线路详情](http://127.0.0.1:3000/?page=route-detail&id=route-01)，核对运费 200 元/吨。 |
| [运营后台](http://127.0.0.1:3000/?page=ops-accounts) | 查询课堂买家 A，核对账户总额、冻结额和可用额。新库中三项均为 0.00 元。                                                                                                                                                         |

通过顶部导航可以切换卖家后台、运营后台和买家端。发布报价、订单履约、到账登记、资金流水四个菜单，以及买家端的[报价](http://127.0.0.1:3000/buyer/?page=quotes)和[订单](http://127.0.0.1:3000/buyer/?page=orders)标签，初始只显示标题和「待实现」。

首次启动会在 `data/classroom.sqlite` 写入种子数据，重启保留已有记录。另做一轮练习时，用 `CLASSROOM_DB_PATH` 指向新的本地 SQLite 文件。若通过 `PORT` 换端口，三个入口都使用终端显示的地址，保留各自的路径和查询参数。页面通过同源路径请求 API，无需另配服务地址。换端口不会换数据库。

课堂服务默认只监听本机，三个演示身份使用公开的课堂标识。校园网或公开演示应使用隔离的课堂环境和虚构数据。

## 基础查询

| 请求                 | 身份                      | 返回                                         |
| -------------------- | ------------------------- | -------------------------------------------- |
| `GET /api/health`    | 无                        | 服务健康状态                                 |
| `GET /api/bootstrap` | `Bearer classroom-buyer`  | 当前身份、买家企业、合同、已审核收货地和账户 |
| `GET /api/bootstrap` | `Bearer classroom-seller` | 当前身份、货源与线路目录、启用货源和可选线路 |
| `GET /api/bootstrap` | `Bearer classroom-ops`    | 当前身份、演示买家和账户                     |

把以上课堂身份值放在 `Authorization` 请求头。三个身份均有 `identity` 和 `scenario.plannedTons`。`sourceDirectory`、`routeDirectory` 用于目录展示，`sourceSites`、`routes` 用于可用业务选项。

买家 H5 和后台的 Leaflet 地图都读取 `location`（WGS84）。收货地的 `wechatLocation`（GCJ-02）仅为兼容字段。未录入坐标时返回 `null`。`straightDistanceKm` 为两端直线距离。金额字段用整数分，主线路的 `freightFenPerTon` 为 `20000`，页面显示 200 元/吨。样例、建表和查询分别见 [seed.json](server/seed.json)、[schema.sql](server/schema.sql)、[migrations](server/migrations/) 和 [bootstrap.js](server/bootstrap.js)。

## 学员从哪里开始

[课堂任务地图](docs/student-task-map.md) 列出可用的基础资料和每项交易的开发入口。学员从菜单开始，自行设计交易页面、交互、接口和数据结构。

## 用 OpenSpec 做第一项任务

1. 打开仓库根目录，让 AI 读取 [AGENTS.md](AGENTS.md)、[开发标准](docs/development-standards.md) 和 [当前规格](openspec/specs/)。
2. 从「卖家发布一条报价，买家在 H5 查到」提出变更。Codex、Claude Code 和 Cursor 均有本项目的 OpenSpec 技能入口。其他工具也可以按同一套文档和规格工作。
3. 审查生成的 proposal、specs、design 和 tasks，明确报价归属、有效性与成功结果，然后执行任务并在两端验收。
4. 运行 `pnpm check`。记录真正走通的步骤，检查通过后归档变更。

以后沿用该项目和 [课堂订单验收](docs/classroom-acceptance.md) 完成运营到账、买家下单及冻结、卖家履约、买家确认和卖家最终确认扣款。规定颜色和间距来自 [设计变量](design/tokens.json)，修改后运行 `pnpm tokens`。

[OpenSpec 命令说明](https://github.com/Fission-AI/OpenSpec/blob/main/docs/commands.md)

## 发布与许可

本目录可作为独立 GitHub 仓库发布，已附 [MIT 许可证](LICENSE) 和 [GitHub Actions 检查](.github/workflows/check.yml)。Git 忽略 `data/` 中的课堂 SQLite 文件。公开演示配置与地图依赖见[部署说明](docs/deployment.md)，点验记录见[验证记录](docs/verification.md)。
