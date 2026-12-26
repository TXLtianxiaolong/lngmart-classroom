import { before, after, test } from 'node:test';
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import { mkdir, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixture } from '../trade-helpers.js';
import { trackScripts } from './track.js';

let browser;
const output = 'output/browser';
before(async () => {
  await mkdir(output, { recursive: true });
  const executablePath = process.env.CHROME_PATH;
  browser = await chromium.launch(executablePath ? { executablePath } : { channel: 'chrome' });
  console.log('Chrome', browser.version());
});
after(async () => browser?.close());

export function scenario(id, title, run, { width = 1440, persist = false, setupKey } = {}) {
  test(title, { timeout: 120000 }, async (t) => {
    const cleanup = [];
    const options = { setupKey };
    if (persist) {
      const dir = await mkdtemp(join(tmpdir(), 'lng-ui-'));
      t.after(() => rm(dir, { recursive: true, force: true }));
      options.dbPath = join(dir, 'trade.sqlite');
    }
    async function start() {
      return fixture({ after: (fn) => cleanup.push(fn) }, options);
    }
    let page;
    try {
      const f = await start();
      const errors = [];
      page = await browser.newPage({
        locale: 'zh-CN',
        timezoneId: 'Asia/Shanghai',
        viewport: { width, height: width === 390 ? 844 : 960 },
      });
      page.setDefaultTimeout(10000);
      page.on('pageerror', (e) => errors.push(e.message));
      await page.route('https://**/*', (route) => route.abort());
      const { collect, finish } = await trackScripts(page);
      const snap = async (label, fullPage = true) => {
        await collect();
        assert.equal(
          await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
          0,
          '页面横向溢出 ' + label,
        );
        if (process.env.UI_SCREENSHOTS)
          await page.screenshot({ path: output + '/' + id + '-' + label + '.png', fullPage });
      };
      async function restart() {
        assert.ok(persist);
        await cleanup.pop()();
        return start();
      }
      await run({
        page,
        f,
        snap,
        collect,
        restart,
        save: (record) => writeFile(output + '/' + id + '.json', JSON.stringify(record, null, 2)),
      });
      await finish();
      assert.deepEqual(errors, []);
    } catch (error) {
      if (page && !page.isClosed())
        await page.screenshot({ path: output + '/' + id + '-failed.png' }).catch(() => {});
      throw error;
    } finally {
      try {
        await page?.close();
      } finally {
        for (const close of cleanup) await close();
      }
    }
  });
}

// 用请求闸门保持加载状态，等页面完成断言后再放行。
export async function holdNext(page, pattern) {
  const gate = Promise.withResolvers();
  const arrived = page.waitForRequest(pattern);
  await page.route(
    pattern,
    async (route) => {
      await gate.promise;
      await route.continue().catch(() => {});
    },
    { times: 1 },
  );
  return { arrived, release: gate.resolve };
}
