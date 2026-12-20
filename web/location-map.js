import { icon } from './icons.js';
import { element } from './ui.js';

let mapAssets;

function loadAsset(tag, attributes) {
  return new Promise((resolve, reject) => {
    const asset = Object.assign(document.createElement(tag), attributes);
    asset.addEventListener('load', resolve, { once: true });
    asset.addEventListener(
      'error',
      () => {
        asset.remove();
        reject(new Error('地图资源加载失败'));
      },
      { once: true },
    );
    document.head.append(asset);
  });
}

function loadMap() {
  mapAssets ??= Promise.all([
    loadAsset('link', { rel: 'stylesheet', href: '/vendor/leaflet.css' }),
    loadAsset('script', { src: '/vendor/leaflet.js' }),
  ])
    .then(() => {
      if (!window.L?.map) throw new Error('地图组件无法加载。');
      return window.L;
    })
    .catch((error) => {
      mapAssets = undefined;
      throw error;
    });
  return mapAssets;
}

function validPoint(point) {
  return (
    Number.isFinite(point?.latitude) &&
    Math.abs(point.latitude) <= 90 &&
    Number.isFinite(point.longitude) &&
    Math.abs(point.longitude) <= 180
  );
}

function setMapView(map, coordinates) {
  if (coordinates.length === 1) map.setView(coordinates[0], 13);
  else map.fitBounds(coordinates, { padding: [52, 52], maxZoom: 14 });
}

function osmLink(point) {
  const anchor = element('a', '在 OpenStreetMap 中查看', 'text-link location-map__external');
  const url = new URL('https://www.openstreetmap.org/');
  url.searchParams.set('mlat', point.latitude);
  url.searchParams.set('mlon', point.longitude);
  url.hash = 'map=14/' + point.latitude + '/' + point.longitude;
  anchor.href = url.href;
  anchor.target = '_blank';
  anchor.rel = 'noopener noreferrer';
  anchor.setAttribute('aria-label', '在 OpenStreetMap 中查看 ' + point.name + '（新标签页）');
  return anchor;
}

function placeMarker(L, map, point, coordinates, index, connected) {
  const name = connected ? (index === 0 ? '起点 · ' : '终点 · ') + point.name : point.name;
  const marker = L.marker(coordinates, {
    icon: L.divIcon({
      className: 'location-map-pin' + (connected && index === 1 ? ' is-destination' : ''),
      html: connected ? (index === 0 ? '起' : '终') : '',
      iconSize: [32, 32],
      iconAnchor: [16, 16],
    }),
    alt: name,
    title: name,
  }).addTo(map);
  marker.getElement().setAttribute('aria-label', name);
  const popup = element('div', undefined, 'location-map-popup');
  popup.append(
    element('strong', name),
    element('span', 'WGS84 · ' + point.latitude.toFixed(6) + ', ' + point.longitude.toFixed(6)),
  );
  marker.bindPopup(popup);
}

function loadTiles(L, map, showStatus) {
  const tiles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution:
      '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  });
  let loaded = false;
  let failed = false;
  tiles.on('loading', () => {
    loaded = false;
    failed = false;
    showStatus('正在加载底图…');
  });
  tiles.on('tileload', () => {
    loaded = true;
  });
  tiles.on('tileerror', () => {
    failed = true;
  });
  tiles.on('load', () => {
    if (failed) {
      const hasTiles = loaded || tiles.getContainer()?.querySelector('img.leaflet-tile-loaded');
      const message = hasTiles ? '部分底图暂时无法加载。' : '底图暂时无法加载，仍可查看位置标记。';
      showStatus(message, () => {
        tiles.remove();
        loadTiles(L, map, showStatus);
      });
    } else showStatus('');
  });
  tiles.addTo(map);
}

function mapFrame(label) {
  const canvas = element('div', undefined, 'location-map__canvas');
  canvas.setAttribute('role', 'region');
  canvas.setAttribute('aria-label', label);
  const feedback = element('div', undefined, 'location-map__feedback');
  const message = element('span');
  message.setAttribute('role', 'status');
  const retry = element('button', '重试地图', 'button compact');
  retry.prepend(icon('refresh', 16));
  retry.type = 'button';
  feedback.append(message, retry);
  const attribution = element('a', '© OpenStreetMap contributors', 'text-link');
  attribution.href = 'https://www.openstreetmap.org/copyright';
  attribution.target = '_blank';
  attribution.rel = 'noopener noreferrer';
  attribution.hidden = true;

  function showStatus(label, action) {
    message.textContent = label;
    retry.hidden = !action;
    retry.onclick = action ?? null;
    feedback.hidden = !label;
  }

  return { canvas, feedback, retry, attribution, showStatus };
}

function mountMap(section, frame, signal, configure, { preserveCenter = false, ...options } = {}) {
  const { canvas, retry, attribution, showStatus } = frame;
  async function mount() {
    if (!section.isConnected || signal?.aborted) return;
    showStatus('正在加载地图…');
    let L;
    try {
      L = await loadMap();
    } catch {
      if (section.isConnected && !signal?.aborted) {
        attribution.hidden = false;
        showStatus('地图组件无法加载。', mount);
      }
      return;
    }
    if (!section.isConnected || signal?.aborted) return;
    attribution.hidden = true;

    const map = L.map(canvas, {
      scrollWheelZoom: false,
      maxZoom: 19,
      zoomControl: false,
      ...options,
    });
    map.attributionControl.setPrefix(false);
    L.control
      .zoom({
        zoomInTitle: '放大地图',
        zoomOutTitle: '缩小地图',
      })
      .addTo(map);
    configure(L, map);
    showStatus('');
    loadTiles(L, map, showStatus);

    const size = new ResizeObserver(() => map.invalidateSize({ pan: preserveCenter }));
    size.observe(canvas);
    const removal = new MutationObserver(() => {
      if (!section.isConnected) dispose();
    });
    function dispose() {
      size.disconnect();
      removal.disconnect();
      signal?.removeEventListener('abort', dispose);
      retry.onclick = null;
      map.remove();
    }
    if (signal) signal.addEventListener('abort', dispose, { once: true });
    else removal.observe(document.body, { childList: true, subtree: true });
  }

  showStatus('正在加载地图…');
  requestAnimationFrame(mount);
}

export function locationMap({ points, connect = false, signal }) {
  const section = element('div', undefined, 'location-map');
  const places = points.filter(validPoint);
  if (!places.length) {
    section.append(
      element('p', '这条记录未录入有效坐标，已登记的地址仍可在详情中查看。', 'location-map__empty'),
    );
    return section;
  }

  const connected = connect && places.length === 2;
  const frame = mapFrame(connected ? '配送起点和终点地图' : '地点地图');
  const { canvas, feedback, attribution } = frame;
  const footer = element('div', undefined, 'location-map__footer');
  const reset = element('button', connected ? '定位两端' : '定位标记', 'button compact');
  reset.prepend(icon('pin', 16));
  reset.type = 'button';
  reset.hidden = true;
  footer.append(reset, attribution);
  if (connected) {
    const legend = element('ul', undefined, 'location-map__legend');
    for (const [key, label] of [
      ['起', '货源地'],
      ['终', '收货地'],
    ]) {
      const item = element('li');
      item.append(element('span', key, 'location-map__key'), document.createTextNode(label));
      legend.append(item);
    }
    footer.append(legend);
  } else {
    footer.append(osmLink(places[0]));
  }
  section.append(canvas, feedback, footer);

  mountMap(section, frame, signal, (L, map) => {
    const coordinates = places.map((point) => [point.latitude, point.longitude]);
    setMapView(map, coordinates);
    if (connected) {
      L.polyline(coordinates, {
        color: 'var(--color-accent)',
        weight: 3,
        dashArray: '7 7',
        interactive: false,
      }).addTo(map);
    }
    places.forEach((point, index) =>
      placeMarker(L, map, point, coordinates[index], index, connected),
    );
    reset.hidden = false;
    reset.addEventListener('click', () => setMapView(map, coordinates));
  });
  return section;
}

// The tip is at (22, 46) in the SVG. Include the one-pixel outer half of the stroke.
function pointMarker(L, coordinates) {
  const pin = L.divIcon({
    className: 'point-map-pin',
    iconSize: [44, 48],
    iconAnchor: [22, 47],
    html: `<svg aria-hidden="true" viewBox="0 0 44 48" width="44" height="48">
      <path d="M22 46C18 41 5 29.5 5 18.5a17 17 0 1 1 34 0C39 29.5 26 41 22 46Z"
            fill="currentColor" stroke="white" stroke-width="2" stroke-linejoin="round"/>
      <circle cx="22" cy="18.5" r="7" fill="white"/>
    </svg>`,
  });
  return L.marker(coordinates, {
    icon: pin,
    draggable: true,
    keyboard: false,
    title: '拖动标记调整位置',
  });
}

function pointFromLatLng(latlng) {
  const { lat, lng } = Math.abs(latlng.lng) > 180 ? latlng.wrap() : latlng;
  return { latitude: lat, longitude: lng };
}

export function createPointMap({ point, onPick, signal }) {
  const section = element('div', undefined, 'location-map point-map');
  const frame = mapFrame('地图选点');
  section.append(frame.canvas, frame.feedback, frame.attribution);
  let selected = validPoint(point) ? point : null;
  let map;
  let draw;

  function setPoint(next, center = true) {
    if (signal?.aborted) return;
    // A search or a manual edit can finish before Leaflet has loaded.
    selected = validPoint(next) ? next : null;
    draw?.(center);
  }

  function getCenter() {
    return map ? pointFromLatLng(map.getCenter()) : null;
  }

  function pick(latlng) {
    if (!map || signal?.aborted) return;
    const location = pointFromLatLng(latlng);
    setPoint(location, false);
    onPick(location);
  }

  function connect(L, instance) {
    map = instance;
    let marker;
    draw = (center) => {
      if (!selected) {
        marker?.remove();
        marker = null;
        return;
      }
      const coordinates = [selected.latitude, selected.longitude];
      if (center) map.setView(coordinates, Math.max(16, map.getZoom() ?? 0), { animate: false });
      if (marker) {
        marker.setLatLng(coordinates);
      } else {
        marker = pointMarker(L, coordinates).addTo(map);
        marker.on('dragend', (event) => {
          if (event.target === marker) pick(marker.getLatLng());
        });
      }
    };
    // The initial view is only a place to start browsing. It must never select a point.
    if (selected) draw(true);
    else map.setView([31.43, 121.12], 10);
    map.on('click', (event) => pick(event.latlng));
    map.once('unload', () => {
      map = null;
      draw = null;
    });
  }

  mountMap(section, frame, signal, connect, {
    preserveCenter: true,
    zoomAnimation: false,
    doubleClickZoom: false,
    worldCopyJump: true,
    minZoom: 2,
  });
  return { element: section, setPoint, getCenter };
}
