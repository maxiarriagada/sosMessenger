export const OFFLINE_MODE_KEY = 'lm_offline_mode_v1';
export const ACTIVE_REGION_KEY = 'lm_offline_region_v1';
export const CATALOG_URL = './maps/catalog.json?v=18';

const DB_NAME = 'lm_offline_maps_v1';
const STORE = 'regions';

export function normalizeText(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

export function formatBytes(value) {
  const bytes = Math.max(0, Number(value) || 0);
  if (bytes < 1024) {
    return `${Math.round(bytes)} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} kB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function findZone(catalog, zoneId) {
  if (!catalog || !Array.isArray(catalog.countries) || !zoneId) {
    return null;
  }
  for (const country of catalog.countries) {
    const zone = country.zones?.find((item) => item.id === zoneId);
    if (zone) {
      return { ...zone, countryId: country.id, countryName: country.nameEs || country.name };
    }
  }
  return null;
}

export function availableZones(catalog) {
  if (!catalog || !Array.isArray(catalog.countries)) {
    return [];
  }
  return catalog.countries.flatMap((country) =>
    (country.zones || [])
      .filter((zone) => zone.available)
      .map((zone) => ({ ...zone, countryId: country.id, countryName: country.nameEs || country.name })),
  );
}

export function zoneBounds(zone) {
  const bbox = zone?.bbox;
  if (!Array.isArray(bbox) || bbox.length !== 4 || !bbox.every(Number.isFinite)) {
    return null;
  }
  return [
    [bbox[1], bbox[0]],
    [bbox[3], bbox[2]],
  ];
}

export function validateCatalog(catalog) {
  const errors = [];
  if (!catalog || !Array.isArray(catalog.countries)) {
    return ['catálogo sin countries'];
  }
  const countryIds = new Set();
  const zoneIds = new Set();
  for (const country of catalog.countries) {
    if (!country.id || countryIds.has(country.id)) {
      errors.push(`country inválido o repetido: ${country.id || 'sin id'}`);
    }
    countryIds.add(country.id);
    if (!country.name && !country.nameEs) {
      errors.push(`country sin nombre: ${country.id}`);
    }
    if (!Array.isArray(country.zones) || country.zones.length === 0) {
      errors.push(`country sin zonas: ${country.id}`);
      continue;
    }
    for (const zone of country.zones) {
      if (!zone.id || zoneIds.has(zone.id)) {
        errors.push(`zona inválida o repetida: ${zone.id || 'sin id'}`);
      }
      zoneIds.add(zone.id);
      if (!zone.name) {
        errors.push(`zona sin nombre: ${zone.id}`);
      }
      if (zone.available) {
        if (!zone.file || !zone.file.endsWith('.pmtiles')) {
          errors.push(`zona disponible sin archivo PMTiles: ${zone.id}`);
        }
        if (!zoneBounds(zone)) {
          errors.push(`zona disponible con bbox inválido: ${zone.id}`);
        }
        if (!Number.isFinite(zone.size) || zone.size <= 0) {
          errors.push(`zona disponible con tamaño inválido: ${zone.id}`);
        }
        if (!zone.sha256 || !/^[0-9a-f]{64}$/i.test(zone.sha256)) {
          errors.push(`zona disponible con sha256 inválido: ${zone.id}`);
        }
        if (!Number.isFinite(zone.maxZoom) || zone.maxZoom < 0 || zone.maxZoom > 22) {
          errors.push(`zona disponible con zoom inválido: ${zone.id}`);
        }
      }
    }
  }
  return errors;
}

export async function loadCatalog() {
  const response = await fetch(CATALOG_URL, { cache: 'no-store' });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  return response.json();
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) {
      reject(new Error('IndexedDB no disponible'));
      return;
    }
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('No se pudo abrir IndexedDB'));
  });
}

export async function getRegion(zoneId) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly');
    const request = tx.objectStore(STORE).get(zoneId);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error || new Error('No se pudo leer el mapa'));
    tx.oncomplete = () => db.close();
  });
}

export async function listRegions() {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly');
    const request = tx.objectStore(STORE).getAll();
    request.onsuccess = () => {
      const records = (request.result || [])
        .filter((record) => record?.id && record?.blob)
        .map((record) => ({ id: record.id, meta: record.meta || {} }));
      resolve(records);
    };
    request.onerror = () => reject(request.error || new Error('No se pudieron listar los mapas'));
    tx.oncomplete = () => db.close();
  });
}

export async function putRegion(zoneId, blob, meta) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put({ id: zoneId, blob, meta });
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error || new Error('No se pudo guardar el mapa'));
    };
  });
}

export async function deleteRegion(zoneId) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).delete(zoneId);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error || new Error('No se pudo borrar el mapa'));
    };
  });
}

async function sha256Hex(buffer) {
  if (!globalThis.crypto?.subtle) {
    return null;
  }
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function downloadRegion(zone, { onProgress, signal } = {}) {
  if (!zone?.file) {
    throw new Error('Zona sin archivo');
  }
  const url = `./${zone.file}?v=${encodeURIComponent(zone.version || '1')}`;
  const response = await fetch(url, { signal, cache: 'no-store' });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  const total = Number(response.headers.get('content-length')) || zone.size || 0;
  onProgress?.(0, total);
  let buffer;
  if (response.body?.getReader) {
    const reader = response.body.getReader();
    const chunks = [];
    let loaded = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      chunks.push(value);
      loaded += value.byteLength;
      onProgress?.(loaded, total);
    }
    const bytes = new Uint8Array(loaded);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    buffer = bytes.buffer;
  } else {
    buffer = await response.arrayBuffer();
    onProgress?.(buffer.byteLength, total);
  }
  if (zone.sha256) {
    const hash = await sha256Hex(buffer);
    if (hash && hash.toLowerCase() !== zone.sha256.toLowerCase()) {
      throw new Error('El archivo descargado no coincide con su checksum');
    }
  }
  const blob = new Blob([buffer], { type: 'application/octet-stream' });
  await putRegion(zone.id, blob, { ...zone, downloadedAt: new Date().toISOString() });
  return blob;
}
