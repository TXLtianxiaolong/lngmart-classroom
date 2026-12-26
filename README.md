# 易采气课堂 · LNG 配送交易

你要和同学一起完成一笔 LNG 配送订单，从卖家发价到运营查账。

## 上课从这里开始

1. **[行业知识](docs/lng-research/README.md)**　观看《一车气的旅程》，试着画出卖家、买家和平台运营之间的交接。
2. **[学生任务卡](docs/student-tasks/README.md)**　先完成卖家发价、买家查价，再按顺序完成其余五项功能。
3. **[三角色实操](docs/trade-guide.md)**　从零余额开始走一遍报价、下单、交割和对账。查看[验收记录和页面截图](docs/trade-acceptance.md)。

## 启动本地环境

准备 Node.js 24.15 或更高的 24.x 版本、pnpm 9.12.3 和浏览器。在项目根目录运行以下命令。

```sh
pnpm install --frozen-lockfile
pnpm dev
```

保持终端运行，打开 [卖家后台](http://127.0.0.1:3000/?page=sources)、[买家 H5](http://127.0.0.1:3000/buyer/) 或 [运营后台](http://127.0.0.1:3000/?page=ops-accounts)。三个角色共用一个本地服务和同一份数据，可从顶部切换。

首次启动会创建演示企业、合同、地点、线路和零余额账户。进入[发布报价](http://127.0.0.1:3000/?page=seller-quotes)开始练习。交易和凭证会保存在本地数据库中，请只填写虚构资料。

重启会保留 `data/classroom.sqlite` 中的练习记录。另做一轮练习时，用 `CLASSROOM_DB_PATH` 指向新库。通过 `PORT` 换端口时，以启动终端显示的地址为准，数据库不会随之切换。

## 开始开发

运行 `pnpm check` 做常规检查，安装 Chrome 后用 `pnpm test:e2e` 验证三方交易。运行 `pnpm coverage` 复测两组测试和覆盖率。详见[交易回归测试报告](docs/trade-test-report.md)。

打开仓库根目录，让 AI 先读 [AGENTS.md](AGENTS.md) 和[学生任务卡](docs/student-tasks/README.md)。页面、源码和测试入口见[开发指引](engineering/development-standards.md#按任务查找开发入口)。

---

[工程资料](engineering/README.md) · [MIT 许可证](LICENSE)
