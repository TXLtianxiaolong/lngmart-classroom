import { findIdentity } from '../bootstrap.js';
import { CatalogError } from '../catalog.js';
import { TradingError } from './helpers.js';
import { owns as ownsQuotes, handle as handleQuotes } from './quotes.js';
import { owns as ownsFunds, handle as handleFunds } from './funds.js';
import { owns as ownsOrders, handle as handleOrders } from './orders.js';
import { owns as ownsFulfillment, handle as handleFulfillment } from './fulfillment.js';
import { owns as ownsSettlement, handle as handleSettlement } from './settlement.js';
import { owns as ownsDisputes, handle as handleDisputes } from './disputes.js';
import { owns as ownsReconciliation, handle as handleReconciliation } from './reconciliation.js';
import { owns as ownsUploads, handle as handleUploads } from './uploads.js';

// 交易模块集中分发器：server/index.js 只挂载一次 dispatchTrading。
// 后续每个模块只改自己的文件（owns + handle），不再改 index.js / router.js。
//
// 统一模块签名：
//   owns(path, method) -> boolean：纯函数，声明本模块认领的 API 路径与方法。
//     不得认领底座既有路径（/api/setup、/api/bootstrap、/api/health、/api/geocode、
//     /api/delivery-addresses、/api/source-sites、/api/routes）。
//   async handle(context) -> true | null：
//     context = { db, request, response, path, query, identity, settings, sendJson, sendError }
//       db        node:sqlite DatabaseSync（外键已开启）
//       request   原始 IncomingMessage（正文未读，用 helpers 复用的 readBody 读取）
//       response  原始 ServerResponse（一般无需直接操作）
//       path      去掉查询串的路径名
//       query     URLSearchParams
//       identity  findIdentity 结果 { id, role, subjectId, displayName, subjectName }
//       settings  { readOnly, setupKey, geocode }
//       sendJson(status, payload, headers?) / sendError(status, code, message, headers?)
//                 已绑定 response，直接调用即可
//     处理完成（已发响应）返回 true；路径细节不匹配返回 null，落底座 404。
//     抛 TradingError / CatalogError 由本分发器统一转 { error: { code, message } }。
//
// 横切约定（分发器已统一完成，模块不必重复）：
//   - 非 GET/HEAD 且 CLASSROOM_READ_ONLY=1 → 403 READ_ONLY；
//   - 无 token / 坏 token → 401 UNAUTHORIZED（带 WWW-Authenticate: Bearer）。
// 模块内继续校验：跨角色 403、非本主体 404、状态 409、业务校验 422。
// 关联写入用 helpers.writeTransaction（BEGIN IMMEDIATE）；幂等用 helpers.idempotentReply；
// 状态迁移用 helpers.assertTransition / transitionOrReplay + appendOrderEvent。

const modules = [
  [ownsQuotes, handleQuotes],
  [ownsFunds, handleFunds],
  [ownsOrders, handleOrders],
  [ownsFulfillment, handleFulfillment],
  [ownsSettlement, handleSettlement],
  [ownsDisputes, handleDisputes],
  [ownsReconciliation, handleReconciliation],
  [ownsUploads, handleUploads],
];

export function createTradingRouter(entries = modules) {
  return async function dispatchTrading(context) {
    const { db, request, path, settings, sendError } = context;
    const entry = entries.find(([owns]) => owns(path, request.method));
    if (!entry) return null;
    if (!['GET', 'HEAD'].includes(request.method) && settings.readOnly) {
      sendError(403, 'READ_ONLY', '当前实例仅供查看。');
      return true;
    }
    const identity = findIdentity(db, request.headers.authorization);
    if (!identity) {
      sendError(401, 'UNAUTHORIZED', '请选择有效的课堂身份。', { 'WWW-Authenticate': 'Bearer' });
      return true;
    }
    try {
      const handled = await entry[1]({ ...context, identity });
      return handled ?? null;
    } catch (error) {
      if (error instanceof TradingError || error instanceof CatalogError) {
        sendError(error.status, error.code, error.message);
        return true;
      }
      throw error;
    }
  };
}

export const dispatchTrading = createTradingRouter();
