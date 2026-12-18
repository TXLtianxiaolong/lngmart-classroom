import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { readBootstrap } from './bootstrap.js';
import { openClassroomDatabase } from './database.js';

const index = { file: 'index.html', type: 'text/html; charset=utf-8' };
const buyerIndex = { file: 'buyer/index.html', type: 'text/html; charset=utf-8' };
const staticFiles = new Map([
  ['/buyer', buyerIndex],
  ['/buyer/', buyerIndex],
  ['/buyer/index.html', buyerIndex],
  ['/buyer/styles.css', { file: 'buyer/styles.css', type: 'text/css; charset=utf-8' }],
  ['/', index],
  ['/index.html', index],
  ['/tokens.css', { file: 'tokens.css', type: 'text/css; charset=utf-8' }],
  ['/styles.css', { file: 'styles.css', type: 'text/css; charset=utf-8' }],
  ['/directory.css', { file: 'directory.css', type: 'text/css; charset=utf-8' }],
  ['/assets/brand.svg', { file: 'brand.svg', type: 'image/svg+xml' }],
  ['/assets/terminal.png', { file: 'assets/terminal.png', type: 'image/png' }],
  ['/location-map.css', { file: 'location-map.css', type: 'text/css; charset=utf-8' }],
  [
    '/vendor/leaflet.css',
    {
      url: new URL('../node_modules/leaflet/dist/leaflet.css', import.meta.url),
      type: 'text/css; charset=utf-8',
    },
  ],
  [
    '/vendor/leaflet.js',
    {
      url: new URL('../node_modules/leaflet/dist/leaflet.js', import.meta.url),
      type: 'text/javascript; charset=utf-8',
    },
  ],
  ...[
    'app.js',
    'buyer/app.js',
    'buyer/profile.js',
    'icons.js',
    'ui.js',
    'location-map.js',
    'features/location-display.js',
    'features/sources.js',
    'features/routes.js',
    'features/ops-accounts.js',
  ].map((file) => ['/' + file, { file, type: 'text/javascript; charset=utf-8' }]),
]);

function sendJson(response, status, payload, headers = {}) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  response.end(JSON.stringify(payload));
}

function sendError(response, status, code, message, headers) {
  sendJson(response, status, { error: { code, message } }, headers);
}

async function handleRequest(db, request, response) {
  const path = request.url?.split('?', 1)[0];
  const asset = staticFiles.get(path);
  if (!asset && path !== '/api/bootstrap' && path !== '/api/health') {
    sendError(response, 404, 'NOT_FOUND', '没有找到这个地址。');
    return;
  }
  if (request.method !== 'GET') {
    sendError(response, 405, 'METHOD_NOT_ALLOWED', '此地址只支持 GET。', { Allow: 'GET' });
    return;
  }

  if (path === '/api/health') {
    sendJson(response, 200, { status: 'ok' });
    return;
  }
  if (path === '/api/bootstrap') {
    const data = readBootstrap(db, request.headers.authorization);
    if (!data) {
      sendError(response, 401, 'UNAUTHORIZED', '请选择有效的课堂身份。', {
        'WWW-Authenticate': 'Bearer',
      });
      return;
    }
    sendJson(response, 200, data);
    return;
  }

  try {
    // The fixed map is the complete public file list.
    const body = await readFile(asset.url ?? new URL(`../web/${asset.file}`, import.meta.url));
    response.writeHead(200, { 'Content-Type': asset.type, 'Cache-Control': 'no-store' });
    response.end(body);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    sendError(response, 404, 'NOT_FOUND', '没有找到这个文件。');
  }
}

export function createClassroomServer({ dbPath } = {}) {
  const db = openClassroomDatabase(dbPath);
  const server = createServer((request, response) => {
    handleRequest(db, request, response).catch((error) => {
      console.error(error);
      if (response.headersSent) {
        response.destroy();
      } else {
        sendError(response, 500, 'INTERNAL_ERROR', '课堂服务暂时无法读取数据。');
      }
    });
  });
  server.once('close', () => db.close());
  return server;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const host = process.env.HOST || '127.0.0.1';
  const port = Number(process.env.PORT || 3000);
  if (!Number.isInteger(port) || port < 0 || port > 65_535)
    throw new Error('PORT 必须为 0 至 65535 的整数。');
  const server = createClassroomServer();
  server.listen(port, host, () => {
    const displayHost = host.includes(':') ? `[${host}]` : host;
    console.log(`LNGMart 课堂版 http://${displayHost}:${server.address().port}`);
  });
}
