import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { CatalogError, setupSeller, writeCatalog } from './catalog.js';
import { findIdentity, readBootstrap, readSetup } from './bootstrap.js';
import { openClassroomDatabase } from './database.js';
import { createGeocoder } from './geocode.js';
import { dispatchTrading } from './trading/router.js';

const index = { file: 'index.html', type: 'text/html; charset=utf-8' };
const buyerIndex = { file: 'buyer/index.html', type: 'text/html; charset=utf-8' };
const staticFiles = new Map([
  ['/setup', { file: 'setup.html', type: index.type }],
  ['/setup/', { file: 'setup.html', type: index.type }],
  ['/catalog.css', { file: 'catalog.css', type: 'text/css; charset=utf-8' }],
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
    'setup.js',
    'buyer/app.js',
    'buyer/profile.js',
    'icons.js',
    'ui.js',
    'location-map.js',
    'features/catalog-editor.js',
    'features/location-picker.js',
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

async function handleRequest(db, request, response, settings) {
  const path = request.url?.split('?', 1)[0];
  const catalog = /^\/api\/(delivery-addresses|source-sites|routes)(?:\/([a-zA-Z0-9_-]+))?$/.exec(
    path,
  );
  if (catalog && settings.readOnly) {
    return sendError(response, 403, 'READ_ONLY', '当前实例仅供查看。');
  }
  const setup = path === '/api/setup' || catalog?.[1] === 'routes';
  if (
    setup &&
    (!settings.setupKey || request.headers.authorization !== 'Bearer ' + settings.setupKey)
  ) {
    return sendError(response, 403, 'FORBIDDEN', '请从当前服务的启动终端重新打开课堂配置链接。');
  }
  if (path === '/api/setup') {
    if (request.method !== 'GET')
      return sendError(response, 405, 'METHOD_NOT_ALLOWED', '此地址只支持 GET。', { Allow: 'GET' });
    return sendJson(response, 200, readSetup(db, setupSeller));
  }
  if (catalog) {
    const [, resource, id] = catalog;
    const method = id ? 'PUT' : 'POST';
    if (request.method !== method)
      return sendError(response, 405, 'METHOD_NOT_ALLOWED', '此地址只支持 ' + method + '。', {
        Allow: method,
      });
    try {
      const result = await writeCatalog(db, request, resource, id, settings.setupKey);
      return sendJson(response, id ? 200 : 201, result);
    } catch (error) {
      if (!(error instanceof CatalogError)) throw error;
      return sendError(response, error.status, error.code, error.message);
    }
  }
  // 交易模块统一入口：未被任何模块认领的 /api 路径继续走底座 404/405。
  if (path.startsWith('/api/')) {
    const handled = await dispatchTrading({
      db,
      request,
      response,
      path,
      query: new URLSearchParams(request.url.slice(path.length)),
      settings,
      sendJson: (status, payload, headers) => sendJson(response, status, payload, headers),
      sendError: (status, code, message, headers) =>
        sendError(response, status, code, message, headers),
    });
    if (handled) return;
  }
  // 课堂凭证图片（data/uploads/）只读放行；文件名白名单杜绝路径穿越。
  const uploadMatch = /^\/uploads\/([A-Za-z0-9_-]+\.(?:jpg|jpeg|png|webp))$/.exec(path);
  if (uploadMatch) {
    const imageTypes = {
      jpg: 'image/jpeg',
      jpeg: 'image/jpeg',
      png: 'image/png',
      webp: 'image/webp',
    };
    try {
      const body = await readFile(new URL('../data/uploads/' + uploadMatch[1], import.meta.url));
      response.writeHead(200, {
        'Content-Type': imageTypes[uploadMatch[1].split('.').pop()],
        'Cache-Control': 'no-store',
      });
      response.end(body);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      sendError(response, 404, 'NOT_FOUND', '没有找到这个文件。');
    }
    return;
  }
  // web/features/ 与 web/buyer/ 下任意 .js 均可服务（目录前缀 + 存在性判断）。
  // 目录段不含点号、文件名不允许以点开头，杜绝路径穿越；数据文件仍不可访问。
  const featureScript =
    /^\/(?:features|buyer)\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*\.js$/.test(path);
  const asset =
    staticFiles.get(path) ??
    (featureScript ? { file: path.slice(1), type: 'text/javascript; charset=utf-8' } : null);
  if (!asset && !['/api/bootstrap', '/api/health', '/api/geocode'].includes(path)) {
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
  if (path === '/api/bootstrap' || path === '/api/geocode') {
    const data = readBootstrap(db, request.headers.authorization);
    if (!data) {
      sendError(response, 401, 'UNAUTHORIZED', '请选择有效的课堂身份。', {
        'WWW-Authenticate': 'Bearer',
      });
      return;
    }
    const catalogWritable = !settings.readOnly && ['buyer', 'seller'].includes(data.identity.role);
    if (path === '/api/geocode') {
      if (!catalogWritable)
        return sendError(response, 403, 'FORBIDDEN', '当前身份或实例不能查询地点。');
      const params = new URLSearchParams(request.url.slice(path.length));
      const places = data.identity.role === 'buyer' ? data.deliveryAddresses : data.sourceDirectory;
      const result = await settings.geocode(params, places);
      if (!result)
        return sendError(
          response,
          400,
          'INVALID_INPUT',
          '请填写 1 至 120 个字符的搜索词，或一组有效经纬度。',
        );
      return sendJson(response, 200, result);
    }
    sendJson(response, 200, { ...data, catalogWritable });
    return;
  }

  try {
    // 固定映射 + features/buyer 目录白名单共同构成公开文件清单。
    const body = await readFile(asset.url ?? new URL(`../web/${asset.file}`, import.meta.url));
    response.writeHead(200, { 'Content-Type': asset.type, 'Cache-Control': 'no-store' });
    response.end(body);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    sendError(response, 404, 'NOT_FOUND', '没有找到这个文件。');
  }
}

export function createClassroomServer({ dbPath, setupKey, readOnly = false, geocode } = {}) {
  const db = openClassroomDatabase(dbPath);
  const settings = {
    readOnly,
    geocode: createGeocoder(geocode),
    // A classroom identity can never double as the private setup credential.
    setupKey: !readOnly && setupKey && !findIdentity(db, 'Bearer ' + setupKey) ? setupKey : null,
  };
  const server = createServer((request, response) => {
    handleRequest(db, request, response, settings).catch((error) => {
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
  const readOnly = process.env.CLASSROOM_READ_ONLY === '1';
  const setupKey =
    !readOnly && ['localhost', '127.0.0.1', '::1'].includes(host) ? randomUUID() : null;
  const server = createClassroomServer({ setupKey, readOnly });
  server.listen(port, host, () => {
    const displayHost = host.includes(':') ? `[${host}]` : host;
    const origin = `http://${displayHost}:${server.address().port}`;
    console.log('LNGMart 课堂版 ' + origin);
    if (setupKey) console.log('仅本机备课，线路与运费配置 ' + origin + '/setup/#' + setupKey);
  });
}
