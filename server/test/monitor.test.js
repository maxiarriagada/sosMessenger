import test from 'node:test';
import assert from 'node:assert/strict';
import { buildServer } from '../src/app.js';
import { openDatabase } from '../src/db.js';
import { createStore } from '../src/store.js';

const FLEET_CODE = 'flota-segura';

async function setup(t) {
  const db = await openDatabase({ filename: ':memory:' });
  const store = createStore({
    db,
    defaultFleetId: 'test',
    fleetName: 'Test',
    fleetCode: FLEET_CODE,
    superAdminNodeId: 'AAA111',
    platformAdminUsername: 'platform',
    platformAdminPassword: 'plataforma-123',
  });
  const app = await buildServer({
    store,
    rateLimitEnabled: false,
    logger: false,
  });
  t.after(async () => {
    await app.close();
    store.close();
  });
  return { app, store };
}

async function login(app, username, password) {
  const response = await app.inject({
    method: 'POST',
    url: '/v1/auth/login',
    payload: { username, password },
  });
  return { status: response.statusCode, body: response.json() };
}

async function authed(app, method, url, token, payload) {
  const response = await app.inject({
    method,
    url,
    headers: { authorization: `Bearer ${token}` },
    ...(payload === undefined ? {} : { payload }),
  });
  return { status: response.statusCode, body: response.json() };
}

async function enroll(app, fleetCode, nodeId) {
  const response = await app.inject({
    method: 'POST',
    url: '/v1/enroll',
    payload: {
      fleetCode,
      nodeId,
      enrollSecret: 'secreto-123',
      clientId: `test-${nodeId}`,
      platform: 'test',
    },
  });
  return { status: response.statusCode, body: response.json() };
}

test('login de usuario, perfil y logout', async (t) => {
  const { app } = await setup(t);

  const wrong = await login(app, 'platform', 'incorrecta');
  assert.equal(wrong.status, 401);

  const ok = await login(app, 'platform', 'plataforma-123');
  assert.equal(ok.status, 200);
  assert.ok(ok.body.token);
  assert.equal(ok.body.user.role, 'platform');
  assert.deepEqual(
    ok.body.fleets.map((fleet) => fleet.id),
    ['test'],
  );

  const me = await authed(app, 'GET', '/v1/auth/me', ok.body.token);
  assert.equal(me.status, 200);
  assert.equal(me.body.user.username, 'platform');

  const logout = await authed(app, 'POST', '/v1/auth/logout', ok.body.token);
  assert.equal(logout.status, 200);

  const afterLogout = await authed(app, 'GET', '/v1/auth/me', ok.body.token);
  assert.equal(afterLogout.status, 401);
});

test('multi-flota: scopes, monitor y nombres', async (t) => {
  const { app, store } = await setup(t);
  const platform = await login(app, 'platform', 'plataforma-123');

  const createdFleet = await authed(
    app,
    'POST',
    '/v1/platform/fleets',
    platform.body.token,
    { id: 'north', name: 'Club Norte', code: 'norte-123' },
  );
  assert.equal(createdFleet.status, 200);
  assert.equal(createdFleet.body.fleet.id, 'north');

  const createdUser = await authed(
    app,
    'POST',
    '/v1/platform/users',
    platform.body.token,
    {
      username: 'capitan',
      password: 'capitan-123',
      role: 'fleet_admin',
      fleetIds: ['north'],
    },
  );
  assert.equal(createdUser.status, 200);
  assert.deepEqual(createdUser.body.user.fleets, ['north']);

  const northEnroll = await enroll(app, 'norte-123', 'NORTE1');
  assert.equal(northEnroll.status, 200);
  store.approveNode(
    {
      fleetId: 'north',
      nodeId: 'CLI',
      status: 'approved',
      isApprover: true,
      isSuperAdmin: true,
    },
    'NORTE1',
  );

  const northTelemetry = await authed(
    app,
    'POST',
    '/v1/telemetry',
    northEnroll.body.token,
    {
      positions: [
        {
          id: 'NORTE1',
          hasFix: true,
          lat: -32.95,
          lon: -60.65,
          nodeName: 'Muelle Norte',
          vesselName: 'Guardia 1',
        },
      ],
    },
  );
  assert.equal(northTelemetry.status, 200);

  const testEnroll = await enroll(app, FLEET_CODE, 'AAA111');
  assert.equal(testEnroll.status, 200);
  const testTelemetry = await authed(
    app,
    'POST',
    '/v1/telemetry',
    testEnroll.body.token,
    { positions: [{ id: 'AAA111', hasFix: true, lat: -34.6, lon: -58.4 }] },
  );
  assert.equal(testTelemetry.status, 200);

  const all = await authed(
    app,
    'GET',
    '/v1/monitor?fleetId=all',
    platform.body.token,
  );
  assert.equal(all.status, 200);
  assert.deepEqual(
    all.body.fleets.map((fleet) => fleet.id).sort(),
    ['north', 'test'],
  );
  const northPosition = all.body.positions.find((row) => row.id === 'NORTE1');
  assert.equal(northPosition.nodeName, 'Muelle Norte');
  assert.equal(northPosition.vesselName, 'Guardia 1');
  assert.equal(northPosition.fleetId, 'north');

  const captain = await login(app, 'capitan', 'capitan-123');
  assert.equal(captain.status, 200);

  const captainView = await authed(
    app,
    'GET',
    '/v1/monitor?fleetId=all',
    captain.body.token,
  );
  assert.equal(captainView.status, 200);
  assert.deepEqual(
    captainView.body.fleets.map((fleet) => fleet.id),
    ['north'],
  );
  assert.equal(captainView.body.positions.length, 1);
  assert.equal(captainView.body.positions[0].id, 'NORTE1');

  const forbidden = await authed(
    app,
    'GET',
    '/v1/monitor?fleetId=test',
    captain.body.token,
  );
  assert.equal(forbidden.status, 403);

  const unauthenticated = await authed(app, 'GET', '/v1/monitor', '');
  assert.equal(unauthenticated.status, 401);

  const usersForbidden = await authed(
    app,
    'GET',
    '/v1/platform/users',
    captain.body.token,
  );
  assert.equal(usersForbidden.status, 403);
});

test('cambio de clave, reset, deshabilitación y revocación de sesiones', async (t) => {
  const { app } = await setup(t);
  const platform = await login(app, 'platform', 'plataforma-123');

  const wrongCurrent = await authed(
    app,
    'POST',
    '/v1/auth/password',
    platform.body.token,
    { currentPassword: 'incorrecta', newPassword: 'nueva-clave-123' },
  );
  assert.equal(wrongCurrent.status, 403);

  const changed = await authed(
    app,
    'POST',
    '/v1/auth/password',
    platform.body.token,
    {
      currentPassword: 'plataforma-123',
      newPassword: 'nueva-clave-123',
    },
  );
  assert.equal(changed.status, 200);

  const stillValid = await authed(
    app,
    'GET',
    '/v1/auth/me',
    platform.body.token,
  );
  assert.equal(stillValid.status, 200);

  const oldLogin = await login(app, 'platform', 'plataforma-123');
  assert.equal(oldLogin.status, 401);
  const newLogin = await login(app, 'platform', 'nueva-clave-123');
  assert.equal(newLogin.status, 200);

  const created = await authed(
    app,
    'POST',
    '/v1/platform/users',
    newLogin.body.token,
    {
      username: 'capitan',
      password: 'capitan-123',
      role: 'fleet_admin',
      fleetIds: ['test'],
    },
  );
  assert.equal(created.status, 200);

  const captain = await login(app, 'capitan', 'capitan-123');
  assert.equal(captain.status, 200);

  const reset = await authed(
    app,
    'POST',
    `/v1/platform/users/${created.body.user.id}/password`,
    newLogin.body.token,
    { password: 'reseteada-123' },
  );
  assert.equal(reset.status, 200);

  const revokedByReset = await authed(
    app,
    'GET',
    '/v1/auth/me',
    captain.body.token,
  );
  assert.equal(revokedByReset.status, 401);

  const resetLogin = await login(app, 'capitan', 'reseteada-123');
  assert.equal(resetLogin.status, 200);

  const disabled = await authed(
    app,
    'POST',
    `/v1/platform/users/${created.body.user.id}/disabled`,
    newLogin.body.token,
    { disabled: true },
  );
  assert.equal(disabled.status, 200);
  assert.ok(disabled.body.user.disabledAt);

  const disabledMe = await authed(
    app,
    'GET',
    '/v1/auth/me',
    resetLogin.body.token,
  );
  assert.equal(disabledMe.status, 401);
  assert.equal((await login(app, 'capitan', 'reseteada-123')).status, 401);

  const enabled = await authed(
    app,
    'POST',
    `/v1/platform/users/${created.body.user.id}/disabled`,
    newLogin.body.token,
    { disabled: false },
  );
  assert.equal(enabled.status, 200);
  assert.equal(enabled.body.user.disabledAt, null);

  const reenabledLogin = await login(app, 'capitan', 'reseteada-123');
  assert.equal(reenabledLogin.status, 200);

  const revoked = await authed(
    app,
    'POST',
    `/v1/platform/users/${created.body.user.id}/sessions/revoke`,
    newLogin.body.token,
  );
  assert.equal(revoked.status, 200);
  assert.ok(revoked.body.revoked >= 1);

  const afterRevoke = await authed(
    app,
    'GET',
    '/v1/auth/me',
    reenabledLogin.body.token,
  );
  assert.equal(afterRevoke.status, 401);

  const freshLogin = await login(app, 'capitan', 'reseteada-123');
  assert.equal(freshLogin.status, 200);
  const ownChange = await authed(
    app,
    'POST',
    '/v1/auth/password',
    freshLogin.body.token,
    {
      currentPassword: 'reseteada-123',
      newPassword: 'propia-123',
    },
  );
  assert.equal(ownChange.status, 200);
  assert.equal((await login(app, 'capitan', 'propia-123')).status, 200);
});
