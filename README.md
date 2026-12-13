# 易采气课堂 · 项目底座

每位同学用同一份初始代码，独立完成一笔 LNG 配送订单。买家使用原生微信小程序，卖家与运营共用网页后台。三个身份查询同一个本地 SQLite 数据库。

底座提供课堂身份、演示企业、有效合同、货源地、收货地、固定配送线路和零余额账户。发价、到账、下单、履约和结算是学员的实现任务。

## 启动

准备 Node.js 24.15 或更高的 24.x 版本、pnpm 9.12.3 和微信开发者工具。在项目根目录运行以下命令。

```sh
pnpm install --frozen-lockfile
pnpm dev
```

也可用 `pnpm start` 启动普通服务。默认地址是 [http://127.0.0.1:3000](http://127.0.0.1:3000)，服务运行只依赖 Node.js 内置的 HTTP 与 SQLite 模块。

- **卖家和运营**用浏览器打开上述地址，切换工作台。卖家在独立的[货源地](http://127.0.0.1:3000/?page=sources)与[配送线路](http://127.0.0.1:3000/?page=routes)列表筛选真实数据；发布报价、订单履约、到账登记和资金流水都有自己的页面。
- **买家**在微信开发者工具中导入 [miniapp](miniapp/) 目录，选择你有权限的 AppID 或开发者工具提供的测试号，登录后点击编译。公共配置中的 `touristappid` 用作占位；本机联调地址已填写，编译后从「报价」「订单」「资料」三个标签页进入。在报价和订单页可以打开下单、交割表单；资料页展示企业、合同、收货地和账户。若模拟器提示域名校验问题，在项目本地设置中启用「不校验合法域名、web-view（业务域名）、TLS 版本以及 HTTPS 证书」后重新编译。
- **独立练习数据**首次启动会在 `data/classroom.sqlite` 写入一份种子，后续启动保留课堂记录。需要全新的数据时，用 `CLASSROOM_DB_PATH` 指向另一个本地 SQLite 文件，或在另一份项目目录启动。服务端口可用 `PORT` 配置；更换端口时同步修改 [小程序 API 地址](miniapp/config.js)。

课堂服务默认只监听本机，三个演示身份使用公开的课堂标识。校园网络或真机部署应使用隔离的课堂环境，并按微信的 AppID 和服务域名要求配置。

## 基础查询

| 请求                 | 身份                      | 返回                                         |
| -------------------- | ------------------------- | -------------------------------------------- |
| `GET /api/health`    | 无                        | 服务健康状态                                 |
| `GET /api/bootstrap` | `Bearer classroom-buyer`  | 当前身份、买家企业、合同、已审核收货地和账户 |
| `GET /api/bootstrap` | `Bearer classroom-seller` | 当前身份、启用货源地和对应配送线路           |
| `GET /api/bootstrap` | `Bearer classroom-ops`    | 当前身份、演示买家和账户                     |

把以上课堂身份值放在 `Authorization` 请求头。三个身份均有 `identity` 和 `scenario.plannedTons`。金额字段用整数分，例如线路的 `freightFenPerTon` 为 `20000`，页面显示 200 元/吨。种子记录、建表 SQL 和查询分别见 [seed.json](server/seed.json)、[schema.sql](server/schema.sql) 和 [bootstrap.js](server/bootstrap.js)。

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

本目录可作为独立 GitHub 仓库发布，已附 [MIT 许可证](LICENSE) 和 [GitHub Actions 检查](.github/workflows/check.yml)。课堂 SQLite 文件和开发者工具私有配置由 Git 忽略。发布前可在干净克隆中运行 `pnpm install --frozen-lockfile`、`pnpm check`，再启动三个工作台抽验。
