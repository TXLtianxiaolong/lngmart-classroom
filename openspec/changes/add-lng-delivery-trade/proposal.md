# Proposal

## Why

课堂三个角色已有基础资料，但交易入口无法办理配送。需要让一笔订单从本站查价走到可复核的扣款，并处理拒单、凭证退回和超装补款。

## What Changes

- 启用卖家发价、买家选站下单、运营到账，冻结预计货款。卖家可接单或说明原因拒单并释放冻结。
- 买家上传卸货磅单，卖家汇总两地凭证，买家能退回补正并保留历史。按装结算，买家先确认，卖家最终确认。余额不足时补款后继续。
- 运营按单只读复算，覆盖实装 19.8、20、20.5 吨三种金额，重试不重复记账。
- 范围以仓库 docs 中 V2.2 及任务卡 01–06 为准。排除自提、车辆调度、银行直连和自动取消。

## Capabilities

### New Capabilities

- `lng-delivery-trade`：配送报价、订单、双方取证交割与企业预付款核算。

### Modified Capabilities

- `classroom-foundation`：将原六个占位入口改为可操作页面，保留地址、角色切换和目录权限。

## Impact

涉及 server 的 SQLite 迁移、同源交易接口、web 后台与 buyer H5、tests、课堂指引。与 prepare-classroom-development-kit 中的菜单占位要求重叠，合并前核对顺序，避免旧规格覆盖交易入口。详见 api.md。
