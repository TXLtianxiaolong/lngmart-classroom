// 课堂 UI 验证辅助：启动同源服务、驱动 Playwright（msedge）、桌面 + 390px 截图。
// 运行需 NODE_PATH 指向含 playwright 的 node_modules。仅供验证脚本使用，不在 pnpm test 中执行。
import { mkdir } from 'node:fs/promises';
import { once } from 'node:events';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
import { createClassroomServer } from '../server/index.js';

export async function withServer(run, { dbPath = ':memory:', readOnly = false } = {}) {
  const server = createClassroomServer({ dbPath, readOnly });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    return await run({
      origin,
      api: (role, method, path, body) => api(origin, role, method, path, body),
    });
  } finally {
    await new Promise((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
  }
}

export async function api(origin, role, method, path, body) {
  const headers = { Authorization: `Bearer classroom-${role}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(origin + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => null);
  return { status: response.status, data };
}

export async function launchBrowser() {
  return chromium.launch({ headless: true, channel: 'msedge' });
}

export async function capture(page, dir, name) {
  await mkdir(dir, { recursive: true });
  const shots = [];
  const viewports = [
    ['desktop', { width: 1280, height: 900 }],
    ['mobile390', { width: 390, height: 844 }],
  ];
  for (const [label, viewport] of viewports) {
    await page.setViewportSize(viewport);
    await page.waitForTimeout(200);
    const file = join(dir, `${name}-${label}.png`);
    await page.screenshot({ path: file, fullPage: true });
    shots.push(file);
  }
  return shots;
}
