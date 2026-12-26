// 任务 06 查账：GET /api/ledger、/api/ledger/export、/api/reconciliation、/api/accounts 与账户停用/恢复。
// 接入方式（统一签名详见 server/trading/router.js 顶部注释）：
//   owns(path, method)：纯函数，返回本模块是否认领该路径；认领后 router 先做
//     写方法 READ_ONLY 403 与无/坏 token 401，再调 handle。
//   async handle(context)：context = { db, request, response, path, query, identity,
//     settings, sendJson, sendError }；sendJson(status, payload, headers?) 与
//     sendError(status, code, message, headers?) 已绑定 response。处理完成返回 true，
//     路径细节不匹配返回 null 落底座 404；抛 TradingError 由 router 统一转错误格式。
// 复用 server/trading/helpers.js：writeTransaction（BEGIN IMMEDIATE）、idempotentReply、
//   assertTransition / transitionOrReplay、appendOrderEvent、moneyFen、overTolerance、
//   withinLoadCap；输入校验复用 server/catalog.js 的 readBody/fields/text。
// 本桩阶段不认领任何路径、不新增端点，保持底座 404 行为。

export function owns() {
  return false;
}

export async function handle() {
  return null;
}
