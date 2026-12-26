import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixture } from './trade-helpers.js';
import { balance, deliver, movement, refused, request } from './fulfillment-helpers.js';

test('05-A 买家先确认只锁定交货版本，不扣款也不解冻', async (t) => {
  const f = await fixture(t);
  await f.deposit();
  const delivered = await deliver(f, await f.order());
  await refused(f, 'seller', delivered, 'confirm');
  await refused(f, 'seller', delivered, 'buyer-confirm');
  await refused(f, 'ops', delivered, 'buyer-confirm');
  const confirmed = await f.act('buyer', delivered, 'buyer-confirm');
  assert.equal(confirmed.status, 'SELLER_CONFIRM');
  assert.equal(confirmed.buyerConfirmation.version, delivered.delivery.version);
  assert.equal(confirmed.heldFen, 10000000);
  assert.equal((await balance(f)).totalFen, 12000000);
  assert.equal(movement(f, confirmed, 'DEBIT').length, 0);
  await refused(f, 'buyer', confirmed, 'confirm');
});

test('05-H 买家同时退回和确认，只有一个动作成功', async (t) => {
  const f = await fixture(t);
  await f.deposit();
  const o = await deliver(f, await f.order());
  const replies = await Promise.all([
    request(f, 'buyer', o, 'buyer-confirm'),
    request(f, 'buyer', o, 'return-delivery', { reason: '核对车次' }),
  ]);
  assert.equal(replies.filter((r) => r.status < 300).length, 1);
  assert.equal(replies.filter((r) => r.status === 409).length, 1);
  assert.equal(movement(f, o, 'DEBIT').length, 0);
  assert.equal((await balance(f)).reservedFen, 10000000);
});

for (const atBuyer of [true, false]) {
  test(
    '缺少' + (atBuyer ? '装货授权' : '足额冻结') + '时复核失败进入异常，补足后仍需买家重新确认',
    async (t) => {
      const f = await fixture(t);
      await f.deposit();
      const delivery = await deliver(f, await f.order(), 21000);
      let rejected;
      if (atBuyer) {
        f.db
          .prepare(
            "UPDATE orders SET document=json_remove(document,'$.load.approvedAt') WHERE id=?",
          )
          .run(delivery.id);
        rejected = await f.act('buyer', delivery, 'buyer-confirm');
      } else {
        const buyer = await f.act('buyer', delivery, 'buyer-confirm');
        f.db
          .prepare('UPDATE order_holds SET amount_fen=10000000 WHERE order_id=?')
          .run(delivery.id);
        f.db.exec('UPDATE accounts SET reserved_fen=10000000');
        rejected = await f.act('seller', buyer, 'confirm');
      }
      assert.equal(rejected.status, 'ISSUE');
      assert.equal(movement(f, delivery, 'DEBIT').length, 0);
      const restored = await f.act(
        'buyer',
        await f.act('seller', rejected, 'agree-resume'),
        'agree-resume',
      );
      assert.equal(restored.status, 'BUYER_CONFIRM');
      assert.equal(restored.heldFen, 10500000);
      await refused(f, 'seller', restored, 'confirm');
    },
  );
}
