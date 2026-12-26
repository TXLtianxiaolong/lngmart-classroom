import { check, number, positive, required, amount } from './common.js';
const signatures = {
  'image/png': '89504e470d0a1a0a',
  'image/jpeg': 'ffd8ff',
  'application/pdf': '255044462d',
};
export function upload(db, user, o, b, verb) {
  const data = required(b.fileData, 4200000);
  const m = /^data:(image\/png|image\/jpeg|application\/pdf);base64,([a-zA-Z0-9+/]+=*)$/.exec(data);
  check(m, '请上传 PNG、JPEG 或 PDF 原件。');
  const bytes = Buffer.from(m[2], 'base64');
  check(
    bytes.length <= 3 * 1024 * 1024 &&
      bytes.subarray(0, 8).toString('hex').startsWith(signatures[m[1]]),
    '原件类型不符或超过 3 MiB。',
  );
  const id = number('E');
  const weight = positive(b.weightKg);
  amount(o.deliveredFenPerTon, weight);
  db.prepare('INSERT INTO trade_files VALUES (?,?,?,?)').run(id, o.orderNo, m[1], bytes);
  o.evidence.push({
    evidenceId: id,
    kind: verb,
    weightKg: weight,
    submittedBy: user.displayName,
    createdAt: new Date().toISOString(),
  });
  o[verb === 'loading' ? 'loadedKg' : 'unloadedKg'] = weight;
}
export function evidence(db, o, id) {
  const file = db
    .prepare('SELECT mime,content FROM trade_files WHERE order_id=? AND id=?')
    .get(o.orderNo, id);
  check(file, '本单没有这份凭证。', 404);
  return {
    fileData: 'data:' + file.mime + ';base64,' + Buffer.from(file.content).toString('base64'),
  };
}
export function submit(o, user) {
  check(o.loadedKg && o.unloadedKg, '请先补齐双方磅单。');
  if (o.status === 'CORRECTION_REQUIRED')
    check(o.evidence.length > (o.returnedEvidenceCount ?? 0), '请先补正至少一份凭证，再重新提交。');
  o.settlementKg = o.loadedKg;
  o.settlementFen = amount(o.deliveredFenPerTon, o.loadedKg);
  o.revision++;
  o.history.push({
    revision: o.revision,
    loadedKg: o.loadedKg,
    unloadedKg: o.unloadedKg,
    settlementKg: o.settlementKg,
    settlementFen: o.settlementFen,
    createdAt: new Date().toISOString(),
    submittedBy: user.displayName,
    evidenceIds: ['loading', 'unloading'].map(
      (k) => o.evidence.findLast((e) => e.kind === k).evidenceId,
    ),
  });
  o.status = 'PENDING_BUYER';
  o.reason = '';
  o.returnedEvidenceCount = null;
}
