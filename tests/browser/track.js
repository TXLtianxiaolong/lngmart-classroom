import { writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

// 在页面断言处读取 V8 范围。导航后可能丢弃的执行信息不推算为命中。
export async function trackScripts(page) {
  const dir = process.env.UI_COVERAGE_DIR;
  if (!dir) return { collect: async () => {}, finish: async () => {} };
  const session = await page.context().newCDPSession(page);
  await session.send('Profiler.enable');
  await session.send('Profiler.startPreciseCoverage', { callCount: true, detailed: true });
  const files = new Map();
  async function collect() {
    const { result } = await session.send('Profiler.takePreciseCoverage');
    for (const script of result) {
      if (!script.url.startsWith('http://127.0.0.1:')) continue;
      const path = new URL(script.url).pathname;
      if (!path.endsWith('.js') || path.startsWith('/vendor/')) continue;
      const name = 'web' + path;
      if (!files.has(name)) files.set(name, new Set());
      const variants = files.get(name);
      const ranges = script.functions.flatMap((fn) =>
        fn.ranges.map((r) => [r.startOffset, r.endOffset, r.count > 0]),
      );
      if (ranges.some((r) => r[2])) variants.add(JSON.stringify(ranges));
    }
  }
  return {
    collect,
    finish: async () => {
      await collect();
      await session.send('Profiler.stopPreciseCoverage');
      await session.detach();
      const data = Object.fromEntries(
        [...files].map(([file, variants]) => [file, [...variants].map((v) => JSON.parse(v))]),
      );
      await writeFile(join(dir, randomUUID() + '.json'), JSON.stringify(data));
    },
  };
}
