import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const out = 'coverage';
mkdirSync(out, { recursive: true });
const snapshots = mkdtempSync(join(out, 'chrome-'));
const read = (path) => readFileSync(path, 'utf8');
function run(args, env = {}) {
  const result = spawnSync(process.execPath, ['--test', ...args], {
    stdio: 'inherit',
    env: { ...process.env, ...env },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
run([
  '--experimental-test-coverage',
  '--test-coverage-include=server/**/*.js',
  '--test-coverage-include=web/**/*.js',
  '--test-reporter=spec',
  '--test-reporter-destination=stdout',
  '--test-reporter=lcov',
  '--test-reporter-destination=coverage/node.lcov',
]);
run(['--test-concurrency=3', 'tests/browser/*.browser.js'], { UI_COVERAGE_DIR: snapshots });

// 全部应用脚本都是分母，包括两个运行器都没有载入的文件。
const files = new Map();
for (const root of ['server', 'web']) {
  for (const file of readdirSync(root, { recursive: true })) {
    if (!file.endsWith('.js')) continue;
    const name = root + '/' + file.replaceAll('\\', '/');
    const text = read(name);
    let pos = 0;
    const offsets = text
      .replace(/\n$/, '')
      .split('\n')
      .map((line) => {
        const first = line.search(/\S/);
        const offset = first === -1 ? -1 : pos + first;
        pos += line.length + 1;
        return offset;
      });
    files.set(name, { offsets, node: new Set(), chrome: new Set() });
  }
}
for (const record of read('coverage/node.lcov').split('end_of_record')) {
  const name = record.match(/^SF:(.+)$/m)?.[1].replaceAll('\\', '/');
  if (!name) continue;
  const file = files.get(name);
  assert.ok(file, name);
  for (const [, line, hits] of record.matchAll(/^DA:(\d+),(\d+)/gm)) {
    if (Number(hits) > 0) file.node.add(Number(line));
  }
  assert.equal(file.node.size, Number(record.match(/^LH:(\d+)/m)[1]), name);
  assert.equal(file.offsets.length, Number(record.match(/^LF:(\d+)/m)[1]), name);
}

// V8 区间可嵌套，短区间优先，避免把函数定义、未走分支一律算作执行。
// 每个快照独立匹配一行的首个非空白字符，再将命中行合并。
for (const file of readdirSync(snapshots)) {
  const data = JSON.parse(read(join(snapshots, file)));
  for (const [name, variants] of Object.entries(data)) {
    const { offsets, chrome } = files.get(name);
    for (const ranges of variants) {
      ranges.sort(([a, b], [c, d]) => b - a - (d - c));
      offsets.forEach((pos, i) => {
        if (pos < 0 || chrome.has(i + 1)) return;
        const match = ranges.find(([from, to]) => pos >= from && pos < to);
        if (match?.[2]) chrome.add(i + 1);
      });
    }
  }
}
assert.ok(
  files.get('web/app.js').chrome.size && files.get('web/buyer/app.js').chrome.size,
  '未采集到两端浏览器覆盖率',
);
const rows = [...files]
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([file, { offsets, node, chrome }]) => {
    const union = new Set([...node, ...chrome]);
    const missed = offsets.map((_, i) => i + 1).filter((n) => !union.has(n));
    return {
      file,
      lines: offsets.length,
      node: node.size,
      chrome: chrome.size,
      union: union.size,
      missed,
    };
  });
const groups = ['server/', 'server/trade/', 'web/', 'web/trade/', ''].map((prefix) => {
  const selected = rows.filter((row) => row.file.startsWith(prefix));
  const total = (k) => selected.reduce((n, row) => n + row[k], 0);
  const lines = total('lines');
  const percent = (k) => ((100 * total(k)) / lines).toFixed(2) + '%';
  return {
    scope: prefix || 'all',
    files: selected.length,
    lines,
    nodeLines: total('node'),
    node: percent('node'),
    chrome: prefix.startsWith('server') ? '—' : percent('chrome'),
    unionLines: total('union'),
    union: percent('union'),
  };
});
console.table(groups);
writeFileSync('coverage/summary.json', JSON.stringify({ snapshots, groups, rows }, null, 2) + '\n');
