export const API_CONFIG_KEY = 'lm_api_config_v1';
export const API_SESSION_KEY = 'lm_api_session_v1';

export function normalizeApiUrl(value) {
  const raw = String(value ?? '').trim();
  if (!raw) {
    return '';
  }
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  try {
    const url = new URL(withScheme);
    url.hash = '';
    url.search = '';
    url.pathname = url.pathname.replace(/\/+$/, '');
    return url.toString().replace(/\/+$/, '');
  } catch (_) {
    return '';
  }
}

function storage() {
  try {
    return globalThis.localStorage || null;
  } catch (_) {
    return null;
  }
}

function readJson(key, fallback) {
  const store = storage();
  if (!store) {
    return fallback;
  }
  try {
    const raw = store.getItem(key);
    return raw === null ? fallback : JSON.parse(raw) ?? fallback;
  } catch (_) {
    return fallback;
  }
}

function writeJson(key, value) {
  const store = storage();
  if (!store) {
    return;
  }
  try {
    if (value === null) {
      store.removeItem(key);
    } else {
      store.setItem(key, JSON.stringify(value));
    }
  } catch (_) {}
}

export function normalizeApiConfig(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { url: '', fleetCode: '', enrollSecret: '' };
  }
  return {
    url: normalizeApiUrl(raw.url),
    fleetCode: String(raw.fleetCode ?? '').trim(),
    enrollSecret: String(raw.enrollSecret ?? '').trim(),
  };
}

export function loadApiConfig() {
  return normalizeApiConfig(readJson(API_CONFIG_KEY, null));
}

export function saveApiConfig(config) {
  writeJson(API_CONFIG_KEY, normalizeApiConfig(config));
}

export function normalizeApiSession(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const token = String(raw.token ?? '').trim();
  const nodeId = String(raw.nodeId ?? '').trim().toUpperCase();
  if (!token || !nodeId) {
    return null;
  }
  return {
    token,
    nodeId,
    fleetId: String(raw.fleetId ?? '').trim(),
    revision: Number(raw.revision) || 0,
    savedAt: raw.savedAt ? String(raw.savedAt) : '',
  };
}

export function loadApiSession() {
  return normalizeApiSession(readJson(API_SESSION_KEY, null));
}

export function saveApiSession(session) {
  writeJson(API_SESSION_KEY, normalizeApiSession(session));
}

export function clearApiSession() {
  writeJson(API_SESSION_KEY, null);
}

export function createOpId(prefix = 'op') {
  if (globalThis.crypto?.randomUUID) {
    return `${prefix}_${globalThis.crypto.randomUUID().replace(/-/g, '')}`;
  }
  return `${prefix}_${Date.now().toString(36)}${Math.random()
    .toString(36)
    .slice(2, 10)}`;
}

export class ApiError extends Error {
  constructor(message, status = 0, payload = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.payload = payload;
  }
}

export class LmApi {
  constructor({ baseUrl = '', token = '', timeoutMs = 15000 } = {}) {
    this.baseUrl = normalizeApiUrl(baseUrl);
    this.token = String(token ?? '').trim();
    this.timeoutMs = timeoutMs;
  }

  setBaseUrl(value) {
    this.baseUrl = normalizeApiUrl(value);
    return this;
  }

  setToken(value) {
    this.token = String(value ?? '').trim();
    return this;
  }

  async request(path, { method = 'GET', body = null, token = this.token } = {}) {
    if (!this.baseUrl) {
      throw new ApiError('Configurá la URL del servidor.', 0);
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await fetch(`${this.baseUrl}${path}`, {
        method,
        cache: 'no-store',
        signal: controller.signal,
        headers: {
          ...(body !== null ? { 'Content-Type': 'application/json' } : {}),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        ...(body !== null ? { body: JSON.stringify(body) } : {}),
      });
      let payload = null;
      const text = await response.text();
      if (text) {
        try {
          payload = JSON.parse(text);
        } catch (_) {
          payload = { error: text };
        }
      }
      if (!response.ok) {
        throw new ApiError(
          payload?.error || `Error HTTP ${response.status}`,
          response.status,
          payload,
        );
      }
      return payload;
    } catch (error) {
      if (error?.name === 'AbortError') {
        throw new ApiError('El servidor no respondió a tiempo.', 0);
      }
      if (error instanceof ApiError) {
        throw error;
      }
      throw new ApiError(
        globalThis.navigator?.onLine === false
          ? 'Sin conexión a internet.'
          : 'No se pudo conectar con el servidor.',
        0,
      );
    } finally {
      clearTimeout(timer);
    }
  }

  async enroll({ fleetCode, nodeId, enrollSecret, clientId, platform }) {
    return this.request('/v1/enroll', {
      method: 'POST',
      token: '',
      body: { fleetCode, nodeId, enrollSecret, clientId, platform },
    });
  }

  async sync({ sinceRevision = 0, ops = [] } = {}) {
    return this.request('/v1/sync', {
      method: 'POST',
      body: { sinceRevision, ops },
    });
  }

  async listNodes() {
    return this.request('/v1/admin/nodes');
  }

  async approveNode(nodeId) {
    return this.request(
      `/v1/admin/nodes/${encodeURIComponent(nodeId)}/approve`,
      { method: 'POST', body: {} },
    );
  }

  async rejectNode(nodeId) {
    return this.request(
      `/v1/admin/nodes/${encodeURIComponent(nodeId)}/reject`,
      { method: 'POST', body: {} },
    );
  }

  async setNodeRole(nodeId, role) {
    return this.request(
      `/v1/admin/nodes/${encodeURIComponent(nodeId)}/role`,
      { method: 'POST', body: { role } },
    );
  }

  async telemetry({ positions = [], messages = [] } = {}) {
    return this.request('/v1/telemetry', {
      method: 'POST',
      body: { positions, messages },
    });
  }

  async listPositions() {
    return this.request('/v1/admin/positions');
  }

  async listMessages() {
    return this.request('/v1/admin/messages');
  }
}
