import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shipping, png, stamp, evidence } from './trade-helper.js';

test('缺项、伪造、超限、只读及写失败均保留履约中', async (t) => {
  const { submit, start, path, read, db, count } = await shipping(t);
  for (const change of [
    { unloadedNo: '' },
    { loadedImage: null },
    { loadedImage: png.replace('mNk', 'mNl') },
    { loadedImage: 'data:image/jpeg;base64,/9j/2v/Z' },
    { loadedKg: 1.1 },
    { unloadedKg: 0 },
    { loadedImage: png.replace('png', 'jpeg') },
    { unloadedImage: 'data:image/png;base64,AAAA' },
  ])
    await submit(change, 400);
  await submit(
    { loadedImage: 'data:image/png;base64,' + Buffer.alloc(5242881).toString('base64') },
    413,
  );
  await (
    await start(true)
  )('seller', path + '/fulfill', evidence, 403);
  db.exec("CREATE TRIGGER fail BEFORE INSERT ON evidence BEGIN SELECT RAISE(ABORT,'test');END");
  await submit({}, 500);
  assert.equal((await read()).status, 'DELIVERING');
  assert.equal(count('evidence'), 0);
});
test('按装结算，退回重提后锁定新版，历史图片限本单双方', async (t) => {
  const { api, act, submit, path, db, read } = await shipping(t);
  const old = await submit({ loadedKg: 200000 });
  assert.equal(old.settlementFen, 80000000);
  const reason = { ...stamp(old), reason: '磅单重量错误' };
  await act('seller', 'return-evidence', reason, 403);
  await act('buyer', 'return-evidence', { ...reason, reason: '' }, 400);
  const returned = await act('buyer', 'return-evidence', reason);
  assert.equal(returned.status, 'DELIVERING');
  assert.equal(returned.evidence, null);
  await submit({}, 409);
  const current = await submit({ version: 1 });
  assert.equal(current.version, 2);
  assert.equal(current.history[0].returnReason, reason.reason);
  assert.equal(current.status, 'PENDING_BUYER');
  assert.equal(current.evidence.differenceKg, 100);
  assert.equal(current.evidence.differencePercent, 0.5);
  assert.equal(current.settlementKg, 20000);
  assert.equal(current.settlementFen, 8000000);
  assert.equal(current.reservedFen, 8000000);
  db.exec(
    "INSERT INTO buyers VALUES('b','乙','APPROVED');INSERT INTO identities VALUES('other','buyer','b','other','classroom-other')",
  );
  for (const version of [1, 2])
    for (const kind of ['loaded', 'unloaded']) {
      const url = path + '/evidence/' + kind + '?version=' + version;
      for (const role of ['seller', 'buyer'])
        assert.equal((await api(role, url)).toString('base64'), png.split(',')[1]);
      await api('ops', url, undefined, 403);
      await api('other', url, undefined, 404);
    }
  await act('buyer', 'buyer-confirm', stamp(old), 409);
  await act('buyer', 'buyer-confirm', stamp(current));
  await act('buyer', 'return-evidence', { ...stamp(await read()), reason: '退回' }, 409);
  await submit({ version: 2 }, 409);
  assert.equal((await read()).history.length, 2);
});

test('装货 JPG 和卸货 PNG 混合上传并原样读回', async (t) => {
  const { submit, api, path } = await shipping(t);
  // 1x1 JPEG from a blank System.Drawing bitmap.
  const jpg =
    '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAABAAEDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD5/ooooA//2Q==';
  await submit({ loadedImage: 'data:image/jpeg;base64,' + jpg });
  const loaded = await api('buyer', path + '/evidence/loaded');
  assert.equal(loaded.toString('base64'), jpg);
  const unloaded = await api('seller', path + '/evidence/unloaded');
  assert.equal(unloaded.toString('base64'), png.split(',')[1]);
});
