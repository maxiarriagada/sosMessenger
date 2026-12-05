const CACHE_NAME = 'lora-messenger-web-v36';

const APP_SHELL = [
  './',
  './index.html',
  './index.html?v=36',
  './styles.css?v=36',
  './app.js?v=36',
  './lm_api.js',
  './lm_ble.js',
  './lm_chat_store.js',
  './lm_geo.js',
  './lm_group_sync.js',
  './lm_groups.js',
  './lm_names.js',
  './lm_offline_maps.js',
  './lm_packets.js',
  './lm_track.js',
  './lm_track_store.js',
  './maps/catalog.json?v=36',
  './vendor/leaflet/leaflet.js',
  './vendor/leaflet/leaflet.css',
  './vendor/protomaps-leaflet/protomaps-leaflet.js?v=36',
  './manifest.webmanifest',
  './icons/icon.svg',
  './icons/icon-180.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
];

const OFFLINE_DB_NAME = 'lm_offline_maps_v1';
const OFFLINE_STORE = 'regions';

function openOfflineDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(OFFLINE_DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(OFFLINE_STORE)) {
        db.createObjectStore(OFFLINE_STORE, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('No se pudo abrir IndexedDB'));
  });
}

async function readOfflineBlob(zoneId) {
  const db = await openOfflineDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(OFFLINE_STORE, 'readonly');
    const request = tx.objectStore(OFFLINE_STORE).get(zoneId);
    request.onsuccess = () => resolve(request.result?.blob || null);
    request.onerror = () => reject(request.error || new Error('No se pudo leer el mapa'));
    tx.oncomplete = () => db.close();
  });
}

function parseRangeHeader(value, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(String(value || '').trim());
  if (!match || (!match[1] && !match[2])) {
    return null;
  }
  if (!match[1]) {
    const suffix = Number(match[2]);
    if (!Number.isFinite(suffix) || suffix <= 0) {
      return null;
    }
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(match[1]);
  const end = match[2] ? Number(match[2]) : size - 1;
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) {
    return null;
  }
  return { start, end: Math.min(end, size - 1) };
}

async function serveOfflineMap(request, zoneId) {
  let blob;
  try {
    blob = await readOfflineBlob(zoneId);
  } catch (_) {
    return new Response('No se pudo leer el mapa', { status: 500 });
  }
  if (!blob) {
    return new Response('Mapa no descargado', { status: 404 });
  }
  if (blob.size === 0) {
    return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */0`, 'Accept-Ranges': 'bytes' } });
  }
  const range = parseRangeHeader(request.headers.get('range'), blob.size);
  if (!range) {
    return new Response(blob, {
      headers: {
        'Content-Type': 'application/octet-stream',
        'Accept-Ranges': 'bytes',
        'Content-Length': String(blob.size),
      },
    });
  }
  if (range.start >= blob.size) {
    return new Response(null, {
      status: 416,
      headers: { 'Content-Range': `bytes */${blob.size}`, 'Accept-Ranges': 'bytes' },
    });
  }
  return new Response(blob.slice(range.start, range.end + 1), {
    status: 206,
    headers: {
      'Content-Type': 'application/octet-stream',
      'Accept-Ranges': 'bytes',
      'Content-Length': String(range.end - range.start + 1),
      'Content-Range': `bytes ${range.start}-${range.end}/${blob.size}`,
    },
  });
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') {
    return;
  }
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) {
    return;
  }
  if (url.pathname.includes('/offline/') && url.pathname.endsWith('.pmtiles')) {
    const zoneId = decodeURIComponent(url.pathname.split('/').pop().slice(0, -8));
    event.respondWith(serveOfflineMap(event.request, zoneId));
    return;
  }
  if (url.pathname.endsWith('.pmtiles')) {
    return;
  }
  event.respondWith(
    fetch(event.request, { cache: 'no-store' })
      .then((response) => {
        if (response.ok && response.type === 'basic') {
          const copy = response.clone();
          caches
            .open(CACHE_NAME)
            .then((cache) => cache.put(event.request, copy))
            .catch(() => {});
        }
        return response;
      })
      .catch(async () => {
        const cached = await caches.match(event.request);
        if (cached) {
          return cached;
        }
        if (event.request.mode === 'navigate') {
          return caches.match('./index.html');
        }
        return Response.error();
      }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || './#chat', self.location.href).href;
  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then((windows) => {
        const existing = windows.find((window) => window.url === target);
        if (existing) {
          return existing.focus();
        }
        return self.clients.openWindow(target);
      }),
  );
});
