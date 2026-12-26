import { randomUUID } from 'node:crypto';

const ISO_WITH_ZONE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2})$/;

export function check(ok, message, status = 422) {
  if (!ok) throw Object.assign(new Error(message), { status });
}
export function roleOnly(user, role) {
  check(user.role === role, '当前身份无权操作。', 403);
}
export function required(s, max = 100) {
  check(typeof s === 'string' && s.trim() && s.length <= max, '请填写完整且有效的资料。');
  return s.trim();
}
export function positive(n) {
  check(Number.isSafeInteger(n) && n > 0, '金额或重量必须为正数且在可用范围内。');
  return n;
}
export function amount(price, kg) {
  const fen = Number((BigInt(positive(price)) * BigInt(positive(kg)) + 500n) / 1000n);
  check(Number.isSafeInteger(fen) && fen >= 0, '金额超出可用范围，请核对单价和数量。');
  check(fen > 0, '按该单价和重量计算的金额不足一分，请调整后重试。');
  return fen;
}
export function future(s) {
  const text = required(s);
  const match = ISO_WITH_ZONE.exec(text);
  check(match, '请填写带时区的 ISO 8601 日期时间。');
  const [, year, month, day, hour, minute, second = '0', , zone] = match;
  const calendar = new Date(0);
  calendar.setUTCFullYear(Number(year), Number(month) - 1, Number(day));
  calendar.setUTCHours(0, 0, 0, 0);
  check(
    calendar.getUTCFullYear() === Number(year) &&
      calendar.getUTCMonth() === Number(month) - 1 &&
      calendar.getUTCDate() === Number(day) &&
      Number(hour) <= 23 &&
      Number(minute) <= 59 &&
      Number(second) <= 59 &&
      (zone === 'Z' || (Number(zone.slice(1, 3)) <= 23 && Number(zone.slice(4, 6)) <= 59)),
    '请填写真实存在的日期和时间。',
  );
  const time = Date.parse(text);
  check(Number.isFinite(time) && time > Date.now(), '请选择未来的有效时间。');
  return new Date(time).toISOString();
}
export function number(prefix) {
  return prefix + randomUUID().replaceAll('-', '').slice(0, 16).toUpperCase();
}
export function loadOrder(db, id, user) {
  const row = db.prepare('SELECT * FROM trade_orders WHERE id=?').get(id);
  check(
    row && (user.role === 'ops' || row[user.role] === user.subjectId),
    '无法访问这笔订单。',
    404,
  );
  return JSON.parse(row.snapshot);
}
export function saveOrder(db, o) {
  o.version++;
  db.prepare('UPDATE trade_orders SET snapshot=? WHERE id=?').run(JSON.stringify(o), o.orderNo);
}
