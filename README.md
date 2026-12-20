# 易采气课堂 · 项目底座

你要和同学一起完成一笔 LNG 配送订单，从卖家发价到运营查账。

## 上课从这里开始

1. **[行业知识](docs/lng-research/README.md)**　观看《一车气的旅程》，试着画出卖家、买家和平台运营之间的交接。
2. **[学生任务卡](docs/student-tasks/README.md)**　从发价开始，按六段任务开发，用同一笔订单核对履约与结算。

## 启动本地环境

准备 Node.js 24.15 或更高的 24.x 版本、pnpm 9.12.3 和浏览器。在项目根目录运行以下命令。

```sh
pnpm install --frozen-lockfile
pnpm dev
```

保持终端运行，打开 [卖家后台](http://127.0.0.1:3000/?page=sources)、[买家 H5](http://127.0.0.1:3000/buyer/) 或 [运营后台](http://127.0.0.1:3000/?page=ops-accounts)。三个角色共用一个本地服务和同一份数据，可从顶部切换。

首次启动会创建演示企业、合同、地点、线路和零余额账户。交易菜单显示「待实现」，留给你设计和开发。请只填写虚构资料。

重启会保留 `data/classroom.sqlite` 中的练习记录。另做一轮练习时，用 `CLASSROOM_DB_PATH` 指向新库。通过 `PORT` 换端口时，以启动终端显示的地址为准，数据库不会随之切换。

## 开始开发

打开仓库根目录，让 AI 先读 [AGENTS.md](AGENTS.md) 和[学生任务卡](docs/student-tasks/README.md)。第一项任务是让卖家发布一条报价，买家在 H5 查到。先用 OpenSpec 确认需求、角色和验收条件，再开始写代码。

---

[工程资料](engineering/README.md) · [MIT 许可证](LICENSE)
