const defaultPhoton = 'https://photon.komoot.io/';
const cacheLifetime = 5 * 60_000;
const maxResponseBytes = 128 * 1024;

function validPoint(latitude, longitude) {
  return (
    Number.isFinite(latitude) &&
    Math.abs(latitude) <= 90 &&
    Number.isFinite(longitude) &&
    Math.abs(longitude) <= 180
  );
}

function queryFields(params) {
  if (params.size === 1 && params.has('q')) {
    const text = params.get('q');
    if (!text.trim() || text.length > 120 || /[\p{Cc}\uFFFD]/u.test(text)) return null;
    return { q: text.trim(), limit: 5 };
  }
  if (params.size !== 2 || !params.has('latitude') || !params.has('longitude')) return null;
  const values = [params.get('latitude'), params.get('longitude')];
  if (!values.every((v) => v.length <= 24 && /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(v))) return null;
  const [lat, lon] = values.map(Number);
  return validPoint(lat, lon) ? { lat, lon, limit: 1 } : null;
}

function localMatches(places, q) {
  const normalize = (value) => (value || '').toLowerCase().replace(/\s+/g, '');
  const term = normalize(q);
  const exact = [];
  const partial = [];
  for (const { name, code, address, province, city, district, location } of places) {
    if (!validPoint(location?.latitude, location?.longitude)) continue;
    const keys = [name, code, address].map(normalize);
    const area = normalize([province, city, district, address].join(''));
    if (!keys.some((s) => s.includes(term)) && !area.includes(term)) continue;
    const target = keys.includes(term) ? exact : partial;
    target.push({
      name,
      province: province ?? '',
      city: city ?? '',
      district: district ?? '',
      address,
      location,
      source: 'classroom',
    });
  }
  return {
    results: [...exact, ...partial].slice(0, 5),
    localOnly: exact.length > 0 || /课堂|示范|^(src|dst)-/i.test(q),
  };
}

function text(field) {
  return typeof field === 'string' ? field.trim().slice(0, 60) : '';
}

function photonPlace(feature) {
  const { geometry, properties: p } = feature ?? {};
  if (!p || geometry?.type !== 'Point' || !Array.isArray(geometry.coordinates)) return null;
  const [longitude, latitude] = geometry.coordinates;
  if (!validPoint(latitude, longitude)) return null;

  // Chinese municipalities share their province and city. Photon may put a
  // prefecture in county and a town in city, or a county-level city in county.
  const [state, county, locality, area, street, number, label] = [
    p.state,
    p.county,
    p.city,
    p.district,
    p.street,
    p.housenumber,
    p.name,
  ].map(text);
  const municipality = [state, locality].find((s) => /^(上海|北京|天津|重庆)市?$/.test(s));
  const province = state || municipality || '';
  const city =
    municipality ||
    (/(?:市|自治州|地区|盟)$/u.test(county)
      ? county
      : /(?:区|县|镇|乡|街道|村)$/u.test(locality)
        ? ''
        : locality);
  const district = [county, area, locality].find((s) => s !== city && /[区县旗市]$/u.test(s)) || '';
  const name = label || street || area || locality || county || state;
  if (!name) return null;
  const parts = new Set([province, city, county, district, locality, area, street + number, label]);
  const address = [...parts].filter(Boolean).join(' ').slice(0, 200);
  return {
    name,
    province,
    city,
    district,
    address,
    location: { latitude, longitude },
    source: 'photon',
  };
}

async function photonResults(response, limit) {
  if (
    !response.ok ||
    !response.body ||
    Number(response.headers.get('content-length')) > maxResponseBytes
  ) {
    await response.body?.cancel();
    throw new Error('地点服务响应不可用');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > maxResponseBytes) throw new Error('地点服务响应过大');
    chunks.push(chunk);
  }
  const { features } = JSON.parse(Buffer.concat(chunks).toString());
  if (!Array.isArray(features)) throw new Error('地点结果格式不正确');
  const domestic = (feature) => text(feature?.properties?.countrycode).toUpperCase() === 'CN';
  return features
    .slice(0, 20)
    .sort((a, b) => Number(domestic(b)) - Number(domestic(a)))
    .map(photonPlace)
    .filter(Boolean)
    .slice(0, limit);
}

function serviceRoot(value) {
  if (value === 'off' || !URL.canParse(value)) return null;
  const url = new URL(value);
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    return null;
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  return url;
}

export function createGeocoder({
  photonUrl = process.env.CLASSROOM_PHOTON_URL ?? defaultPhoton,
  fetchImpl = fetch,
  now = Date.now,
  timeoutMs = 5000,
} = {}) {
  const root = serviceRoot(photonUrl);
  // Only public Photon responses enter the cache. Classroom rows are always
  // obtained from the caller's freshly authorized directory.
  const cache = new Map();
  const pending = new Map();
  const starts = [];

  async function online(fields) {
    if (!root) return null;
    const url = new URL(fields.q ? 'api/' : 'reverse/', root);
    url.search = new URLSearchParams(fields).toString();
    const key = url.href;
    const time = now();
    const hit = cache.get(key);
    if (hit && hit.expires > time) return hit.results;
    if (pending.has(key)) return pending.get(key);
    while (starts.length && starts[0] <= time - 60_000) starts.shift();
    if (starts.length >= 12 || pending.size >= 2) return null;
    starts.push(time);
    const request = fetchImpl(key, {
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'error',
    }).then((response) => photonResults(response, fields.limit));
    pending.set(key, request);
    try {
      const results = await request;
      cache.delete(key);
      if (cache.size >= 64) cache.delete(cache.keys().next().value);
      cache.set(key, { expires: time + cacheLifetime, results });
      return results;
    } finally {
      pending.delete(key);
    }
  }

  return async (params, places) => {
    const fields = queryFields(params);
    if (!fields) return null;
    const local = fields.q ? localMatches(places, fields.q) : { results: [] };
    if (local.localOnly) return { results: local.results };
    const external = await online(fields).catch(() => null);
    if (!external) return { results: local.results, offline: true };
    const nearby = external.length ? local.results.slice(0, 3) : local.results;
    // A saved station may mention a landmark in its address. Prefer the landmark itself.
    const results = [...nearby, ...external];
    if (fields.q) results.sort((a, b) => Number(b.name === fields.q) - Number(a.name === fields.q));
    return { results };
  };
}
