import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { openClassroomDatabase } from '../server/database.js';
import { createClassroomServer } from '../server/index.js';
import * as trade from '../server/trade.js';

const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1]);
function fixture(t) {
  const db = openClassroomDatabase(':memory:');
  t.after(() => db.close());
  const buyer = trade.identity(db, 'Bearer classroom-buyer'),
    seller = trade.identity(db, 'Bearer classroom-seller'),
    ops = trade.identity(db, 'Bearer classroom-ops');
  function credit(amount = '100000', reference = 'PAY-1') {
    return trade.deposit(db, ops, {
      buyerId: 'buyer-01',
      paymentReference: reference,
      amountYuan: amount,
    });
  }
  function quote() {
    return trade.publishQuote(db, seller, {
      sourceSiteId: 'source-01',
      factoryPriceYuanPerTon: '3800',
      validUntil: '2099-12-31T12:00Z',
    }).quote;
  }
  function order(q = quote(), requestId = 'REQ-1', quantityTons = '20') {
    return trade.createOrder(db, buyer, {
      quoteId: q.id,
      deliveryAddressId: 'address-01',
      quantityTons,
      requestedArrivalAt: '2026-01-01T00:00+08:00',
      requestId,
    }).order;
  }
  function deliver(o, loaded = '20', unloaded = '19.9') {
    trade.orderAction(db, seller, o.id, 'accept');
    trade.orderAction(db, seller, o.id, 'start-delivery');
    const ids = ['loading', 'unloading'].map(
      (kind) =>
        trade.uploadAttachment(db, seller, o.id, kind, kind + '.png', 'image/png', png).attachment
          .id,
    );
    const saved = trade.saveFulfillment(db, seller, o.id, {
      draftVersion: trade.readOrder(db, seller, o.id).order.draftVersion,
      loadedTons: loaded,
      unloadedTons: unloaded,
      settlementTons: loaded,
      attachmentIds: ids,
    });
    return trade.orderAction(db, seller, o.id, 'submit-fulfillment', {
      draftVersion: saved.order.draftVersion,
    }).order;
  }
  return { db, buyer, seller, ops, credit, quote, order, deliver };
}
function version(f, o) {
  return trade.readOrder(f.db, f.seller, o.id).order.draftVersion;
}
function code(fn, value) {
  assert.throws(fn, (error) => error.code === value);
}

test('一次操作只取同一时刻，报价截止瞬间及北京时间午夜一致', (t) => {
  const f = fixture(t);
  const boundary = Date.parse('2026-12-26T16:00:00.000Z');
  let time = boundary - 1;
  let reads = 0;
  t.mock.method(Date, 'now', () => {
    reads += 1;
    return time;
  });
  f.credit();
  assert.equal(reads, 1);
  const depositTime = f.db.prepare('SELECT created_at FROM deposits').get().created_at;
  assert.equal(
    f.db.prepare("SELECT created_at FROM fund_entries WHERE type='DEPOSIT'").get().created_at,
    depositTime,
  );
  const q = trade.publishQuote(f.db, f.seller, {
    sourceSiteId: 'source-01',
    factoryPriceYuanPerTon: '3800',
    validUntil: '2026-12-27T00:00:00+08:00',
  }).quote;
  assert.equal(reads, 2);
  assert.equal(q.createdAt, '2026-12-26T15:59:59.999Z');
  f.db.prepare('UPDATE contracts SET expires_at=? WHERE id=?').run('2026-12-26', 'contract-01');
  const params = new URLSearchParams({ deliveryAddressId: 'address-01' });
  assert.equal(trade.listQuotes(f.db, f.buyer, params).quotes.length, 1);
  assert.equal(reads, 3);
  const before = f.order(q, 'AT-BEFORE');
  assert.equal(reads, 4);
  assert.equal(
    f.db.prepare('SELECT created_at FROM fund_entries WHERE order_id=?').get(before.id).created_at,
    before.createdAt,
  );
  time = boundary;
  assert.equal(trade.listQuotes(f.db, f.buyer, params).quotes.length, 0);
  code(() => f.order(q, 'AT-CUTOFF'), 'CONFLICT');
  assert.equal(reads, 6);
  const future = f.quote();
  assert.equal(reads, 7);
  assert.equal(trade.listQuotes(f.db, f.buyer, params).quotes.length, 0);
  code(() => f.order(future, 'AFTER-MIDNIGHT'), 'CONFLICT');
  assert.equal(reads, 9);
  assert.equal(f.db.prepare('SELECT count(*) n FROM orders').get().n, 1);
  assert.equal(trade.account(f.db, 'buyer-01').reservedFen, 8000000);
});
test('A28-A30 预计、锁定结算和实际扣款整单舍入一致，超精度不落库', (t) => {
  const f = fixture(t);
  f.credit('10');
  f.db.prepare('UPDATE routes SET freight_fen_per_ton=1 WHERE id=?').run('route-01');
  const publish = (price) =>
    trade.publishQuote(f.db, f.seller, {
      sourceSiteId: 'source-01',
      factoryPriceYuanPerTon: price,
      validUntil: '2099-12-31T00:00Z',
    }).quote;
  code(() => publish('1.001'), 'INVALID_INPUT');
  const q = publish('1');
  code(() => f.order(q, 'PRECISE', '1.0001'), 'INVALID_INPUT');
  for (const [tons, fen] of [
    ['1.500', 152],
    ['1.499', 151],
  ]) {
    const order = f.order(q, tons, tons);
    assert.equal(order.expectedFen, fen);
    const locked = f.deliver(order, tons, tons);
    assert.equal(locked.settlementFen, fen);
    trade.orderAction(f.db, f.buyer, order.id, 'buyer-confirm');
    trade.orderAction(f.db, f.seller, order.id, 'seller-confirm');
    const rows = trade.ledger(
      f.db,
      f.ops,
      new URLSearchParams({ buyerId: 'buyer-01', orderNumber: order.orderNumber }),
    ).entries;
    assert.deepEqual(
      rows.map((row) => row.amountFen),
      [fen, fen],
    );
  }
  assert.equal(trade.account(f.db, 'buyer-01').availableFen, 697);
});

test('A01-A04 报价持久、三项单价、换站、禁用和越权', (t) => {
  const f = fixture(t),
    q = f.quote();
  assert.equal(trade.listQuotes(f.db, f.seller, new URLSearchParams()).quotes[0].id, q.id);
  const price = trade.listQuotes(
    f.db,
    f.buyer,
    new URLSearchParams({ deliveryAddressId: 'address-01' }),
  ).quotes[0];
  assert.equal(price.factoryFenPerTon, 380000);
  assert.equal(price.freightFenPerTon, 20000);
  assert.equal(price.deliveredFenPerTon, 400000);
  const other = trade.listQuotes(
    f.db,
    f.buyer,
    new URLSearchParams({ deliveryAddressId: 'address-02' }),
  );
  assert.deepEqual(other.quotes, []);
  code(
    () => trade.listQuotes(f.db, f.buyer, new URLSearchParams({ deliveryAddressId: 'missing' })),
    'NOT_FOUND',
  );
  f.db.prepare('UPDATE source_sites SET status=? WHERE id=?').run('DISABLED', 'source-01');
  assert.equal(
    trade.listQuotes(f.db, f.buyer, new URLSearchParams({ deliveryAddressId: 'address-01' })).quotes
      .length,
    0,
  );
  code(() => f.quote(), 'CONFLICT');
  f.db.prepare('UPDATE source_sites SET status=? WHERE id=?').run('ENABLED', 'source-01');
  f.db.prepare('UPDATE routes SET status=? WHERE id=?').run('DISABLED', 'route-01');
  assert.equal(
    trade.listQuotes(f.db, f.buyer, new URLSearchParams({ deliveryAddressId: 'address-01' })).quotes
      .length,
    0,
  );
  f.db.prepare('UPDATE routes SET status=? WHERE id=?').run('ENABLED', 'route-01');
  f.db.prepare('UPDATE quotes SET valid_until=?').run('2000-01-01T00:00:00.000Z');
  assert.equal(
    trade.listQuotes(f.db, f.buyer, new URLSearchParams({ deliveryAddressId: 'address-01' })).quotes
      .length,
    0,
  );
});
test('A05-A10 到账唯一、余额恰好下单、重复请求与事务回滚', (t) => {
  const f = fixture(t);
  f.credit('80000');
  f.credit('80000');
  assert.equal(trade.account(f.db, 'buyer-01').totalFen, 8000000);
  code(() => f.credit('1'), 'CONFLICT');
  code(
    () =>
      trade.deposit(f.db, f.ops, {
        buyerId: 'buyer-02',
        paymentReference: 'PAY-1',
        amountYuan: '80000',
      }),
    'CONFLICT',
  );
  code(() => trade.deposit(f.db, f.buyer, {}), 'FORBIDDEN');
  const q = f.quote(),
    o = f.order(q);
  assert.equal(o.expectedFen, 8000000);
  assert.equal(trade.account(f.db, 'buyer-01').availableFen, 0);
  assert.equal(f.order(q).id, o.id);
  code(() => f.order(q, 'REQ-1', '1'), 'CONFLICT');
  code(() => f.order(q, 'REQ-2'), 'INSUFFICIENT_FUNDS');
  assert.equal(f.db.prepare('SELECT count(*) n FROM orders').get().n, 1);
  assert.equal(f.db.prepare(`SELECT count(*) n FROM fund_entries WHERE type='RESERVE'`).get().n, 1);
});
test('A11-A22 主流程、按装计量、顺序确认、锁定、只扣一次与查账', (t) => {
  const f = fixture(t);
  f.credit();
  const o = f.order();
  code(() => trade.orderAction(f.db, f.seller, o.id, 'start-delivery'), 'CONFLICT');
  code(() => trade.orderAction(f.db, f.buyer, o.id, 'accept'), 'FORBIDDEN');
  f.deliver(o);
  const before = trade.account(f.db, 'buyer-01');
  const submitted = trade.readOrder(f.db, f.buyer, o.id).order;
  assert.equal(submitted.settlementKg, 20000);
  assert.equal(submitted.unloadedKg, 19900);
  assert.equal(submitted.attachments.length, 2);
  assert.equal(
    trade.readAttachment(f.db, f.buyer, o.id, submitted.attachments[0].id).content.length,
    png.length,
  );
  code(
    () =>
      trade.readAttachment(
        f.db,
        { ...f.buyer, subjectId: 'another' },
        o.id,
        submitted.attachments[0].id,
      ),
    'NOT_FOUND',
  );
  code(() => trade.readAttachment(f.db, f.ops, o.id, submitted.attachments[0].id), 'FORBIDDEN');
  assert.equal('deliveryAddressId' in trade.readOrder(f.db, f.seller, o.id).order, false);
  code(() => trade.orderAction(f.db, f.seller, o.id, 'seller-confirm'), 'CONFLICT');
  code(() => trade.orderAction(f.db, f.seller, o.id, 'buyer-confirm'), 'FORBIDDEN');
  code(() => trade.orderAction(f.db, f.buyer, o.id, 'seller-confirm'), 'FORBIDDEN');
  code(
    () => trade.orderAction(f.db, { ...f.seller, subjectId: 'other' }, o.id, 'seller-confirm'),
    'NOT_FOUND',
  );
  trade.orderAction(f.db, f.buyer, o.id, 'buyer-confirm');
  assert.deepEqual(trade.account(f.db, 'buyer-01'), before);
  const result = trade.orderAction(f.db, f.seller, o.id, 'seller-confirm');
  assert.equal(result.order.status, 'COMPLETED');
  assert.equal(result.order.settlementFen, 8000000);
  trade.orderAction(f.db, f.seller, o.id, 'seller-confirm');
  assert.equal(trade.account(f.db, 'buyer-01').totalFen, 2000000);
  assert.equal(trade.account(f.db, 'buyer-01').reservedFen, 0);
  const rows = trade.ledger(
    f.db,
    f.ops,
    new URLSearchParams({ orderNumber: o.orderNumber }),
  ).entries;
  assert.deepEqual(rows.map((x) => x.type).sort(), ['DEBIT', 'RESERVE']);
  assert.equal(
    trade.ledger(f.db, f.ops, new URLSearchParams({ paymentReference: 'PAY-1' })).entries.length,
    1,
  );
  code(() => trade.ledger(f.db, f.buyer, new URLSearchParams()), 'FORBIDDEN');
  code(
    () =>
      trade.saveFulfillment(f.db, f.seller, o.id, {
        loadedTons: '1',
        unloadedTons: '1',
        settlementTons: '1',
        attachmentIds: [],
      }),
    'CONFLICT',
  );
  code(() => trade.deleteAttachment(f.db, f.seller, o.id, submitted.attachments[0].id), 'CONFLICT');
});
test('A23-A27/A36 超额不足完整失败，到账后手动重试，其他冻结不变', (t) => {
  const f = fixture(t);
  f.credit('160300');
  const q = f.quote(),
    o = f.order(q),
    other = f.order(q, 'OTHER');
  f.deliver(o, '20.1', '20');
  trade.orderAction(f.db, f.buyer, o.id, 'buyer-confirm');
  const before = trade.account(f.db, 'buyer-01');
  assert.equal(before.availableFen, 30000);
  assert.throws(
    () => trade.orderAction(f.db, f.seller, o.id, 'seller-confirm'),
    (e) => e.shortfallFen === 10000,
  );
  assert.deepEqual(trade.account(f.db, 'buyer-01'), before);
  assert.equal(trade.readOrder(f.db, f.buyer, o.id).order.status, 'AWAITING_SELLER_CONFIRMATION');
  const locked = trade.readOrder(f.db, f.buyer, o.id).order;
  const verifyLock = () => {
    code(() => trade.deleteAttachment(f.db, f.seller, o.id, locked.attachments[0].id), 'CONFLICT');
    code(
      () => trade.saveFulfillment(f.db, f.seller, o.id, { loadedTons: '1', attachmentIds: [] }),
      'CONFLICT',
    );
    assert.deepEqual(trade.readOrder(f.db, f.buyer, o.id).order, locked);
  };
  verifyLock();
  assert.equal(
    trade.ledger(f.db, f.ops, new URLSearchParams()).entries.filter((x) => x.type === 'DEBIT')
      .length,
    0,
  );
  f.credit('100', 'PAY-2');
  verifyLock();
  assert.equal(trade.readOrder(f.db, f.buyer, o.id).order.status, 'AWAITING_SELLER_CONFIRMATION');
  trade.orderAction(f.db, f.seller, o.id, 'seller-confirm');
  assert.equal(trade.account(f.db, 'buyer-01').reservedFen, other.expectedFen);
  assert.equal(trade.account(f.db, 'buyer-01').availableFen, 0);
  code(
    () => trade.uploadAttachment(f.db, f.seller, o.id, 'loading', 'new.png', 'image/png', png),
    'CONFLICT',
  );
});
test('A26 少于预计结算释放全部本单冻结，事务中途异常回滚', (t) => {
  const f = fixture(t);
  f.credit('80000');
  const o = f.order();
  f.deliver(o, '19.9', '19.8');
  trade.orderAction(f.db, f.buyer, o.id, 'buyer-confirm');
  f.db.exec(
    `CREATE TRIGGER fail_debit BEFORE INSERT ON fund_entries WHEN NEW.type='DEBIT' BEGIN SELECT RAISE(ABORT,'injected failure'); END`,
  );
  assert.throws(
    () => trade.orderAction(f.db, f.seller, o.id, 'seller-confirm'),
    /injected failure/,
  );
  assert.equal(trade.account(f.db, 'buyer-01').reservedFen, 8000000);
  assert.equal(trade.readOrder(f.db, f.buyer, o.id).order.status, 'AWAITING_SELLER_CONFIRMATION');
  f.db.exec('DROP TRIGGER fail_debit');
  trade.orderAction(f.db, f.seller, o.id, 'seller-confirm');
  assert.equal(trade.account(f.db, 'buyer-01').availableFen, 40000);
});
test('A31-A35 凭证缺失失败、限额/类型校验、引用归属及提交后锁定', (t) => {
  const f = fixture(t);
  f.credit();
  const o = f.order();
  trade.orderAction(f.db, f.seller, o.id, 'accept');
  trade.orderAction(f.db, f.seller, o.id, 'start-delivery');
  code(
    () =>
      trade.orderAction(f.db, f.seller, o.id, 'submit-fulfillment', {
        draftVersion: version(f, o),
      }),
    'INVALID_INPUT',
  );
  trade.saveFulfillment(f.db, f.seller, o.id, {
    draftVersion: version(f, o),
    loadedTons: '20',
    unloadedTons: null,
    settlementTons: null,
    attachmentIds: [],
  });
  assert.equal(trade.readOrder(f.db, f.seller, o.id).order.loadedKg, 20000);
  code(
    () =>
      trade.orderAction(f.db, f.seller, o.id, 'submit-fulfillment', {
        draftVersion: version(f, o),
      }),
    'INVALID_INPUT',
  );
  code(
    () =>
      trade.uploadAttachment(
        f.db,
        f.seller,
        o.id,
        'loading',
        'fake.png',
        'image/png',
        Buffer.from('bad'),
      ),
    'UNSUPPORTED_MEDIA_TYPE',
  );
  code(
    () =>
      trade.uploadAttachment(
        f.db,
        f.seller,
        o.id,
        'loading',
        'big.png',
        'image/png',
        Buffer.alloc(5242881),
      ),
    'TOO_LARGE',
  );
  code(
    () =>
      trade.uploadAttachment(
        f.db,
        f.seller,
        o.id,
        'loading',
        'empty.png',
        'image/png',
        Buffer.alloc(0),
      ),
    'INVALID_INPUT',
  );
  const file = trade.uploadAttachment(
    f.db,
    f.seller,
    o.id,
    'loading',
    'a.png',
    'image/png',
    png,
  ).attachment;
  code(() => trade.readAttachment(f.db, f.buyer, o.id, file.id), 'NOT_FOUND');
  trade.saveFulfillment(f.db, f.seller, o.id, {
    draftVersion: version(f, o),
    loadedTons: '20',
    unloadedTons: '19.9',
    settlementTons: '19.9',
    attachmentIds: [file.id],
  });
  code(
    () =>
      trade.orderAction(f.db, f.seller, o.id, 'submit-fulfillment', {
        draftVersion: version(f, o),
      }),
    'INVALID_INPUT',
  );
  for (let i = 0; i < 4; i++)
    trade.uploadAttachment(f.db, f.seller, o.id, 'loading', 'a.png', 'image/png', png);
  code(
    () => trade.uploadAttachment(f.db, f.seller, o.id, 'loading', 'a.png', 'image/png', png),
    'CONFLICT',
  );
  trade.deleteAttachment(f.db, f.seller, o.id, file.id, version(f, o));
  assert.equal(trade.readOrder(f.db, f.seller, o.id).order.attachments.length, 4);
});
test('归属、报价成交快照、合同缺失以及下单回滚', (t) => {
  const f = fixture(t);
  f.credit();
  const q = f.quote();
  f.db.exec(
    `CREATE TRIGGER fail_reserve BEFORE INSERT ON fund_entries WHEN NEW.type='RESERVE' BEGIN SELECT RAISE(ABORT,'reserve failure'); END`,
  );
  assert.throws(() => f.order(q), /reserve failure/);
  assert.equal(f.db.prepare('SELECT count(*) n FROM orders').get().n, 0);
  assert.equal(trade.account(f.db, 'buyer-01').reservedFen, 0);
  f.db.exec('DROP TRIGGER fail_reserve');
  const o = f.order(q);
  f.db.prepare('UPDATE routes SET freight_fen_per_ton=99999 WHERE id=?').run('route-01');
  f.db.prepare('UPDATE quotes SET factory_fen_per_ton=1 WHERE id=?').run(q.id);
  f.db.exec("UPDATE contracts SET settlement_basis='UNLOADED_WEIGHT'");
  assert.equal(trade.readOrder(f.db, f.buyer, o.id).order.deliveredFenPerTon, 400000);
  assert.equal(trade.readOrder(f.db, f.buyer, o.id).order.settlementBasis, 'LOADED_WEIGHT');
  code(() => trade.readOrder(f.db, { ...f.buyer, subjectId: 'another' }, o.id), 'NOT_FOUND');
  code(() => trade.readOrder(f.db, { ...f.seller, subjectId: 'another' }, o.id), 'NOT_FOUND');
  f.db.exec('UPDATE contracts SET settlement_basis=NULL');
  code(() => f.order(q, 'MISSING'), 'CONFLICT');
});
test('HTTP 权限、方法、正文、readonly与实际文件响应', async (t) => {
  const server = createClassroomServer({ dbPath: ':memory:' });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  async function request(path, method = 'GET', role = 'buyer', data) {
    return fetch(origin + path, {
      method,
      headers: { Authorization: 'Bearer classroom-' + role, 'Content-Type': 'application/json' },
      ...(data !== undefined ? { body: JSON.stringify(data) } : {}),
    });
  }
  assert.equal((await request('/api/orders', 'GET', 'invalid')).status, 401);
  assert.equal((await request('/api/ledger', 'GET', 'seller')).status, 403);
  assert.equal((await request('/api/orders', 'DELETE')).status, 405);
  assert.equal((await request('/server/trade.js')).status, 404);
  assert.equal((await fetch(origin + '/api/orders')).status, 401);
  assert.equal(
    (
      await fetch(origin + '/api/orders', {
        method: 'POST',
        headers: { Authorization: 'Bearer classroom-buyer', 'Content-Type': 'application/json' },
        body: JSON.stringify({ padding: 'a'.repeat(66000) }),
      })
    ).status,
    413,
  );
  assert.equal(
    (
      await fetch(origin + '/api/orders', {
        method: 'POST',
        headers: { Authorization: 'Bearer classroom-buyer', 'Content-Type': 'application/json' },
        body: '{',
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await request('/api/deposits', 'POST', 'ops', {
        buyerId: 'buyer-01',
        paymentReference: 'HTTP',
        amountYuan: '100000',
      })
    ).status,
    201,
  );
  const quote = (
    await (
      await request('/api/quotes', 'POST', 'seller', {
        sourceSiteId: 'source-01',
        factoryPriceYuanPerTon: '3800',
        validUntil: '2099-12-31T00:00Z',
      })
    ).json()
  ).quote;
  const order = (
    await (
      await request('/api/orders', 'POST', 'buyer', {
        quoteId: quote.id,
        deliveryAddressId: 'address-01',
        quantityTons: '20',
        requestedArrivalAt: '2026-01-01T00:00Z',
        requestId: 'http',
      })
    ).json()
  ).order;
  assert.equal(
    (
      await request('/api/orders/' + order.id + '/accept', 'POST', 'seller', {
        role: 'seller',
        buyerId: 'buyer-01',
      })
    ).status,
    400,
  );
  assert.equal(
    (await (await request('/api/orders/' + order.id)).json()).order.status,
    'PENDING_ACCEPTANCE',
  );
  await Promise.all([
    request('/api/orders/' + order.id + '/accept', 'POST', 'seller'),
    request('/api/orders/' + order.id + '/accept', 'POST', 'seller'),
  ]);
  await request('/api/orders/' + order.id + '/start-delivery', 'POST', 'seller');
  const files = [];
  for (const kind of ['loading', 'unloading']) {
    const res = await fetch(origin + '/api/orders/' + order.id + '/attachments?kind=' + kind, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer classroom-seller',
        'Content-Type': 'image/png',
        'X-File-Name': encodeURIComponent('凭证.png'),
      },
      body: png,
    });
    assert.equal(res.status, 200);
    files.push((await res.json()).attachment.id);
  }
  const readVersion = async () =>
    (await (await request('/api/orders/' + order.id, 'GET', 'seller')).json()).order.draftVersion;
  await request('/api/orders/' + order.id + '/fulfillment', 'PUT', 'seller', {
    draftVersion: await readVersion(),
    loadedTons: '20',
    unloadedTons: '20',
    settlementTons: '20',
    attachmentIds: files,
  });
  const draftVersion = await readVersion();
  const competition = await Promise.all([
    request('/api/orders/' + order.id + '/submit-fulfillment', 'POST', 'seller', { draftVersion }),
    request('/api/orders/' + order.id + '/fulfillment', 'PUT', 'seller', {
      draftVersion,
      loadedTons: '20',
      unloadedTons: '20',
      settlementTons: '20',
      attachmentIds: files,
    }),
  ]);
  assert.equal(competition[0].status, 200);
  assert.ok([200, 409].includes(competition[1].status));
  assert.equal(
    (
      await request('/api/orders/' + order.id + '/fulfillment', 'PUT', 'seller', {
        loadedTons: '1',
        unloadedTons: '1',
        settlementTons: '1',
        attachmentIds: files,
      })
    ).status,
    409,
  );
  const file = await request('/api/orders/' + order.id + '/attachments/' + files[0]);
  assert.equal(file.status, 200);
  assert.equal(file.headers.get('x-content-type-options'), 'nosniff');
  assert.equal((await file.arrayBuffer()).byteLength, png.length);
  assert.equal(
    (await request('/api/orders/' + order.id + '/attachments/' + files[0], 'DELETE', 'seller'))
      .status,
    409,
  );
  await request('/api/orders/' + order.id + '/buyer-confirm', 'POST');
  const results = await Promise.all([
    request('/api/orders/' + order.id + '/seller-confirm', 'POST', 'seller'),
    request('/api/orders/' + order.id + '/seller-confirm', 'POST', 'seller'),
  ]);
  assert.ok(results.every((x) => x.status === 200));
  const rows = await (await request('/api/ledger', 'GET', 'ops')).json();
  assert.equal(rows.entries.filter((x) => x.type === 'DEBIT').length, 1);
  const readOnly = createClassroomServer({ dbPath: ':memory:', readOnly: true });
  readOnly.listen(0, '127.0.0.1');
  await once(readOnly, 'listening');
  t.after(() => new Promise((resolve) => readOnly.close(resolve)));
  const base = 'http://127.0.0.1:' + readOnly.address().port;
  assert.equal(
    (
      await fetch(base + '/api/quotes', {
        method: 'POST',
        headers: { Authorization: 'Bearer classroom-seller' },
      })
    ).status,
    403,
  );
  assert.equal(
    (await fetch(base + '/api/orders', { headers: { Authorization: 'Bearer classroom-buyer' } }))
      .status,
    200,
  );
});

test('A23 超额资金充足只使用本单冻结和额外可用，所有锁定阶段拒绝更改', (t) => {
  const f = fixture(t);
  f.credit('80500');
  const o = f.order();
  f.deliver(o, '20.1', '20');
  const amend = () =>
    trade.saveFulfillment(f.db, f.seller, o.id, {
      loadedTons: '1',
      unloadedTons: '1',
      settlementTons: '1',
      attachmentIds: [],
    });
  code(amend, 'CONFLICT');
  trade.orderAction(f.db, f.buyer, o.id, 'buyer-confirm');
  code(amend, 'CONFLICT');
  trade.orderAction(f.db, f.seller, o.id, 'seller-confirm');
  code(amend, 'CONFLICT');
  assert.equal(trade.account(f.db, 'buyer-01').availableFen, 10000);
  assert.equal(trade.readOrder(f.db, f.buyer, o.id).order.settlementFen, 8040000);
});

test('报价截止后旧页面下单失败，不改变余额；零货款允许且不伪造最低金额', (t) => {
  const f = fixture(t);
  f.credit();
  const q = f.quote();
  f.db.prepare('UPDATE quotes SET valid_until=? WHERE id=?').run(new Date().toISOString(), q.id);
  const before = trade.account(f.db, 'buyer-01');
  code(() => f.order(q), 'CONFLICT');
  assert.deepEqual(trade.account(f.db, 'buyer-01'), before);
  f.db.prepare('UPDATE routes SET freight_fen_per_ton=0 WHERE id=?').run('route-01');
  const zero = trade.publishQuote(f.db, f.seller, {
    sourceSiteId: 'source-01',
    factoryPriceYuanPerTon: '0',
    validUntil: '2099-12-31T00:00Z',
  }).quote;
  const o = f.order(zero, 'ZERO', '0.001');
  assert.equal(o.expectedFen, 0);
  assert.equal(trade.account(f.db, 'buyer-01').reservedFen, 0);
});

test('到账事务失败不留记录，附件容量边界、真实JPEG/PDF、草稿删除恢复', (t) => {
  const f = fixture(t);
  f.db.exec(
    `CREATE TRIGGER stop_credit BEFORE INSERT ON fund_entries WHEN NEW.type='DEPOSIT' BEGIN SELECT RAISE(ABORT,'credit failure'); END`,
  );
  assert.throws(() => f.credit(), /credit failure/);
  assert.equal(f.db.prepare('SELECT count(*) n FROM deposits').get().n, 0);
  assert.equal(trade.account(f.db, 'buyer-01').totalFen, 0);
  f.db.exec('DROP TRIGGER stop_credit');
  f.credit();
  const o = f.order();
  trade.orderAction(f.db, f.seller, o.id, 'accept');
  trade.orderAction(f.db, f.seller, o.id, 'start-delivery');
  const large = Buffer.alloc(5242880);
  png.copy(large);
  const a = trade.uploadAttachment(
    f.db,
    f.seller,
    o.id,
    'loading',
    'limit.png',
    'image/png',
    large,
  ).attachment;
  assert.equal(a.byteLength, 5242880);
  assert.equal(
    trade.uploadAttachment(
      f.db,
      f.seller,
      o.id,
      'loading',
      'a.jpg',
      'image/jpeg',
      Buffer.from([255, 216, 255, 1]),
    ).attachment.contentType,
    'image/jpeg',
  );
  const b = trade.uploadAttachment(
    f.db,
    f.seller,
    o.id,
    'unloading',
    'a.pdf',
    'application/pdf',
    Buffer.from('%PDF-1.7 data'),
  ).attachment;
  trade.saveFulfillment(f.db, f.seller, o.id, {
    draftVersion: version(f, o),
    loadedTons: '20',
    unloadedTons: '20',
    settlementTons: '20',
    attachmentIds: [a.id, b.id],
  });
  trade.deleteAttachment(f.db, f.seller, o.id, a.id, version(f, o));
  code(
    () =>
      trade.orderAction(f.db, f.seller, o.id, 'submit-fulfillment', {
        draftVersion: version(f, o),
      }),
    'INVALID_INPUT',
  );
  assert.equal(trade.readOrder(f.db, f.seller, o.id).order.status, 'FULFILLING');
});

test('HTTP 两单争用余额只一单成功，并发重复付款单只入一次', async (t) => {
  const server = createClassroomServer({ dbPath: ':memory:' });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const post = (path, role, data) =>
    fetch(origin + path, {
      method: 'POST',
      headers: { Authorization: 'Bearer classroom-' + role, 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
  const credits = await Promise.all([
    post('/api/deposits', 'ops', {
      buyerId: 'buyer-01',
      paymentReference: 'CONCURRENT',
      amountYuan: '80000',
    }),
    post('/api/deposits', 'ops', {
      buyerId: 'buyer-01',
      paymentReference: 'CONCURRENT',
      amountYuan: '80000',
    }),
  ]);
  assert.deepEqual(credits.map((x) => x.status).sort(), [200, 201]);
  for (const credit of credits) assert.equal((await credit.json()).repeated, credit.status === 200);
  const q = (
    await (
      await post('/api/quotes', 'seller', {
        sourceSiteId: 'source-01',
        factoryPriceYuanPerTon: '3800',
        validUntil: '2099-12-31T00:00Z',
      })
    ).json()
  ).quote;
  const data = {
    quoteId: q.id,
    deliveryAddressId: 'address-01',
    quantityTons: '20',
    requestedArrivalAt: '2026-01-01T00:00Z',
  };
  const result = await Promise.all([
    post('/api/orders', 'buyer', { ...data, requestId: 'A' }),
    post('/api/orders', 'buyer', { ...data, requestId: 'B' }),
  ]);
  assert.deepEqual(result.map((x) => x.status).sort(), [201, 409]);
  const ledger = await (
    await fetch(origin + '/api/ledger', { headers: { Authorization: 'Bearer classroom-ops' } })
  ).json();
  assert.equal(ledger.entries.filter((x) => x.type === 'DEPOSIT').length, 1);
  assert.equal(ledger.entries.filter((x) => x.type === 'RESERVE').length, 1);
  assert.equal(ledger.accounts[0].availableFen, 0);
});

test('草稿并发保存、删除和交叉锁定必须匹配所见版本', (t) => {
  const f = fixture(t);
  f.credit();
  const o = f.order();
  const { db, seller, buyer } = f;
  trade.orderAction(db, seller, o.id, 'accept');
  trade.orderAction(db, seller, o.id, 'start-delivery');
  const ids = ['loading', 'unloading'].map(
    (k) => trade.uploadAttachment(db, seller, o.id, k, 'x.png', 'image/png', png).attachment.id,
  );
  const save = (v, weight, attachmentIds = ids) =>
    trade.saveFulfillment(db, seller, o.id, {
      loadedTons: weight,
      unloadedTons: '3',
      settlementTons: weight,
      attachmentIds,
      draftVersion: v,
    }).order.draftVersion;
  const lock = (draftVersion) =>
    trade.orderAction(db, seller, o.id, 'submit-fulfillment', { draftVersion }).order;
  const initial = version(f, o);
  code(() => save(undefined, '3'), 'STALE_DRAFT');
  const a = save(initial, '3.1');
  code(() => save(initial, '3.9'), 'STALE_DRAFT');
  const b = save(a, '3.9');
  code(() => lock(a), 'STALE_DRAFT');
  code(() => lock(undefined), 'STALE_DRAFT');
  code(() => trade.deleteAttachment(db, seller, o.id, ids[0], a), 'STALE_DRAFT');
  const c = save(b, '3.9', [ids[0]]);
  code(() => lock(b), 'STALE_DRAFT');
  const latest = save(c, '3.1');
  const hidden = trade.readOrder(db, buyer, o.id).order;
  assert.equal(hidden.status, 'FULFILLING');
  assert.equal(hidden.loadedKg, null);
  assert.equal(hidden.draftVersion, undefined);
  assert.equal(lock(latest).settlementFen, 1240000);
  code(() => lock(b), 'STALE_DRAFT');
  assert.equal(lock(latest).settlementKg, 3100);
});
test('核对只读且仅查本企业，迟到请求和原号重试只冻结一次，变价须重选', (t) => {
  const f = fixture(t);
  f.credit();
  const { db, buyer, seller } = f;
  const q = f.quote();
  const lookup = (actor) => trade.lookupOrder(db, actor, 'original').order;
  assert.equal(lookup(buyer), null);
  code(() => lookup(seller), 'FORBIDDEN');
  assert.equal(trade.account(db, 'buyer-01').reservedFen, 0);
  code(
    () =>
      trade.createOrder(db, buyer, {
        quoteId: q.id,
        deliveryAddressId: 'address-01',
        quantityTons: '3',
        requestedArrivalAt: '2026-01-01T00:00Z',
        requestId: 'original',
        confirmedFenPerTon: 399999,
      }),
    'CONFLICT',
  );
  assert.equal(lookup(buyer), null);
  const o = f.order(q, 'original', '3');
  assert.equal(lookup(buyer).id, o.id);
  assert.equal(lookup({ ...buyer, subjectId: 'another' }), null);
  assert.equal(f.order(q, 'original', '3').id, o.id);
  assert.equal(trade.account(db, 'buyer-01').reservedFen, 1200000);
});
test('交叉结算释放差额后只读缺口从400到200再到0，不给卖方账户', (t) => {
  const f = fixture(t);
  f.credit();
  const { db, buyer, seller } = f,
    q = f.quote(),
    a = f.order(q),
    b = f.order(q, 'small', '5');
  f.deliver(a, '20.1');
  f.deliver(b, '4.95', '4.94');
  for (const o of [a, b]) trade.orderAction(db, buyer, o.id, 'buyer-confirm');
  const check = (expected) => {
    const data = trade.readOrder(db, seller, a.id);
    assert.equal(data.account, undefined);
    assert.equal(data.settlementCheck.shortfallFen, expected);
    assert.ok(Date.parse(data.settlementCheck.checkedAt));
    assert.equal(data.order.status, 'AWAITING_SELLER_CONFIRMATION');
  };
  check(40000);
  trade.orderAction(db, seller, b.id, 'seller-confirm');
  check(20000);
  f.credit('200', 'supplement');
  check(0);
  assert.equal(trade.account(db, 'buyer-01').reservedFen, 8000000);
});

test('按本企业站点统计可选报价，排序、空因及停用规则与成交一致', (t) => {
  const f = fixture(t);
  const { db, buyer, seller } = f;
  const read = (id = 'address-02') =>
    trade.listQuotes(
      db,
      buyer,
      new URLSearchParams({ deliveryAddressId: id, includeStations: '1' }),
    );
  assert.deepEqual(
    read().stations.map((s) => s.reason),
    ['UNPUBLISHED', 'UNPUBLISHED', 'UNPUBLISHED'],
  );
  for (let n = 1; n <= 7; n++)
    trade.publishQuote(db, seller, {
      sourceSiteId: 'source-0' + n,
      factoryPriceYuanPerTon: '3800',
      validUntil: '2099-12-31T12:00Z',
    });
  assert.deepEqual(
    read().stations.map((s) => s.count),
    [1, 3, 3],
  );
  assert.deepEqual(
    read().quotes.map((q) => q.deliveredFenPerTon),
    [392000, 395000, 410500],
  );
  assert.deepEqual(
    read('address-03').quotes.map((q) => q.deliveredFenPerTon),
    [391000, 396800, 405000],
  );
  assert.equal(
    trade.listQuotes(db, seller, new URLSearchParams({ includeStations: '1' })).stations,
    undefined,
  );
  db.exec(
    "UPDATE quotes SET valid_until='2000-01-01T00:00:00.000Z' WHERE source_site_id='source-01'",
  );
  assert.equal(read().stations[0].reason, 'EXPIRED');
  db.exec("UPDATE routes SET status='DISABLED' WHERE delivery_address_id='address-02'");
  assert.equal(read().stations[1].reason, 'NO_ROUTE');
  assert.deepEqual(read().quotes, []);
  db.exec("UPDATE contracts SET expires_at='2000-01-01'");
  assert.equal(read().stations[2].reason, 'NO_CONTRACT');
  assert.deepEqual(read('address-03').quotes, []);
  db.exec(
    "INSERT INTO buyers VALUES('buyer-02','其他企业','APPROVED'); UPDATE delivery_addresses SET buyer_id='buyer-02' WHERE id='address-03'",
  );
  assert.equal(read().stations.length, 2);
  code(() => read('address-03'), 'NOT_FOUND');
});
