// 任务 05 结算模块（add-settlement-module）：
//   POST /api/orders/:id/confirm-receipt     买家确认收货（记录补差授权，冻结不变）
//   POST /api/orders/:id/confirm-settlement  卖家最终确认（单事务 U3 结算 + 差额分支 + DEDUCT）
//   POST /api/orders/:id/proxy-confirm       运营代确认（停滞处置，不产生补差授权）
//   POST /api/orders/:id/force-settle        运营强制结算（停滞处置，可 mode=CAP）
// 横切（READ_ONLY 403 / 401）由 router 统一完成；本模块只管角色 403 FORBIDDEN_ROLE、
// 归属 404、状态 409、业务 422。金额一律整数分、重量一律整数 kg。
//
// 差额规则（R5.3/R5.4）：
//   结算 ≤ 冻结 → 全额释放 frozen、只扣 settled，差额回可用；
//   结算 > 冻结 → 买家亲自确认含授权 ∧ 可用 ≥ 补差 → 自动补差（DEDUCT 留痕补差额）；
//   否则（可用不足 / 代确认无授权）→ mode=CAP 封顶（settled=frozen、waived 留痕）
//   或阻断 422 附缺口与封顶/补款选项（订单保持待卖家确认 + 待补款派生标记）。
// 幂等（R5.2）：重复最终确认/强制结算走状态重放返回首次结果，
// 部分唯一索引 ledger_one_deduct_per_order 兜底一单一 DEDUCT；账务不为负（CHECK 兜底）。

import { fields, readBody } from '../catalog.js';
import { accountQuery, appendLedger } from './funds.js';
import { currentFulfillment } from './fulfillment.js';
import {
  TradingError,
  appendOrderEvent,
  moneyFen,
  overTolerance,
  transitionOrReplay,
  writeTransaction,
} from './helpers.js';
import { derivedFlags, findOrderForParty, orderView } from './orders.js';

const actionPath =
  /^\/api\/orders\/([a-zA-Z0-9_-]+)\/(confirm-receipt|confirm-settlement|proxy-confirm|force-settle)$/;

export function owns(path, method) {
  return method === 'POST' && actionPath.test(path);
}

export async function handle(context) {
  const match = actionPath.exec(context.path);
  if (!match || context.request.method !== 'POST') return null;
  try {
    const orderId = match[1];
    const action = match[2];
    if (action === 'confirm-receipt') return confirmReceipt(context, orderId, false);
    if (action === 'proxy-confirm') return confirmReceipt(context, orderId, true);
    // 最终确认/强制结算可选 body { mode: 'CAP' }（封顶结算）。
    const mode = await readMode(context.request);
    return settle(context, orderId, action, mode);
  } catch (error) {
    // 带补充数据的业务错误（余额不足/未授权附缺口与封顶/补款选项）：
    // 保持 { error: { code, message } } 基本格式，附加字段便于页面直接展示。
    if (error instanceof TradingError && error.details) {
      context.sendJson(error.status, {
        error: { code: error.code, message: error.message, ...error.details },
      });
      return true;
    }
    throw error;
  }
}

function requireRole(identity, role, message) {
  // 本模块 spec：替对方确认统一 403 FORBIDDEN_ROLE。
  if (identity.role !== role) throw new TradingError(403, 'FORBIDDEN_ROLE', message);
}

// 金额分 → 元文案（整数运算，避免浮点误差），用于授权/缺口提示。
function yuanText(amountFen) {
  const yuan = Math.trunc(amountFen / 100);
  const cents = amountFen % 100;
  return cents === 0 ? String(yuan) : yuan + '.' + String(cents).padStart(2, '0');
}

// 可选结算模式：无正文视为常规确认；有正文只认 { mode: 'CAP' }。
async function readMode(request) {
  if (!request.headers['content-type']) return null;
  const data = await readBody(request);
  fields(data, ['mode']);
  if (data.mode == null) return null;
  if (data.mode !== 'CAP')
    throw new TradingError(422, 'VALIDATION_FAILED', 'mode 仅支持 CAP（封顶结算）。');
  return 'CAP';
}

// ---------- 1.1 买家确认收货 / 3.1 运营代确认 ----------

// 确认页数据：合同口径、实装/实收、超差值与百分比、两种口径金额对照、
// 预计扣款（= 结算金额）与补差授权额；超差单返回二次确认要求（前端弹窗）。
function receiptConfirmation(db, row) {
  const fulfillment = currentFulfillment(db, row.id);
  const price = row.unit_price_fen_per_ton;
  const loadedKg = fulfillment?.loadedKg ?? null;
  const unloadedKg = fulfillment?.unloadedKg ?? null;
  const settlementAmountFen = row.settlement_kg != null ? moneyFen(price, row.settlement_kg) : null;
  let differenceKg = null;
  let differenceBp = null;
  let over = false;
  if (loadedKg != null && unloadedKg != null) {
    differenceKg = Math.abs(loadedKg - unloadedKg);
    const basisKg = row.settlement_basis === 'LOADED_WEIGHT' ? loadedKg : unloadedKg;
    over = overTolerance(loadedKg, unloadedKg, basisKg, row.tolerance_bp);
    // 偏差百分比（基点，四舍五入）：整数商与余数实现，避免浮点。
    const product = differenceKg * 10000;
    const remainder = product % basisKg;
    differenceBp = (product - remainder) / basisKg + (remainder * 2 >= basisKg ? 1 : 0);
  }
  const topUpFen =
    settlementAmountFen != null ? Math.max(0, settlementAmountFen - row.frozen_fen) : 0;
  return {
    settlementBasis: row.settlement_basis,
    settlementSource: row.settlement_source,
    toleranceBp: row.tolerance_bp,
    settlementKg: row.settlement_kg ?? null,
    unitPriceFenPerTon: price,
    loadedKg,
    unloadedKg,
    loadedAmountFen: loadedKg != null ? moneyFen(price, loadedKg) : null,
    unloadedAmountFen: unloadedKg != null ? moneyFen(price, unloadedKg) : null,
    differenceKg,
    differenceBp,
    overTolerance: over,
    frozenFen: row.frozen_fen,
    settlementAmountFen,
    expectedDeductFen: settlementAmountFen,
    topUpFen,
    topUpAuthorizedFen: row.top_up_authorized_fen ?? null,
    secondConfirmationRequired: over,
    authorizationNote:
      topUpFen > 0
        ? '预计扣款含补差 ' + yuanText(topUpFen) + ' 元，买家确认即授权从可用余额补扣。'
        : null,
  };
}

function receiptReply(db, orderId) {
  const row = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
  return {
    order: orderView(row),
    confirmation: receiptConfirmation(db, row),
    flags: derivedFlags(db, row),
  };
}

// 买家确认收货（proxy=false）与运营代确认（proxy=true）共用：
// 状态 → PENDING_SELLER_CONFIRM，冻结与资金全程不变；买家确认记录补差授权额
// （结算 ≤ 冻结时为 0），代确认不产生授权（top_up_authorized_fen 保持 NULL）。
function confirmReceipt({ db, identity, sendJson }, orderId, proxy) {
  const body = writeTransaction(db, () => {
    const order = findOrderForParty(db, orderId, identity);
    requireRole(
      identity,
      proxy ? 'ops' : 'buyer',
      proxy ? '仅运营可代确认收货（停滞处置）。' : '仅买家可确认收货，不能替对方确认。',
    );
    const transition = transitionOrReplay(
      order,
      proxy ? 'proxy-confirm' : 'confirm-receipt',
      identity.role,
    );
    // 重复确认重放：返回 200 当前结果，不重复写事件、不改授权。
    if (transition.replay) return receiptReply(db, orderId);

    // 凭装卸凭证确认：装货净重必备，配送模式还需买家卸货净重（自提仅装货，R8.4）。
    const fulfillment = currentFulfillment(db, orderId);
    if (
      fulfillment?.loadedKg == null ||
      (order.pickup_mode === 'DELIVERY' && fulfillment.unloadedKg == null)
    )
      throw new TradingError(409, 'WEIGHT_TICKET_MISSING', '装卸磅单凭证不全，暂不能确认收货。');
    if (order.settlement_kg == null)
      throw new TradingError(
        409,
        'SETTLEMENT_NOT_SUBMITTED',
        '卖家尚未提交结算量，暂不能确认收货。',
      );

    const confirmation = receiptConfirmation(db, order);
    const topUpAuthorizedFen = proxy ? null : confirmation.topUpFen;
    const now = new Date().toISOString();
    db.prepare(
      'UPDATE orders SET status = ?, top_up_authorized_fen = ?, updated_at = ? WHERE id = ?',
    ).run(transition.toStatus, topUpAuthorizedFen, now, orderId);
    appendOrderEvent(db, {
      orderId,
      actorId: identity.id,
      actorRole: identity.role,
      action: transition.event,
      fromStatus: transition.fromStatus,
      toStatus: transition.toStatus,
      detail: {
        settlementKg: order.settlement_kg,
        settlementAmountFen: confirmation.settlementAmountFen,
        frozenFen: order.frozen_fen,
        topUpAuthorizedFen,
        overTolerance: confirmation.overTolerance,
        fulfillmentVersion: fulfillment.version,
      },
    });
    return receiptReply(db, orderId);
  });
  sendJson(200, body);
  return true;
}

// ---------- 1.2/2.1/2.2 最终确认 / 3.2 强制结算 ----------

// 结算结果视图：全部取自落库数据（订单 + 唯一 DEDUCT 流水），
// 重放与首次结果一致，不随后续账户变动漂移。
function settlementReply(db, orderId) {
  const row = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
  const deduct = db
    .prepare("SELECT * FROM ledger_entries WHERE order_id = ? AND type = 'DEDUCT'")
    .get(orderId);
  return {
    order: orderView(row),
    settlement: {
      settlementKg: row.settlement_kg,
      unitPriceFenPerTon: row.unit_price_fen_per_ton,
      settlementAmountFen: moneyFen(row.unit_price_fen_per_ton, row.settlement_kg),
      frozenFen: row.frozen_fen,
      settledFen: row.settled_fen,
      waivedFen: row.waived_fen,
      topUpFen: Math.max(0, (row.settled_fen ?? 0) - row.frozen_fen),
      deduct: deduct
        ? {
            id: deduct.id,
            amountFen: deduct.amount_fen,
            releasedFen: deduct.released_fen,
            balanceAfterFen: deduct.balance_after_fen,
            settlementKg: deduct.settlement_kg,
            unitPriceFenPerTon: deduct.unit_price_fen_per_ton,
            note: deduct.note,
          }
        : null,
    },
    flags: derivedFlags(db, row),
  };
}

// 卖家最终确认（confirm-settlement）与运营强制结算（force-settle）共用单事务：
// settled = U3(结算量 × 到站价) → 差额分支 → DEDUCT（released_fen = frozen 全额、
// 结算量/单价冗余、余额快照）→ orders(COMPLETED, settled_fen, waived_fen) + 事件。
// 强制结算按买家已确认的结算量执行，账务与最终确认完全一致（R5.7）。
function settle({ db, identity, sendJson }, orderId, action, mode) {
  const force = action === 'force-settle';
  const body = writeTransaction(db, () => {
    const order = findOrderForParty(db, orderId, identity);
    requireRole(
      identity,
      force ? 'ops' : 'seller',
      force ? '仅运营可强制结算（停滞处置）。' : '仅卖家可最终确认，不能替对方确认。',
    );
    const transition = transitionOrReplay(order, action, identity.role);
    // 重复最终确认/强制结算重放：只扣一次款，返回首次结果（R5.2）。
    if (transition.replay) return settlementReply(db, orderId);
    if (order.settlement_kg == null)
      throw new TradingError(409, 'SETTLEMENT_NOT_SUBMITTED', '缺少已确认的结算量，暂不能结算。');

    const account = db.prepare('SELECT id FROM accounts WHERE buyer_id = ?').get(order.buyer_id);
    if (!account) throw new TradingError(404, 'NOT_FOUND', '买家资金账户不存在，请联系运营。');
    const funds = accountQuery(db, account.id);

    const settlementAmountFen = moneyFen(order.unit_price_fen_per_ton, order.settlement_kg);
    const frozenFen = order.frozen_fen;
    const topUpFen = Math.max(0, settlementAmountFen - frozenFen);
    let settledFen;
    let waivedFen = 0;
    let autoTopUpFen = 0;
    let branch = 'STANDARD';
    if (topUpFen === 0) {
      // R5.3：结算 ≤ 冻结，全额释放、只扣 settled，差额回可用。
      settledFen = settlementAmountFen;
    } else {
      // R5.4：结算 > 冻结。买家亲自确认含足额授权 ∧ 可用 ≥ 补差 → 自动补差；
      // 代确认 top_up_authorized_fen 为 NULL，即使可用充足也不自动补差。
      const authorized =
        order.top_up_authorized_fen != null && order.top_up_authorized_fen >= topUpFen;
      if (authorized && funds.availableFen >= topUpFen) {
        settledFen = settlementAmountFen;
        autoTopUpFen = topUpFen;
        branch = 'AUTO_TOP_UP';
      } else if (mode === 'CAP') {
        // 封顶结算：settled = frozen，放弃超额部分 waived 留痕。
        settledFen = frozenFen;
        waivedFen = topUpFen;
        branch = 'CAP';
      } else {
        // 阻断：事务回滚，资金与冻结不变；订单保持待卖家确认，
        // 待补款标记与缺口由 derivedFlags / 本错误详情派生展示，补款后可重试。
        const shortfallFen = authorized ? topUpFen - funds.availableFen : topUpFen;
        const error = authorized
          ? new TradingError(
              422,
              'INSUFFICIENT_BALANCE',
              '可用余额 ' +
                yuanText(funds.availableFen) +
                ' 元，补差额 ' +
                yuanText(topUpFen) +
                ' 元，缺口 ' +
                yuanText(shortfallFen) +
                ' 元。可封顶结算放弃超额，或等待运营登记补款后重试。',
            )
          : new TradingError(
              422,
              'TOP_UP_NOT_AUTHORIZED',
              '本单补差未获买家授权（运营代确认不产生授权），补差额 ' +
                yuanText(topUpFen) +
                ' 元不能自动补扣。可封顶结算放弃超额，或等待买家补款并授权后重试。',
            );
        error.details = {
          availableFen: funds.availableFen,
          frozenFen,
          settlementAmountFen,
          topUpFen,
          shortfallFen,
          options: ['CAP', 'WAIT_TOP_UP'],
          guidance: authorized
            ? '请选择封顶结算（mode=CAP），或联系运营登记补款补足缺口后重试。'
            : '请选择封顶结算（mode=CAP），或等待买家补款；代确认单不能自动补差。',
        };
        throw error;
      }
    }

    const note =
      branch === 'CAP'
        ? '封顶结算扣款：' + order.order_no + '（放弃超额 ' + yuanText(waivedFen) + ' 元）'
        : (force ? '强制结算扣款：' : '结算扣款：') +
          order.order_no +
          (autoTopUpFen > 0 ? '（含自动补差 ' + yuanText(autoTopUpFen) + ' 元）' : '');
    // 一单一 DEDUCT（部分唯一索引兜底）：released_fen = 本单冻结全额，
    // total −= settled、reserved −= frozen；余额快照 balance_after_fen。
    const { id: ledgerId, balanceAfterFen } = appendLedger(db, {
      accountId: account.id,
      type: 'DEDUCT',
      amountFen: settledFen,
      operatorId: identity.id,
      orderId,
      releasedFen: frozenFen,
      settlementKg: order.settlement_kg,
      unitPriceFenPerTon: order.unit_price_fen_per_ton,
      note,
    });
    const now = new Date().toISOString();
    db.prepare(
      'UPDATE orders SET status = ?, settled_fen = ?, waived_fen = ?, updated_at = ? WHERE id = ?',
    ).run(transition.toStatus, settledFen, waivedFen, now, orderId);
    appendOrderEvent(db, {
      orderId,
      actorId: identity.id,
      actorRole: identity.role,
      action: transition.event,
      fromStatus: transition.fromStatus,
      toStatus: transition.toStatus,
      detail: {
        settlementKg: order.settlement_kg,
        settlementAmountFen,
        frozenFen,
        settledFen,
        waivedFen,
        topUpFen: autoTopUpFen,
        branch,
        releasedFen: frozenFen,
        ledgerId,
        balanceAfterFen,
      },
    });
    return settlementReply(db, orderId);
  });
  sendJson(200, body);
  return true;
}
