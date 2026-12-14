# 易采气课堂 · 项目底座

一个可独立运行的 LNG 配送工作台。买家使用原生微信小程序，卖家和运营使用网页后台，三个身份读取同一个 SQLite 数据库。课堂版提供可公开部署的只读演示，供学员从同一份代码开始实现配送订单。

底座提供演示企业、合同、货源地目录、买家收货地、配送线路和零余额账户。货源地与线路有独立详情、可交互地图和可分享链接。发价、到账、下单、履约和结算是学员的实现任务。

## 启动

准备 Node.js 24.15 或更高的 24.x 版本、pnpm 9.12.3 和微信开发者工具。在项目根目录运行以下命令。

```sh
pnpm install --frozen-lockfile
pnpm dev
```

也可用 `pnpm start` 启动普通服务。默认地址是 [http://127.0.0.1:3000](http://127.0.0.1:3000)。后端使用 Node.js 内置 HTTP 与 SQLite，网页地图组件随依赖本地提供。

- **卖家和运营**用浏览器打开上述地址，切换工作台。卖家可筛选[货源地](http://127.0.0.1:3000/?page=sources)和[配送线路](http://127.0.0.1:3000/?page=routes)，从列表进入[货源地详情](http://127.0.0.1:3000/?page=source-detail&id=source-01)或[线路详情](http://127.0.0.1:3000/?page=route-detail&id=route-01)。交易承接页面可查看基础资料并验证表单。
- **买家**在微信开发者工具中导入 [miniapp](miniapp/) 目录，选择有权限的 AppID 或开发者工具测试号，登录后点击编译。公共配置使用 `touristappid` 占位。报价、资料与下单页可打开当前收货地详情，查看地址和坐标，并调用微信地图。若模拟器本地联调时提示域名校验问题，在项目本地设置中启用「不校验合法域名、web-view（业务域名）、TLS 版本以及 HTTPS 证书」后重新编译。
- **独立练习数据**首次启动会在 `data/classroom.sqlite` 写入一份种子，后续启动保留课堂记录。需要全新的数据时，用 `CLASSROOM_DB_PATH` 指向另一个本地 SQLite 文件，或在另一份项目目录启动。服务端口可用 `PORT` 配置；更换端口时同步修改 [小程序 API 地址](miniapp/config.js)。

课堂服务默认只监听本机，三个演示身份使用公开的课堂标识。校园网络或真机部署应使用隔离的课堂环境，并按微信的 AppID 和服务域名要求配置。

## 基础查询

| 请求                 | 身份                      | 返回                                         |
| -------------------- | ------------------------- | -------------------------------------------- |
| `GET /api/health`    | 无                        | 服务健康状态                                 |
| `GET /api/bootstrap` | `Bearer classroom-buyer`  | 当前身份、买家企业、合同、已审核收货地和账户 |
| `GET /api/bootstrap` | `Bearer classroom-seller` | 当前身份、货源与线路目录、启用货源和可选线路 |
| `GET /api/bootstrap` | `Bearer classroom-ops`    | 当前身份、演示买家和账户                     |

把以上课堂身份值放在 `Authorization` 请求头。三个身份均有 `identity` 和 `scenario.plannedTons`。`sourceDirectory`、`routeDirectory` 用于目录展示，`sourceSites`、`routes` 用于可用业务选项。地点的 `location` 是 WGS84，买家收货地的 `wechatLocation` 是 GCJ-02，未录入时返回 `null`。`straightDistanceKm` 为两端直线距离。金额字段用整数分，主线路的 `freightFenPerTon` 为 `20000`，页面显示 200 元/吨。样例、建表和查询分别见 [seed.json](server/seed.json)、[schema.sql](server/schema.sql)、[migrations](server/migrations/) 和 [bootstrap.js](server/bootstrap.js)。

## 学员从哪里开始

[课堂任务地图](docs/student-task-map.md) 把页面、实现文件、接线位置和验收结果放在同一行。交易写入随学员的 OpenSpec 变更实现。

## 用 OpenSpec 做第一项任务

1. 打开仓库根目录，让 AI 读取 [AGENTS.md](AGENTS.md)、[开发标准](docs/development-standards.md) 和 [当前规格](openspec/specs/)。
2. 从「卖家发布一条报价，买家在小程序查到」提出变更。Codex、Claude Code 和 Cursor 均有本项目的 OpenSpec 技能入口。其他工具也可以按同一套文档和规格工作。
3. 审查生成的 proposal、specs、design 和 tasks，明确报价归属、有效性与成功结果，然后执行任务并在两端验收。
4. 运行 `pnpm check`。记录真正走通的步骤，检查通过后归档变更。

以后沿用该项目和 [课堂订单验收](docs/classroom-acceptance.md) 完成运营到账、买家下单及冻结、卖家履约、买家确认和卖家最终确认扣款。规定颜色和间距来自 [设计变量](design/tokens.json)，修改后运行 `pnpm tokens`。

[OpenSpec 命令说明](https://github.com/Fission-AI/OpenSpec/blob/main/docs/commands.md)

## 发布与许可

本目录可作为独立 GitHub 仓库发布，已附 [MIT 许可证](LICENSE) 和 [GitHub Actions 检查](.github/workflows/check.yml)。课堂 SQLite 文件和开发者工具私有配置由 Git 忽略。公开演示配置、地图依赖和小程序发布要求见 [部署说明](docs/deployment.md)，点验记录见 [验证记录](docs/verification.md)。
