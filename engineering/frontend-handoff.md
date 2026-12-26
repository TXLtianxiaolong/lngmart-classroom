# 前端协作状态

交易页面已注册以下静态资源。

- `/features/trade-values.js`
- `/features/trade-client.js`
- `/features/trade-ui.js`
- `/features/trade-pages.js`
- `/features/trade-buyer.js`
- `/features/trade-orders.js`
- `/trade.css`

当前 JSON 契约已对照 `server/trade.js`，quotes、orders、order、account、deposit、entries/accounts 返回包与字段兼容。状态使用后端六个枚举。附件头 `X-File-Name` 为 encodeURIComponent 编码。前端支持 `deliveryRegion` 对象。

已确认 `saveFulfillment` 接受未填写吨数为 null，正式提交仍由服务端校验完整性。

前端工作已完成并交付集成验收。新增纯函数、请求及接线测试位于 `tests/trade-ui.test.js`，操作说明位于 `engineering/trade-user-guide.md`。最新执行 6 个测试全部通过，相关前端模块和测试 ESLint 通过，相关文件 Prettier 通过。

额外修复了以下恢复行为。

- 换站查询使用序列检查，迟到响应不能重新展示旧站报价。
- 下单使用原请求标识核对结果，刷新后保留恢复入口。初始查价失败时仍显示核对入口，错误请求返回已知业务拒绝后允许开始新采购。
- 浏览器存储中的无效下单缓存会清除，身份及请求仍由服务端校验。
- 装卸附件先完整校验所选文件，分批上传中途失败时仍展示成功保存的附件，重量输入保留。保存、上传、删除与提交之间有进行中互斥。
- 资金流水重新查询时清除旧账户余额，失败不混用旧余额。

前后端集成、浏览器主流程和质量检查结果见[交易验证记录](trade-verification.md)。
