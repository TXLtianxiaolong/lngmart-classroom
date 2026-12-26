# 交易接口契约

使用现有 Authorization。GET /api/trade 返回 JSON 对象（无包装），POST /api/trade 提交 JSON 对象，成功后刷新 GET 和 bootstrap。失败沿用 error.message。时间 ISO UTC，ID 字符串，金额整数分，重量整数 kg（页面吨），版本整数从 1 起。

GET 按角色返回相关数组，无关数组可省略。买家报价按可用站逐条返回，客户端按 addressId 过滤。账户和基础资料读 bootstrap。

- quotes 数组元素 {id,sourceId,sourceName,priceFenPerTon,expiresAt}，买家额外有 addressId, freightFenPerTon, deliveredFenPerTon。
- orders 数组元素 {id,buyerId,buyerName,sourceName,addressName,quoteId,weightKg,arrivalAt,deliveredFenPerTon,estimatedFen,reservedFen,status,cancelBy,version,records,settledFen}。status 直接中文 待接单/已接单/履约中/待买家确认/待更正/待卖家确认/已拒单/已取消/已完成。cancelBy 为 buyer/seller/null。version 初值0。records 元素 {version,trip,loadedKg,unloadedKg,loadProof,unloadProof,reason,buyerConfirmed,sellerConfirmed,amountFen}（运营仅返回 version, buyerConfirmed, sellerConfirmed, amountFen，用于按确认版本核账，不含原始交货凭证与退回说明）。凭证为可核对的凭证原件引用文本。运营也返回订单供补款关联。
- ledger 运营数组元素 {buyerId,buyerName,orderId,paymentNo,version,type,amountFen,createdAt}，type 中文 到账/冻结/补冻/解冻/扣款，金额正数。

POST 以 action 字段区分，成功返回 {id} 或 {ok:true}。各动作附加字段如下。

- quote — sourceId, priceFenPerTon, expiresAt
- deposit — buyerId, paymentNo, amountFen，可选 orderId 和 version 同时提供
- order — requestId, quoteId, addressId, deliveredFenPerTon, weightKg, arrivalAt
- accept / reject / cancel / dispatch / submit / return / confirm — 均提供 orderId, version。cancel 首方申请，对方同意。submit 另传 trip, loadedKg, unloadedKg, loadProof, unloadProof。return 另传 reason。confirm 按角色区分。
