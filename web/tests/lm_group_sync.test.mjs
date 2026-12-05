import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mergeGroups,
  mergeSnapshot,
  normalizeInvitations,
  normalizeNodes,
  normalizeQueue,
  pendingGroupIds,
  queueGroupDelete,
  queueGroupInvite,
  queueGroupRespond,
  queueGroupUpsert,
  removeAppliedOps,
} from '../lm_group_sync.js';

test('queue replaces pending upsert per group and keeps operations', () => {
  const group = { id: 'grp_1', name: 'Alfa', nodeIds: ['A', 'B'] };
  let queue = queueGroupUpsert([], group, 'op_1');
  assert.equal(queue.length, 1);
  queue = queueGroupUpsert(
    queue,
    { ...group, name: 'Bravo' },
    'op_2',
  );
  assert.equal(queue.length, 1);
  assert.equal(queue[0].opId, 'op_2');
  assert.equal(queue[0].name, 'Bravo');

  queue = queueGroupInvite(queue, 'grp_1', 'C', 'op_3');
  queue = queueGroupDelete(queue, 'grp_1', 'op_4');
  assert.equal(queue.length, 3);
  assert.deepEqual(pendingGroupIds(queue), ['grp_1']);

  queue = removeAppliedOps(queue, {
    appliedOpIds: ['op_2'],
    failedOpIds: ['op_3'],
  });
  assert.deepEqual(queue.map((op) => op.opId), ['op_4']);
});

test('queue respond replaces previous response and normalizes status', () => {
  let queue = queueGroupRespond([], 'grp_1', 'rejected', 'op_1');
  queue = queueGroupRespond(queue, 'grp_1', 'accepted', 'op_2');
  assert.equal(queue.length, 1);
  assert.equal(queue[0].type, 'group.respond');
  assert.equal(queue[0].status, 'accepted');
  queue = queueGroupRespond(queue, 'grp_1', 'otro', 'op_3');
  assert.equal(queue[0].status, 'accepted');
});

test('normalizeQueue drops invalid or duplicate operations', () => {
  const queue = normalizeQueue([
    { opId: 'a', type: 'group.upsert', groupId: '1' },
    { opId: 'a', type: 'group.delete', groupId: '1' },
    { opId: 'b', type: 'group.unknown' },
    { opId: '', type: 'group.delete' },
    null,
  ]);
  assert.deepEqual(queue.map((op) => op.opId), ['a']);
});

test('mergeGroups applies server tombstones and keeps pending local groups', () => {
  const local = [
    { id: 'grp_local', name: 'Local', nodeIds: ['A'] },
    { id: 'grp_deleted', name: 'Viejo', nodeIds: ['B'] },
  ];
  const server = [
    {
      id: 'grp_server',
      name: 'Servidor',
      members: [
        {
          nodeId: 'A',
          status: 'accepted',
          invitedBy: 'A',
          invitedAt: '2026-01-01',
          updatedAt: '2026-01-01',
        },
      ],
    },
    {
      id: 'grp_deleted',
      name: 'Viejo',
      deletedAt: '2026-01-02',
      members: [],
    },
  ];

  const merged = mergeGroups(local, server, {
    pendingGroupIds: ['grp_local'],
  });
  assert.deepEqual(merged.map((group) => group.id), ['grp_server', 'grp_local']);

  const synced = mergeGroups(local, server);
  assert.deepEqual(synced.map((group) => group.id), ['grp_server']);
});

test('mergeSnapshot normalizes invitations and admin nodes', () => {
  const merged = mergeSnapshot(
    [],
    {
      revision: 7,
      groups: [],
      invitations: [
        {
          groupId: 'grp_1',
          groupName: 'Alfa',
          ownerNodeId: 'lm-a',
          invitedBy: 'lm-b',
        },
      ],
      pendingNodes: [
        { id: 'lm-c', status: 'pending', role: 'member' },
      ],
      nodes: [{ id: 'lm-a', status: 'approved', role: 'super_admin' }],
    },
    [],
  );
  assert.equal(merged.revision, 7);
  assert.equal(merged.invitations[0].ownerNodeId, 'A');
  assert.equal(merged.pendingNodes[0].id, 'C');
  assert.equal(merged.nodes[0].role, 'super_admin');
});

test('invitation and node normalizers filter incomplete values', () => {
  assert.deepEqual(normalizeInvitations([{ groupId: '1' }, null]), []);
  assert.deepEqual(normalizeNodes([{ status: 'pending' }, null]), []);
});
