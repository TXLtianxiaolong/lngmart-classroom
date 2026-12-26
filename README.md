# 易采气课堂 · 项目底座

你要和同学一起完成一笔 LNG 配送订单，从卖家发价到运营查账。

## 上课从这里开始

1. **[行业知识](docs/lng-research/README.md)**　观看《一车气的旅程》，试着画出卖家、买家和平台运营之间的交接。
2. **[学生任务卡](docs/student-tasks/README.md)**　先完成卖家发价、买家查价，再按顺序完成其余五项功能。

## 启动本地环境

准备 Node.js 24.15 或更高的 24.x 版本、pnpm 9.12.3 和浏览器。在项目根目录运行以下命令。

```sh
pnpm install --frozen-lockfile
pnpm dev
```

保持终端运行，打开 [卖家后台](http://127.0.0.1:3000/?page=sources)、[买家 H5](http://127.0.0.1:3000/buyer/) 或 [运营后台](http://127.0.0.1:3000/?page=ops-accounts)。三个角色共用一个本地服务和同一份数据，可从顶部切换。

首次启动会创建演示企业、合同、地点、线路和零余额账户。请只填写虚构资料。[交易需求与验收](openspec/changes/define-lng-delivery/design.md)覆盖报价、到账、下单、交货、确认和查账。

本地演示时，卖家选启海发布 3,800 元/吨的有效报价，运营给课堂买家 A 登记 80,000 元，买家在太仓站选价下单 20 吨。卖家接单、开始配送，填车次、实装 20 吨、实收 19.9 吨及两份凭证原件引用。买家确认后卖家最终确认，运营按订单号核对 80,000 元扣款。凭证原件由双方线下保管，课堂页面记录引用文本。

重启会保留 `data/classroom.sqlite` 中的练习记录。另做一轮练习时，用 `CLASSROOM_DB_PATH` 指向新库。通过 `PORT` 换端口时，以启动终端显示的地址为准，数据库不会随之切换。

## 开始开发

打开仓库根目录，让 AI 先读 [AGENTS.md](AGENTS.md) 和[学生任务卡](docs/student-tasks/README.md)。页面、源码和测试入口见[开发指引](engineering/development-standards.md#按任务查找开发入口)。

---

[工程资料](engineering/README.md) · [MIT 许可证](LICENSE)
