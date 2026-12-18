# 发布只读演示

从独立 Git 仓库发布源码时，保留 [MIT 许可证](../LICENSE)、[OpenSpec 规格](../openspec/specs/) 和锁文件。先在空目录克隆并运行 `pnpm install --frozen-lockfile` 与 `pnpm check`，再点验三个角色。真实交易需要另行实现身份认证、权限、资金写入和审计，本项目的公开令牌只用于虚构演示数据。

## 启动网页和查询服务

用 Node.js 24.15 或更高的 24.x、pnpm 9.12.3 安装生产依赖并启动。示例服务绑定到本机，由公开 HTTPS 入口反向代理。

```sh
pnpm install --prod --frozen-lockfile
HOST=127.0.0.1 PORT=3000 CLASSROOM_DB_PATH=/var/lib/lngmart-classroom/demo.sqlite pnpm start
```

部署进程需要对 SQLite 所在目录有读写权限。服务首次启动会创建数据库并写入演示数据，后续重启复用该文件。保留持久卷，升级前备份旧库。公开演示使用专用空库生成数据，避免将同学的练习库或其他客户库挂到公开实例。

将同一站点下的后台 `/`、买家 H5 `/buyer/`、静态资源和 `/api/` 请求交给同一个服务，保留原路径、查询参数和 `Authorization` 请求头。两个网页入口都从站点根路径请求 API。代理应保留服务返回的状态码，避免将 H5、脚本或未知 API 请求统一改写为后台首页。

## 浏览器复核

1. 访问 `/api/health`，确认返回 `{"status":"ok"}`。分别在浏览器标签页打开 `/` 和 `/buyer/`。
2. 在后台核对卖家的 RTE-001 线路和运营的企业账户。在买家 H5 的「资料」核对相同企业、余额和收货地。直接打开 `/buyer/?page=address-detail&id=address-01` 再刷新，确认仍能查看太仓课堂收货站。
3. 确认发布报价、订单履约、到账登记、资金流水四个后台菜单和买家的 `/buyer/?page=quotes`、`/buyer/?page=orders` 两页均显示「待实现」。刷新企业账户，确认余额未变。

## 地图与地址

后台与买家 H5 使用随依赖安装的 Leaflet 与在线 OpenStreetMap 底图。两端都从 `location` 读取 WGS84 坐标。演示站名、门牌和线路均为虚构，示意坐标不可用于调度。线路图画两端直线，运费单独按数据库字段展示。底图加载失败时仍可查看记录、坐标和可用标记。地图组件含有 Leaflet 的 [BSD-2-Clause 许可证](https://github.com/Leaflet/Leaflet/blob/v1.9.4/LICENSE)。

公开预览保留 OpenStreetMap 署名与正常的浏览器 Referer。访问量较大的实例应按自身流量与服务要求更换 [地图组件](../web/location-map.js) 的切片服务及署名。部署时核对服务商的使用和缓存政策。 [OpenStreetMap 切片政策](https://operations.osmfoundation.org/policies/tiles/)
