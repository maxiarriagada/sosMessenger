import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DashboardApi,
  DashboardApiError,
  normalizeBaseUrl,
  normalizeSession,
} from '../lm_dashboard_api.js';

function jsonResponse(status, payload) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(payload),
  };
}

test('normalizeBaseUrl limpia rutas y esquema', () => {
  assert.equal(normalizeBaseUrl('api.example.com/'), 'https://api.example.com');
  assert.equal(
    normalizeBaseUrl('http://127.0.0.1:8787////'),
    'http://127.0.0.1:8787',
  );
  assert.equal(normalizeBaseUrl(''), '');
  assert.equal(normalizeBaseUrl('   '), '');
});

test('normalizeSession exige token', () => {
  assert.equal(normalizeSession(null), null);
  assert.equal(normalizeSession({ token: '' }), null);
  assert.deepEqual(
    normalizeSession({ token: ' abc ', expiresAt: 'x' }),
    { token: 'abc', expiresAt: 'x', savedAt: '' },
  );
});

test('monitor arma query y header de autorización', async () => {
  const original = globalThis.fetch;
  let captured = null;
  globalThis.fetch = async (url, init) => {
    captured = { url, init };
    return jsonResponse(200, { positions: [] });
  };
  try {
    const api = new DashboardApi({ baseUrl: 'https://x', token: 'tok' });
    const result = await api.monitor({ fleetId: 'all', messageLimit: 10 });
    assert.deepEqual(result, { positions: [] });
    assert.equal(
      captured.url,
      'https://x/v1/monitor?fleetId=all&messageLimit=10',
    );
    assert.equal(captured.init.headers.Authorization, 'Bearer tok');
  } finally {
    globalThis.fetch = original;
  }
});

test('login no envía token y propaga errores del servidor', async () => {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    return jsonResponse(403, { error: 'Sin acceso' });
  };
  try {
    const api = new DashboardApi({ baseUrl: 'https://x' });
    await assert.rejects(
      () => api.login('capitan', 'clave'),
      (error) => {
        assert.ok(error instanceof DashboardApiError);
        assert.equal(error.status, 403);
        assert.equal(error.message, 'Sin acceso');
        return true;
      },
    );
    assert.equal(calls[0].init.headers.Authorization, undefined);
    assert.equal(
      calls[0].init.body,
      JSON.stringify({ username: 'capitan', password: 'clave' }),
    );
  } finally {
    globalThis.fetch = original;
  }
});

test('sin URL configurada falla con error de cliente', async () => {
  const api = new DashboardApi();
  await assert.rejects(
    () => api.me(),
    (error) => error instanceof DashboardApiError && error.status === 0,
  );
});

test('changePassword envía claves actual y nueva', async () => {
  const original = globalThis.fetch;
  let captured = null;
  globalThis.fetch = async (url, init) => {
    captured = { url, init };
    return jsonResponse(200, { ok: true });
  };
  try {
    const api = new DashboardApi({ baseUrl: 'https://x', token: 'tok' });
    await api.changePassword('actual', 'nueva-123');
    assert.equal(captured.url, 'https://x/v1/auth/password');
    assert.equal(
      captured.init.body,
      JSON.stringify({ currentPassword: 'actual', newPassword: 'nueva-123' }),
    );
  } finally {
    globalThis.fetch = original;
  }
});

test('operaciones admin arman URLs y bodies', async () => {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    return jsonResponse(200, { ok: true });
  };
  try {
    const api = new DashboardApi({ baseUrl: 'https://x', token: 'tok' });
    await api.adminListFleets();
    await api.adminListUsers();
    await api.adminCreateFleet({ id: 'barco', name: 'Barco', code: 'abc' });
    await api.adminCreateUser({
      username: 'capitan',
      password: 'clave-123',
      role: 'fleet_admin',
      fleetIds: ['barco'],
    });
    await api.adminAssignUserFleet('u-1', 'barco');
    await api.adminRemoveUserFleet('u-1', 'barco');
    await api.adminResetUserPassword('u 1', 'reset-123');
    await api.adminSetUserDisabled('u-1', true);
    await api.adminRevokeUserSessions('u-1');

    assert.deepEqual(
      calls.map((call) => call.url),
      [
        'https://x/v1/platform/fleets',
        'https://x/v1/platform/users',
        'https://x/v1/platform/fleets',
        'https://x/v1/platform/users',
        'https://x/v1/platform/users/u-1/fleets',
        'https://x/v1/platform/users/u-1/fleets/barco',
        'https://x/v1/platform/users/u%201/password',
        'https://x/v1/platform/users/u-1/disabled',
        'https://x/v1/platform/users/u-1/sessions/revoke',
      ],
    );
    assert.equal(calls[5].init.method, 'DELETE');
    assert.equal(calls[7].init.body, JSON.stringify({ disabled: true }));
    assert.equal(calls[8].init.body, '{}');
  } finally {
    globalThis.fetch = original;
  }
});
