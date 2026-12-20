import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { openClassroomDatabase } from '../server/database.js';
import { createClassroomServer } from '../server/index.js';
import { createGeocoder } from '../server/geocode.js';

function feature(properties, coordinates = [121.14, 31.51]) {
  return { geometry: { type: 'Point', coordinates }, properties };
}

async function classroom(t, { upstream, geocode, ...settings } = {}) {
  const calls = [];
  const server = createClassroomServer({
    dbPath: ':memory:',
    ...settings,
    geocode: {
      photonUrl: 'https://photon.example/map',
      async fetchImpl(url, options) {
        calls.push({ url: new URL(url), options });
        return upstream ? upstream(options) : Response.json({ features: [] });
      },
      ...geocode,
    },
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  async function stop() {
    if (server.listening) await new Promise((resolve) => server.close(resolve));
  }
  t.after(stop);
  async function search(query, role = 'buyer', expected = 200, method = 'GET') {
    const response = await fetch(
      'http://127.0.0.1:' + server.address().port + '/api/geocode?' + query,
      {
        method,
        headers: role ? { Authorization: 'Bearer classroom-' + role } : {},
      },
    );
    const data = await response.json();
    assert.equal(response.status, expected, query);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    if (expected !== 200) assert.ok(data.error?.code && data.error.message);
    return data;
  }
  return { search, calls, stop };
}

test('仅可写实例中的买卖双方可以查询，越权或非法参数不会转发给服务商', async (t) => {
  const { search, calls } = await classroom(t);
  await search('q=太仓', null, 401);
  await search('q=太仓', 'unknown', 401);
  await search('latitude=0&longitude=0', 'ops', 403);
  await search('q=太仓', 'buyer', 405, 'POST');
  for (const q of [
    '',
    'q=',
    'q=%20',
    'q=foo%00',
    'q=foo&q=bar',
    'q=foo&role=buyer',
    'q=' + 'x'.repeat(121),
    'q=foo&latitude=30&longitude=120',
    'latitude=1',
    'lat=1&lon=2',
    'latitude=&longitude=1',
    'latitude=90.1&longitude=180',
    'latitude=-90&longitude=-181',
    'latitude=3e1&longitude=110',
    'latitude=30&longitude=120&latitude=31',
    'latitude=NaN&longitude=100',
  ])
    await search(q, 'seller', 400);
  assert.equal(calls.length, 0);

  const readOnly = await classroom(t, { readOnly: true });
  await readOnly.search('q=上海', 'buyer', 403);
  await readOnly.search('latitude=30&longitude=120', 'seller', 403);
  assert.equal(readOnly.calls.length, 0);
});

test('当前企业可见、有坐标的站点才会命中。课堂名称或编码本地匹配，不外发也不写库', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'lngmart-geocode-'));
  const dbPath = join(dir, 'test.sqlite');
  const db = openClassroomDatabase(dbPath);
  let service;
  t.after(async () => {
    await service?.stop();
    db.close();
    await rm(dir, { recursive: true, force: true });
  });
  db.exec(`
    INSERT INTO buyers VALUES ('buyer-b','另一企业','APPROVED');
    INSERT INTO sellers VALUES ('seller-b','另一卖家');
    INSERT INTO delivery_addresses(id,buyer_id,name,address,status,latitude,longitude) VALUES
      ('another','buyer-b','太仓课堂收货站','别家地址','APPROVED',32,122),
      ('pending','buyer-01','太仓课堂收货站','未开放地址','PENDING',31,121),
      ('no-point','buyer-01','太仓课堂收货站','空坐标地址','APPROVED',31,null),
      ('my-point','buyer-01','太仓课堂收货站东门','另一地址','APPROVED',30,121);
    INSERT INTO source_sites(id,seller_id,name,address,status,latitude,longitude)
      VALUES ('other','seller-b','启海课堂 LNG 接收站','别家来源','ENABLED',31,121);
  `);
  service = await classroom(t, { dbPath });
  const { search, calls } = service;
  const before = db.prepare('PRAGMA data_version').get();
  const own = await search('q=太仓课堂收货站');
  assert.deepEqual(
    own.results.map((item) => item.name),
    ['太仓课堂收货站', '太仓课堂收货站东门'],
  );
  assert.deepEqual(own.results[0].location, { latitude: 31.5078, longitude: 121.145 });
  assert.equal(own.results[0].source, 'classroom');
  assert.equal(own.results[0].id, undefined);
  assert.deepEqual((await search('q=太仓示范用气区')).results, [own.results[0]]);
  assert.deepEqual((await search('q=太仓课堂收货站', 'seller')).results, []);
  assert.deepEqual((await search('q=启海课堂', 'buyer')).results, []);
  const origin = await search('q=启海课堂LNG接收站', 'seller');
  assert.equal(origin.results.length, 1);
  assert.equal(origin.results[0].name, '启海课堂 LNG 接收站');
  assert.deepEqual((await search('q=src-js-001', 'seller')).results, origin.results);
  assert.equal(calls.length, 0);
  assert.deepEqual(db.prepare('PRAGMA data_version').get(), before);
});

test('普通地名兼查在线和本地，优先国内候选，缓存仅保留公开查询结果', async (t) => {
  const { search, calls } = await classroom(t, {
    upstream: () =>
      Response.json({
        features: [
          feature({ countrycode: 'DE', name: '海外候选' }),
          feature({
            countrycode: 'cn',
            name: '太仓站',
            state: '江苏省',
            county: '苏州市',
            city: '太仓市',
            district: '浏河镇',
            street: '站北路',
            extra: 'irrelevant',
          }),
          feature({ countrycode: 'CN', name: '坏点' }, [250, 30]),
          feature({ name: '无定位' }, [null, 31]),
          null,
        ],
      }),
  });
  const response = await search('q=太仓');
  assert.equal(response.results[0].source, 'classroom');
  const remote = await search('q=太仓', 'seller');
  assert.deepEqual(remote.results, response.results.slice(1));
  assert.equal(remote.results.length, 2);
  assert.deepEqual(remote.results[0], {
    name: '太仓站',
    province: '江苏省',
    city: '苏州市',
    district: '太仓市',
    address: '江苏省 苏州市 太仓市 浏河镇 站北路 太仓站',
    location: { latitude: 31.51, longitude: 121.14 },
    source: 'photon',
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url.pathname, '/map/api/');
  assert.deepEqual(Object.fromEntries(calls[0].url.searchParams), { q: '太仓', limit: '5' });
  assert.equal(calls[0].options.redirect, 'error');
  assert.equal(calls[0].options.headers, undefined);
  assert.equal(calls[0].options.body, undefined);
});

test('搜索地标时精确名称优先于地址中包含该地标的课堂站点', async () => {
  const geocode = createGeocoder({
    photonUrl: 'https://photon.example/',
    fetchImpl: async () => Response.json({ features: [feature({ name: '上海虹桥站' })] }),
  });
  const response = await geocode(new URLSearchParams({ q: '上海虹桥站' }), [
    { name: '甲站', address: '上海虹桥站附近', location: { longitude: 121.31, latitude: 31.19 } },
  ]);
  assert.deepEqual(
    response.results.map(({ name }) => name),
    ['上海虹桥站', '甲站'],
  );
});

test('逆查只转发落点和数量，用真实候选 WGS84 坐标，直辖市保留省市区', async (t) => {
  const { search, calls } = await classroom(t, {
    upstream: () =>
      Response.json({
        features: [
          feature(
            {
              state: '上海市',
              county: '浦东新区',
              city: '川沙新镇',
              street: '示例路',
              housenumber: '1号',
            },
            [121.72, 31.18],
          ),
        ],
      }),
  });
  const { results } = await search('latitude=31.19&longitude=121.7');
  assert.equal(calls[0].url.pathname, '/map/reverse/');
  assert.deepEqual(Object.fromEntries(calls[0].url.searchParams), {
    lat: '31.19',
    lon: '121.7',
    limit: '1',
  });
  assert.deepEqual(results, [
    {
      province: '上海市',
      city: '上海市',
      district: '浦东新区',
      name: '示例路',
      address: '上海市 浦东新区 川沙新镇 示例路1号',
      location: { latitude: 31.18, longitude: 121.72 },
      source: 'photon',
    },
  ]);
});

test('在线无命中与停用在线分开，超时、上游报错和超大响应允许手工恢复', async (t) => {
  const empty = await classroom(t);
  assert.deepEqual(await empty.search('latitude=-90&longitude=180'), { results: [] });
  const off = await classroom(t, { geocode: { photonUrl: 'off' } });
  assert.equal((await off.search('q=苏州市')).results.length, 1);
  assert.deepEqual(await off.search('latitude=0&longitude=0'), { results: [], offline: true });
  assert.equal(off.calls.length, 0);
  const replies = [
    () => new Response('busy', { status: 429 }),
    () => new Response('bad data'),
    () => Response.json({ features: [], extra: 'x'.repeat(130 * 1024) }),
    ({ signal }) =>
      new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))),
  ];
  const service = await classroom(t, {
    geocode: { timeoutMs: 35 },
    upstream: (options) => replies.shift()?.(options) ?? Response.json({ features: [] }),
  });
  for (let i = 0; i < 4; i++) {
    const result = await service.search('q=苏州市');
    assert.equal(result.offline, true);
    assert.equal(result.results[0].source, 'classroom');
  }
  assert.equal((await service.search('q=苏州市')).offline, undefined);
  assert.equal(service.calls.length, 5);
});

test('每个实例限制上游请求，缓存命中不计次数，过期后重新查找', async (t) => {
  let time = 0;
  const { search, calls } = await classroom(t, { geocode: { now: () => time } });
  for (let i = 0; i < 12; i++) await search('q=search' + i);
  assert.deepEqual(await search('q=search0'), { results: [] });
  assert.deepEqual(await search('q=search12'), { results: [], offline: true });
  assert.equal(calls.length, 12);
  time += 60000;
  assert.deepEqual(await search('q=search12'), { results: [] });
  time += 300000;
  await search('q=search0');
  assert.equal(calls.length, 14);
});

test('并发相同搜索合并上游请求，两个身份仍各用自己的本地目录', async () => {
  const { promise, resolve } = Promise.withResolvers();
  let calls = 0;
  const search = createGeocoder({
    photonUrl: 'https://photon.example/',
    fetchImpl: async () => {
      calls++;
      await promise;
      return Response.json({ features: [] });
    },
  });
  const params = new URLSearchParams({ q: '太仓' });
  const buyer = search(params, [
    { name: '太仓课堂收货站', address: '站点路', location: { latitude: 31, longitude: 121 } },
  ]);
  const seller = search(params, []);
  const second = search(new URLSearchParams({ q: '北京' }), []);
  const third = search(new URLSearchParams({ q: '天津' }), []);
  resolve();
  assert.equal((await buyer).results[0].name, '太仓课堂收货站');
  assert.deepEqual(await seller, { results: [] });
  assert.deepEqual(await second, { results: [] });
  assert.deepEqual(await third, { results: [], offline: true });
  assert.equal(calls, 2);
});
