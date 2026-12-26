import assert from 'node:assert/strict';
import { findIdentity } from '../server/bootstrap.js';
import { transaction } from '../server/trade/commands.js';
import { applyWorkflow } from '../server/trade/fulfillment.js';
import { getOrder, saveOrder } from '../server/trade/store.js';

// 虚构 1 × 1 PNG。测试仅核对归属、输入和授权，不依赖外部图片。
export const imageUrl =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+yPVUAAAAASUVORK5CYII=';

export async function evidence(f, order, kind, role = 'seller') {
  const result = await f.post(role, '/orders/' + order.id + '/evidence', {
    kind,
    name: kind + '.png',
    dataUrl: imageUrl,
  });
  return result.id;
}

export async function begin(f, order) {
  const accepted = await f.act('seller', order, 'accept');
  return f.act('seller', accepted, 'start');
}

export async function loadBody(f, order, loadedKg = 20000) {
  return {
    loadedKg,
    settlementKg: loadedKg,
    vehicleNo: '苏E测试1',
    tripNo: '课堂001',
    evidenceId: await evidence(f, order, 'load'),
  };
}

export async function load(f, order, loadedKg = 20000) {
  return f.act('seller', order, 'load', await loadBody(f, order, loadedKg));
}

export async function dispatch(f, order, loadedKg = 20000) {
  const loaded = await load(f, await begin(f, order), loadedKg);
  const ready =
    loaded.progress === 'EXTRA' ? await f.act('buyer', loaded, 'approve-extra') : loaded;
  return f.act('seller', ready, 'dispatch');
}

export async function fulfill(f, order, unloadedKg = 20000) {
  return f.act('seller', order, 'fulfill', {
    unloadedKg,
    evidenceId: await evidence(f, order, 'unload'),
  });
}

export async function deliver(f, order, loadedKg = 20000, unloadedKg = loadedKg) {
  return fulfill(f, await dispatch(f, order, loadedKg), unloadedKg);
}

export async function propose(f, order, overrides = {}) {
  return f.act('seller', order, 'propose-termination', {
    deliveredKg: 12000,
    billedKg: 12000,
    basis: '按双方确认的实际卸货量核算',
    buyerFeeFen: 200000,
    sellerFeeFen: 0,
    feeReason: '滞留费',
    evidenceId: await evidence(f, order, 'termination'),
    ...overrides,
  });
}

export async function interrupted(f) {
  const dispatched = await dispatch(f, await f.order());
  return f.act('seller', dispatched, 'report-issue', {
    reason: '到站后仅卸 12 吨',
    deliveredKg: 12000,
    evidenceId: await evidence(f, dispatched, 'issue'),
  });
}

export async function terminate(f) {
  const plan = await propose(f, await interrupted(f));
  const confirmed = await f.act('buyer', plan, 'approve-termination');
  return f.act('seller', confirmed, 'confirm-termination');
}

export function request(f, role, order, action, body = {}) {
  return f.api(role, '/orders/' + order.id + '/' + action, {
    expectedVersion: order.version,
    ...body,
  });
}

export async function refused(f, role, order, action, body = {}) {
  const response = await request(f, role, order, action, body);
  assert.ok(
    response.status >= 400 && response.status < 500,
    action + ' ' + JSON.stringify(response),
  );
  return response.data.error;
}

export function movement(f, order, type) {
  return f.db
    .prepare('SELECT * FROM ledger_entries WHERE order_id=? AND type=? ORDER BY id')
    .all(order.id, type);
}

export async function balance(f) {
  return (await f.api('buyer', '/bootstrap')).data.account;
}

// 在所有关联更新写入后、外层提交前模拟中断，再由测试复跑同一个 HTTP 动作。
export function interruptedCommit(f, role, order, action, body = {}) {
  const { db } = f;
  const snapshot = () =>
    [
      'orders',
      'accounts',
      'ledger_entries',
      'order_holds',
      'settlements',
      'adjustments',
      'evidence',
    ].map((table) => db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all());
  const before = snapshot();
  const ctx = {
    db,
    identity: findIdentity(db, 'Bearer classroom-' + role),
    action,
    body,
    now: new Date(f.now()).toISOString(),
  };
  assert.throws(
    () =>
      transaction(db, () => {
        const stored = getOrder(db, order.id);
        applyWorkflow(ctx, stored);
        saveOrder(ctx, stored, action);
        throw new Error('模拟提交中断');
      }),
    /模拟提交中断/,
  );
  assert.deepEqual(snapshot(), before);
}
