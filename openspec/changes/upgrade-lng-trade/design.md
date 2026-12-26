# 设计

本变更在 [原版交易约定](../define-lng-delivery/api.md) 上扩展，下述约定取代初版仅按装计量、仅记录文本的限制。

## 业务与接口

1. 买家提交前以企业 ID 在当前标签页保存请求。只有本企业买家在 GET /api/trade 中可取得订单 requestId。结果未知时先查本企业订单，未查到可用原编号重试，明确另购才新建编号。会话存储不可写时阻止提交。关闭标签页后无法靠此机制恢复。
2. 卖家先通过 POST /api/proofs 上传装卸原件。文件先暂存，交货时按订单、下一版本及用途校验 loadFileId 和 unloadFileId，与交割记录一并生效。买卖双方读取已绑定的版本原件，运营只核账。识别走 POST /api/proofs/ocr，人工核对后才可填入。详见[识别说明](../../../engineering/proof-ocr.md)。
3. 本机配置凭证可通过 PUT /api/setup/metering 切换预置合同。买家下单带 settlementBasis，后端复核报价与合同。旧客户端省略此项只允许按装。数据库升级到 v5，order_metering 保存成交计量约定，v4 历史订单全部按装。单价按分每吨、重量按千克，整单四舍五入到分。
4. 运营提交 reverse、paymentNo 和 reason，服务端从原单取金额和企业。仅全额冲正，原编号不重用。原款曾发生补冻或当前可用额不足则拒绝。原流水、反向流水和操作原因可查。GET /api/trade 仅向运营返回 audit，对照账户、订单、最终版本和流水，旧库若缺期初流水会提示核查，不自动修账。
5. 运营按订单选择时间线，按实际写入顺序展示每次资金变化、剩余冻结和相关版本。企业普通到账未指定订单，不会被归到任意订单。

## 验证

在仓库根目录安装锁定依赖，按识别说明准备本地 Python 环境。安装 Chrome 后执行以下命令。浏览器测试用临时数据库及合成磅单，截图写入 output，不包含真实课堂数据。

```powershell
.\classroom.cmd check
npm install --prefix output/browser playwright-core --no-audit --no-fund
node scripts/browser/buyer-recovery.mjs
node scripts/browser/audit.mjs
node scripts/browser/weighbridge.mjs
```
