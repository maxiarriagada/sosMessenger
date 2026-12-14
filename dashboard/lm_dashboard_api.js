export const DASHBOARD_CONFIG_KEY = 'lm_dashboard_config_v1';
export const DASHBOARD_SESSION_KEY = 'lm_dashboard_session_v1';

export function normalizeBaseUrl(value) {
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

export function loadDashboardConfig() {
  const raw = readJson(DASHBOARD_CONFIG_KEY, null);
  return { baseUrl: normalizeBaseUrl(raw?.baseUrl) };
}

export function saveDashboardConfig(config) {
  writeJson(DASHBOARD_CONFIG_KEY, {
    baseUrl: normalizeBaseUrl(config?.baseUrl),
  });
}

export function normalizeSession(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const token = String(raw.token ?? '').trim();
  if (!token) {
    return null;
  }
  return {
    token,
    expiresAt: raw.expiresAt ? String(raw.expiresAt) : '',
    savedAt: raw.savedAt ? String(raw.savedAt) : '',
  };
}

export function loadSession() {
  return normalizeSession(readJson(DASHBOARD_SESSION_KEY, null));
}

export function saveSession(session) {
  writeJson(DASHBOARD_SESSION_KEY, normalizeSession(session));
}

export function clearSession() {
  writeJson(DASHBOARD_SESSION_KEY, null);
}

export class DashboardApiError extends Error {
  constructor(message, status = 0, payload = null) {
    super(message);
    this.name = 'DashboardApiError';
    this.status = status;
    this.payload = payload;
  }
}

export class DashboardApi {
  constructor({ baseUrl = '', token = '', timeoutMs = 15000 } = {}) {
    this.baseUrl = normalizeBaseUrl(baseUrl);
    this.token = String(token ?? '').trim();
    this.timeoutMs = timeoutMs;
  }

  setBaseUrl(value) {
    this.baseUrl = normalizeBaseUrl(value);
    return this;
  }

  setToken(value) {
    this.token = String(value ?? '').trim();
    return this;
  }

  async request(path, { method = 'GET', body = null, token = this.token } = {}) {
    if (!this.baseUrl) {
      throw new DashboardApiError('Configurá la URL del servidor.', 0);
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
        throw new DashboardApiError(
          payload?.error || `Error HTTP ${response.status}`,
          response.status,
          payload,
        );
      }
      return payload;
    } catch (error) {
      if (error?.name === 'AbortError') {
        throw new DashboardApiError('El servidor no respondió a tiempo.', 0);
      }
      if (error instanceof DashboardApiError) {
        throw error;
      }
      throw new DashboardApiError(
        globalThis.navigator?.onLine === false
          ? 'Sin conexión a internet.'
          : 'No se pudo conectar con el servidor.',
        0,
      );
    } finally {
      clearTimeout(timer);
    }
  }

  async login(username, password) {
    return this.request('/v1/auth/login', {
      method: 'POST',
      token: '',
      body: { username, password },
    });
  }

  async logout() {
    return this.request('/v1/auth/logout', { method: 'POST', body: {} });
  }

  async me() {
    return this.request('/v1/auth/me');
  }

  async listFleets() {
    return this.request('/v1/fleets');
  }

  async monitor({ fleetId = 'all', messageLimit = 200 } = {}) {
    const params = new URLSearchParams();
    if (fleetId) {
      params.set('fleetId', fleetId);
    }
    if (messageLimit) {
      params.set('messageLimit', String(messageLimit));
    }
    const suffix = params.toString() ? `?${params.toString()}` : '';
    return this.request(`/v1/monitor${suffix}`);
  }

  async changePassword(currentPassword, newPassword) {
    return this.request('/v1/auth/password', {
      method: 'POST',
      body: { currentPassword, newPassword },
    });
  }

  async adminListFleets() {
    return this.request('/v1/platform/fleets');
  }

  async adminCreateFleet(payload) {
    return this.request('/v1/platform/fleets', {
      method: 'POST',
      body: payload,
    });
  }

  async adminListUsers() {
    return this.request('/v1/platform/users');
  }

  async adminCreateUser(payload) {
    return this.request('/v1/platform/users', {
      method: 'POST',
      body: payload,
    });
  }

  async adminAssignUserFleet(userId, fleetId) {
    return this.request(
      `/v1/platform/users/${encodeURIComponent(userId)}/fleets`,
      { method: 'POST', body: { fleetId } },
    );
  }

  async adminRemoveUserFleet(userId, fleetId) {
    return this.request(
      `/v1/platform/users/${encodeURIComponent(userId)}/fleets/${encodeURIComponent(fleetId)}`,
      { method: 'DELETE' },
    );
  }

  async adminResetUserPassword(userId, password) {
    return this.request(
      `/v1/platform/users/${encodeURIComponent(userId)}/password`,
      { method: 'POST', body: { password } },
    );
  }

  async adminSetUserDisabled(userId, disabled) {
    return this.request(
      `/v1/platform/users/${encodeURIComponent(userId)}/disabled`,
      { method: 'POST', body: { disabled } },
    );
  }

  async adminRevokeUserSessions(userId) {
    return this.request(
      `/v1/platform/users/${encodeURIComponent(userId)}/sessions/revoke`,
      { method: 'POST', body: {} },
    );
  }
}
