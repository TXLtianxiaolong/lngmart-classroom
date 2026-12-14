# 发布只读演示

从独立 Git 仓库发布源码时，保留 [MIT 许可证](../LICENSE)、[OpenSpec 规格](../openspec/specs/) 和锁文件。先在空目录克隆并运行 `pnpm install --frozen-lockfile` 与 `pnpm check`，再点验三个角色。真实交易需要另行实现身份认证、权限、资金写入和审计，本项目的公开令牌只用于虚构演示数据。

## 启动网页和查询服务

用 Node.js 24.15 或更高的 24.x、pnpm 9.12.3 安装生产依赖并启动。示例服务绑定到本机，由公开 HTTPS 入口反向代理。

```sh
pnpm install --prod --frozen-lockfile
HOST=127.0.0.1 PORT=3000 CLASSROOM_DB_PATH=/var/lib/lngmart-classroom/demo.sqlite pnpm start
```

部署进程需要对 SQLite 所在目录有读写权限。服务首次启动会创建数据库并写入演示数据，后续重启复用该文件。保留持久卷，升级前备份旧库。访问 `GET /api/health` 检查服务，再用浏览器检查卖家地点、线路和运营账户。公开演示使用专用空库生成数据，避免将同学的练习库或其他客户库挂到公开实例。

## 地图与地址

网页使用随包提供的 Leaflet 与在线 OpenStreetMap 底图。地点坐标采用 WGS84。演示站名、门牌和线路均为虚构，示意坐标不可用于调度。线路图画两端直线，运费单独按数据库字段展示。底图加载失败时仍可查看记录、坐标和可用标记。地图组件含有 Leaflet 的 [BSD-2-Clause 许可证](https://github.com/Leaflet/Leaflet/blob/v1.9.4/LICENSE)。

公开预览保留 OpenStreetMap 署名与正常的浏览器 Referer。访问量较大的实例应按自身流量与服务要求更换 [地图组件](../web/location-map.js) 的切片服务及署名。部署时核对服务商的使用和缓存政策。 [OpenStreetMap 切片政策](https://operations.osmfoundation.org/policies/tiles/)

## 微信小程序

在微信开发者工具导入 `miniapp/`，选择有权限的 AppID，并将 [服务地址](../miniapp/config.js) 指向实例的 HTTPS 域名。在微信后台配置 `request` 合法域名，用模拟器和真机核对报价、收货地详情和微信地图，再走自己的小程序上传与审核流程。收货地导航和预览使用单独保存的 GCJ-02 坐标。 [微信小程序网络配置](https://developers.weixin.qq.com/miniprogram/dev/framework/ability/network.html) · [wx.openLocation](https://developers.weixin.qq.com/miniprogram/dev/api/location/wx.openLocation.html)
