import test from 'node:test';
import assert from 'node:assert/strict';
import { buildServer } from '../src/app.js';
import { openDatabase } from '../src/db.js';
import { createStore } from '../src/store.js';

const FLEET_CODE = 'flota-segura';

async function setup(t, { superAdminNodeId = 'AAA111' } = {}) {
  const db = await openDatabase({ filename: ':memory:' });
  const store = createStore({
    db,
    defaultFleetId: 'test',
    fleetName: 'Test',
    fleetCode: FLEET_CODE,
    superAdminNodeId,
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
  return { app, store, db };
}

async function enroll(app, nodeId, enrollSecret = 'secreto-123') {
  const response = await app.inject({
    method: 'POST',
    url: '/v1/enroll',
    payload: {
      fleetCode: FLEET_CODE,
      nodeId,
      enrollSecret,
      clientId: `test-${nodeId}`,
      platform: 'test',
    },
  });
  return { status: response.statusCode, body: response.json() };
}

async function sync(app, token, ops = []) {
  const response = await app.inject({
    method: 'POST',
    url: '/v1/sync',
    headers: { authorization: `Bearer ${token}` },
    payload: { ops },
  });
  return { status: response.statusCode, body: response.json() };
}

async function adminPost(app, token, url, payload = {}) {
  const response = await app.inject({
    method: 'POST',
    url,
    headers: { authorization: `Bearer ${token}` },
    payload,
  });
  return { status: response.statusCode, body: response.json() };
}

test('enrolamiento, aprobación e invitación de grupo', async (t) => {
  const { app } = await setup(t);

  const adminEnroll = await enroll(app, 'AAA111');
  assert.equal(adminEnroll.status, 200);
  assert.equal(adminEnroll.body.node.status, 'approved');
  assert.equal(adminEnroll.body.node.role, 'super_admin');
  const adminToken = adminEnroll.body.token;

  const nodeEnroll = await enroll(app, 'BBB222');
  assert.equal(nodeEnroll.status, 200);
  assert.equal(nodeEnroll.body.node.status, 'pending');
  const nodeToken = nodeEnroll.body.token;

  const pendingSync = await sync(app, nodeToken);
  assert.equal(pendingSync.status, 200);
  assert.equal(pendingSync.body.node.status, 'pending');
  assert.deepEqual(pendingSync.body.groups, []);

  const approval = await adminPost(
    app,
    adminToken,
    '/v1/admin/nodes/BBB222/approve',
  );
  assert.equal(approval.status, 200);
  assert.equal(approval.body.node.status, 'approved');

  const created = await sync(app, adminToken, [
    {
      opId: 'op-create-1',
      type: 'group.upsert',
      groupId: 'grp_sea',
      name: 'Búsqueda',
      members: ['AAA111', 'BBB222'],
    },
  ]);
  assert.equal(created.status, 200);
  assert.deepEqual(created.body.appliedOpIds, ['op-create-1']);
  assert.equal(created.body.groups.length, 1);
  assert.equal(created.body.groups[0].ownerNodeId, 'AAA111');
  assert.equal(
    created.body.groups[0].members.find((m) => m.nodeId === 'AAA111').status,
    'accepted',
  );

  const invited = await sync(app, nodeToken);
  assert.equal(invited.body.invitations.length, 1);
  assert.equal(invited.body.invitations[0].groupId, 'grp_sea');

  const accepted = await sync(app, nodeToken, [
    {
      opId: 'op-accept-1',
      type: 'group.respond',
      groupId: 'grp_sea',
      status: 'accepted',
    },
  ]);
  assert.deepEqual(accepted.body.appliedOpIds, ['op-accept-1']);
  const member = accepted.body.groups[0].members.find(
    (m) => m.nodeId === 'BBB222',
  );
  assert.equal(member.status, 'accepted');

  const repeat = await sync(app, adminToken, [
    {
      opId: 'op-create-1',
      type: 'group.upsert',
      groupId: 'grp_sea',
      name: 'Otro nombre',
      members: ['AAA111'],
    },
  ]);
  assert.deepEqual(repeat.body.appliedOpIds, ['op-create-1']);
  assert.equal(repeat.body.revision, accepted.body.revision);
  assert.equal(repeat.body.groups[0].name, 'Búsqueda');
});

test('permisos de edición y borrado con tombstone', async (t) => {
  const { app } = await setup(t);
  const admin = await enroll(app, 'AAA111');
  const node = await enroll(app, 'BBB222');
  await adminPost(app, admin.body.token, '/v1/admin/nodes/BBB222/approve');

  await sync(app, admin.body.token, [
    {
      opId: 'create',
      type: 'group.upsert',
      groupId: 'grp_1',
      name: 'Grupo',
      members: ['AAA111', 'BBB222'],
    },
  ]);
  await sync(app, node.body.token, [
    {
      opId: 'accept',
      type: 'group.respond',
      groupId: 'grp_1',
      status: 'accepted',
    },
  ]);

  const denied = await sync(app, node.body.token, [
    {
      opId: 'bad-delete',
      type: 'group.delete',
      groupId: 'grp_1',
    },
  ]);
  assert.deepEqual(denied.body.appliedOpIds, []);
  assert.deepEqual(denied.body.failedOpIds, ['bad-delete']);

  const deleted = await sync(app, admin.body.token, [
    {
      opId: 'good-delete',
      type: 'group.delete',
      groupId: 'grp_1',
    },
  ]);
  assert.deepEqual(deleted.body.appliedOpIds, ['good-delete']);
  assert.ok(deleted.body.groups[0].deletedAt);

  const nodeView = await sync(app, node.body.token);
  assert.ok(nodeView.body.groups.find((g) => g.id === 'grp_1').deletedAt);
  assert.deepEqual(nodeView.body.invitations, []);
});

test('invitaciones por miembros, rechazo y reintento', async (t) => {
  const { app } = await setup(t);
  const admin = await enroll(app, 'AAA111');
  const member = await enroll(app, 'BBB222');
  const invitedNode = await enroll(app, 'CCC333');
  await adminPost(app, admin.body.token, '/v1/admin/nodes/BBB222/approve');
  await adminPost(app, admin.body.token, '/v1/admin/nodes/CCC333/approve');

  await sync(app, admin.body.token, [
    {
      opId: 'create',
      type: 'group.upsert',
      groupId: 'grp_2',
      name: 'Grupo 2',
      members: ['AAA111', 'BBB222'],
    },
  ]);
  await sync(app, member.body.token, [
    {
      opId: 'accept',
      type: 'group.respond',
      groupId: 'grp_2',
      status: 'accepted',
    },
  ]);

  const invite = await sync(app, member.body.token, [
    {
      opId: 'invite',
      type: 'group.invite',
      groupId: 'grp_2',
      nodeId: 'CCC333',
    },
  ]);
  assert.deepEqual(invite.body.appliedOpIds, ['invite']);

  const pendingInvite = await sync(app, invitedNode.body.token);
  assert.equal(pendingInvite.body.invitations.length, 1);

  const rejected = await sync(app, invitedNode.body.token, [
    {
      opId: 'reject',
      type: 'group.respond',
      groupId: 'grp_2',
      status: 'rejected',
    },
  ]);
  assert.deepEqual(rejected.body.appliedOpIds, ['reject']);

  const reinvite = await sync(app, admin.body.token, [
    {
      opId: 'reinvite',
      type: 'group.invite',
      groupId: 'grp_2',
      nodeId: 'CCC333',
    },
  ]);
  assert.deepEqual(reinvite.body.appliedOpIds, ['reinvite']);

  const pendingAgain = await sync(app, invitedNode.body.token);
  assert.equal(pendingAgain.body.invitations.length, 1);
});

test('roles: aprobador y transferencia de super admin', async (t) => {
  const { app } = await setup(t);
  const admin = await enroll(app, 'AAA111');
  const approver = await enroll(app, 'BBB222');
  const other = await enroll(app, 'CCC333');
  await adminPost(app, admin.body.token, '/v1/admin/nodes/BBB222/approve');
  await adminPost(app, admin.body.token, '/v1/admin/nodes/CCC333/approve');

  const promoted = await adminPost(
    app,
    admin.body.token,
    '/v1/admin/nodes/BBB222/role',
    { role: 'approver' },
  );
  assert.equal(promoted.body.node.role, 'approver');

  const approvedByApprover = await adminPost(
    app,
    approver.body.token,
    '/v1/admin/nodes/CCC333/approve',
  );
  assert.equal(approvedByApprover.status, 200);

  const forbidden = await adminPost(
    app,
    approver.body.token,
    '/v1/admin/nodes/CCC333/role',
    { role: 'approver' },
  );
  assert.equal(forbidden.status, 403);

  const transferred = await adminPost(
    app,
    admin.body.token,
    '/v1/admin/nodes/CCC333/role',
    { role: 'super_admin' },
  );
  assert.equal(transferred.body.node.role, 'super_admin');

  const oldAdmin = await sync(app, admin.body.token);
  assert.equal(oldAdmin.body.node.role, 'approver');
  const newAdmin = await sync(app, other.body.token);
  assert.equal(newAdmin.body.node.role, 'super_admin');
});

test('código de flota y secreto de nodo', async (t) => {
  const { app } = await setup(t);
  const badFleet = await app.inject({
    method: 'POST',
    url: '/v1/enroll',
    payload: {
      fleetCode: 'incorrecto',
      nodeId: 'AAA111',
      enrollSecret: 'secreto-123',
    },
  });
  assert.equal(badFleet.statusCode, 403);

  const first = await enroll(app, 'BBB222', 'secreto-123');
  assert.equal(first.status, 200);

  const wrongSecret = await enroll(app, 'BBB222', 'otro-secreto');
  assert.equal(wrongSecret.status, 403);

  const noToken = await app.inject({
    method: 'POST',
    url: '/v1/sync',
    payload: { ops: [] },
  });
  assert.equal(noToken.statusCode, 401);
});

test('telemetría: posiciones y mensajes relayados', async (t) => {
  const { app } = await setup(t);
  const admin = await enroll(app, 'AAA111');
  const node = await enroll(app, 'BBB222');
  assert.equal(node.body.node.status, 'pending');

  const pendingTelemetry = await app.inject({
    method: 'POST',
    url: '/v1/telemetry',
    headers: { authorization: `Bearer ${node.body.token}` },
    payload: { positions: [{ id: 'BBB222', hasFix: true, lat: 1, lon: 2 }] },
  });
  assert.equal(pendingTelemetry.statusCode, 403);

  await adminPost(app, admin.body.token, '/v1/admin/nodes/BBB222/approve');

  const posted = await app.inject({
    method: 'POST',
    url: '/v1/telemetry',
    headers: { authorization: `Bearer ${node.body.token}` },
    payload: {
      positions: [
        {
          id: 'BBB222',
          hasFix: true,
          lat: -34.6,
          lon: -58.4,
          accuracy: 4,
          altitudeM: 20,
          satellites: 8,
          gpsSource: 2,
          fixAgeMs: 1500,
          rssi: -60,
          bootId: 2,
          seq: 10,
        },
        {
          id: 'CCC333',
          hasFix: false,
          satellites: 0,
          bootId: 1,
          seq: 3,
        },
      ],
      messages: [
        {
          from: 'CCC333',
          to: '*',
          msgId: 123,
          fromBootId: 1,
          text: 'hola flota',
          sentAt: 1700000000,
        },
        {
          from: 'CCC333',
          to: '*',
          msgId: 123,
          fromBootId: 1,
          text: 'duplicado',
        },
        { from: 'CCC333', to: 'BBB222', msgId: 124, fromBootId: 1, text: '' },
      ],
    },
  });
  assert.equal(posted.statusCode, 200);
  assert.deepEqual(posted.json(), { positions: 2, messages: 1 });

  const positions = await app.inject({
    method: 'GET',
    url: '/v1/admin/positions',
    headers: { authorization: `Bearer ${admin.body.token}` },
  });
  assert.equal(positions.statusCode, 200);
  const rows = positions.json().positions;
  assert.equal(rows.length, 2);
  const byId = new Map(rows.map((row) => [row.id, row]));
  assert.equal(byId.get('BBB222').hasFix, true);
  assert.equal(byId.get('BBB222').uplinkNodeId, 'BBB222');
  assert.equal(byId.get('CCC333').hasFix, false);
  assert.equal(byId.get('CCC333').lat, null);

  const messages = await app.inject({
    method: 'GET',
    url: '/v1/admin/messages',
    headers: { authorization: `Bearer ${admin.body.token}` },
  });
  assert.equal(messages.statusCode, 200);
  const messageRows = messages.json().messages;
  assert.equal(messageRows.length, 1);
  assert.equal(messageRows[0].text, 'hola flota');
  assert.equal(messageRows[0].to, '*');

  const forbidden = await app.inject({
    method: 'GET',
    url: '/v1/admin/positions',
    headers: { authorization: `Bearer ${node.body.token}` },
  });
  assert.equal(forbidden.statusCode, 403);

  const tooMany = await app.inject({
    method: 'POST',
    url: '/v1/telemetry',
    headers: { authorization: `Bearer ${node.body.token}` },
    payload: {
      positions: Array.from({ length: 65 }, (_, index) => ({
        id: 'BBB222',
        seq: index,
      })),
    },
  });
  assert.equal(tooMany.statusCode, 413);
});

