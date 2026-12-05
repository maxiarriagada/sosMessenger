import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ApiError,
  LmApi,
  API_CONFIG_KEY,
  API_SESSION_KEY,
  clearApiSession,
  loadApiConfig,
  loadApiSession,
  normalizeApiConfig,
  normalizeApiSession,
  normalizeApiUrl,
  saveApiConfig,
  saveApiSession,
} from '../lm_api.js';

function installStorage() {
  const data = new Map();
  globalThis.localStorage = {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: (key) => data.delete(key),
    clear: () => data.clear(),
  };
  return data;
}

test('normalizeApiUrl adds scheme and strips trailing path', () => {
  assert.equal(normalizeApiUrl(''), '');
  assert.equal(normalizeApiUrl('mi-flota.duckdns.org/'), 'https://mi-flota.duckdns.org');
  assert.equal(
    normalizeApiUrl('http://127.0.0.1:8787///'),
    'http://127.0.0.1:8787',
  );
  assert.equal(normalizeApiUrl('no es una url'), '');
});

test('api config and session normalize and persist', () => {
  installStorage();
  saveApiConfig({
    url: 'mi-flota.duckdns.org',
    fleetCode: ' flota ',
    enrollSecret: ' secreto ',
  });
  assert.deepEqual(loadApiConfig(), {
    url: 'https://mi-flota.duckdns.org',
    fleetCode: 'flota',
    enrollSecret: 'secreto',
  });
  assert.equal(globalThis.localStorage.getItem(API_CONFIG_KEY) !== null, true);

  saveApiSession({
    token: 'token',
    nodeId: 'lm-a608',
    fleetId: 'default',
    revision: 4,
  });
  assert.deepEqual(loadApiSession(), {
    token: 'token',
    nodeId: 'LM-A608',
    fleetId: 'default',
    revision: 4,
    savedAt: '',
  });
  assert.equal(globalThis.localStorage.getItem(API_SESSION_KEY) !== null, true);
  clearApiSession();
  assert.equal(loadApiSession(), null);
});

test('api config and session reject invalid values', () => {
  assert.deepEqual(normalizeApiConfig(null), {
    url: '',
    fleetCode: '',
    enrollSecret: '',
  });
  assert.equal(normalizeApiSession({ token: '', nodeId: 'A' }), null);
  assert.equal(normalizeApiSession({ token: 'x', nodeId: '' }), null);
});

test('LmApi sends enrollment and sync requests', async () => {
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url, options });
    const payload = url.endsWith('/v1/enroll')
      ? {
          token: 'abc',
          node: { id: 'A608', status: 'approved', role: 'member' },
          fleet: { id: 'default', revision: 0 },
        }
      : {
          revision: 2,
          node: { id: 'A608', status: 'approved', role: 'member' },
          groups: [],
        };
    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  const api = new LmApi({ baseUrl: 'mi-flota.duckdns.org', token: 'abc' });
  const enrolled = await api.enroll({
    fleetCode: 'flota',
    nodeId: 'A608',
    enrollSecret: 'secreto',
    clientId: 'test',
    platform: 'pwa',
  });
  assert.equal(enrolled.token, 'abc');
  assert.equal(calls[0].url, 'https://mi-flota.duckdns.org/v1/enroll');
  assert.equal(calls[0].options.method, 'POST');
  assert.equal(calls[0].options.headers.Authorization, undefined);

  const synced = await api.sync({ sinceRevision: 1, ops: [{ opId: '1' }] });
  assert.equal(synced.revision, 2);
  assert.equal(calls[1].url, 'https://mi-flota.duckdns.org/v1/sync');
  assert.equal(calls[1].options.headers.Authorization, 'Bearer abc');
  assert.deepEqual(JSON.parse(calls[1].options.body), {
    sinceRevision: 1,
    ops: [{ opId: '1' }],
  });
});

test('LmApi exposes server errors as ApiError', async () => {
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ error: 'Código de flota inválido.' }), {
      status: 403,
      headers: { 'Content-Type': 'application/json' },
    });
  const api = new LmApi({ baseUrl: 'https://example.test' });
  await assert.rejects(
    () => api.sync({ ops: [] }),
    (error) =>
      error instanceof ApiError &&
      error.status === 403 &&
      /Código de flota/.test(error.message),
  );
});
