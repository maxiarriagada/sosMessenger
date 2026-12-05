import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GROUP_VIEW_PREFIX,
  VIEW_ALL,
  VIEW_TARGET,
  canEditGroup,
  canInviteToGroup,
  createGroup,
  filterPeersByView,
  findGroup,
  formatGroupView,
  groupMemberStatus,
  isGroupDraftDirty,
  migrateLegacyView,
  normalizeGroupName,
  normalizeGroups,
  normalizeNodeId,
  normalizeView,
  parseView,
  removeGroup,
  updateGroup,
  viewLabel,
  viewOptions,
} from '../lm_groups.js';

test('normalizeNodeId trims, uppercases and removes LM prefix', () => {
  assert.equal(normalizeNodeId(' lm-a608 '), 'A608');
  assert.equal(normalizeNodeId('a6 08'), 'A608');
  assert.equal(normalizeNodeId('abcdefghijklmnopq'), 'ABCDEFGHIJKLMNOP');
  assert.equal(normalizeNodeId(''), '');
  assert.equal(normalizeNodeId(null), '');
});

test('normalizeGroupName trims and limits length', () => {
  assert.equal(normalizeGroupName('  Lancha   Norte  '), 'Lancha Norte');
  assert.equal(normalizeGroupName(''), '');
  assert.equal(normalizeGroupName('x'.repeat(80)).length, 40);
});

test('normalizeGroups filters invalid groups and duplicate ids', () => {
  const groups = normalizeGroups([
    { id: 'a', name: 'Alfa', nodeIds: ['lm-1', 'LM-1', '2'] },
    { id: 'a', name: 'Duplicado', nodeIds: ['3'] },
    { id: '', name: 'Sin id' },
    { id: 'b', name: '', nodeIds: ['4'] },
  ]);
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].nodeIds, ['1', '2']);
});

test('createGroup adds a normalized group and rejects duplicate names', () => {
  const groups = createGroup([], '  Patrulla  ', ['lm-a', 'A'], {
    id: 'grp_a',
    now: '2026-01-01T00:00:00.000Z',
  });
  assert.equal(groups.length, 1);
  assert.equal(groups[0].id, 'grp_a');
  assert.equal(groups[0].name, 'Patrulla');
  assert.deepEqual(groups[0].nodeIds, ['A']);
  assert.throws(() => createGroup(groups, 'patrulla', []), /Ya existe/);
  assert.throws(() => createGroup(groups, '   ', []), /obligatorio/);
});

test('updateGroup renames, replaces nodes and keeps timestamps', () => {
  const groups = createGroup([], 'Alfa', ['1'], {
    id: 'grp_a',
    now: '2026-01-01T00:00:00.000Z',
  });
  const updated = updateGroup(
    groups,
    'grp_a',
    { name: ' Bravo ', nodeIds: ['2', 'lm-3'] },
    { now: '2026-01-02T00:00:00.000Z' },
  );
  assert.equal(updated[0].name, 'Bravo');
  assert.deepEqual(updated[0].nodeIds, ['2', '3']);
  assert.equal(updated[0].createdAt, '2026-01-01T00:00:00.000Z');
  assert.equal(updated[0].updatedAt, '2026-01-02T00:00:00.000Z');
  assert.throws(() => updateGroup(updated, 'missing', { name: 'X' }), /no existe/);
});

test('removeGroup and findGroup operate by id', () => {
  const groups = createGroup([], 'Alfa', [], { id: 'grp_a' });
  assert.equal(findGroup(groups, 'grp_a').name, 'Alfa');
  assert.equal(findGroup(groups, 'missing'), null);
  assert.equal(removeGroup(groups, 'grp_a').length, 0);
});

test('view helpers parse, normalize and label views', () => {
  const groups = createGroup([], 'Alfa', [], { id: 'grp_a' });
  assert.deepEqual(parseView(VIEW_ALL), { kind: 'all', groupId: null });
  assert.deepEqual(parseView(`${GROUP_VIEW_PREFIX}grp_a`), {
    kind: 'group',
    groupId: 'grp_a',
  });
  assert.deepEqual(parseView('unknown'), { kind: 'target', groupId: null });
  assert.equal(normalizeView(`${GROUP_VIEW_PREFIX}missing`, groups), VIEW_TARGET);
  assert.equal(normalizeView(`${GROUP_VIEW_PREFIX}grp_a`, groups), `group:grp_a`);
  assert.equal(normalizeView(VIEW_ALL, groups), VIEW_ALL);
  assert.equal(formatGroupView('grp_a'), 'group:grp_a');
  assert.equal(viewLabel(VIEW_TARGET, groups), 'Objetivo');
  assert.equal(viewLabel(VIEW_ALL, groups), 'Todos');
  assert.equal(viewLabel('group:grp_a', groups), 'Alfa');
  assert.deepEqual(
    viewOptions(groups).map((option) => option.value),
    [VIEW_TARGET, 'group:grp_a', VIEW_ALL],
  );
});

test('legacy show-all preference migrates to all or target', () => {
  const groups = createGroup([], 'Alfa', [], { id: 'grp_a' });
  assert.equal(migrateLegacyView(true, groups), VIEW_ALL);
  assert.equal(migrateLegacyView(false, groups), VIEW_TARGET);
});

test('filterPeersByView filters target, group and all', () => {
  const groups = createGroup([], 'Alfa', ['A', 'B'], { id: 'grp_a' });
  const peers = [{ id: 'A' }, { id: 'B' }, { id: 'C' }];
  assert.deepEqual(
    filterPeersByView(peers, VIEW_TARGET, groups, 'B').map((peer) => peer.id),
    ['B'],
  );
  assert.deepEqual(
    filterPeersByView(peers, 'group:grp_a', groups).map((peer) => peer.id),
    ['A', 'B'],
  );
  assert.deepEqual(
    filterPeersByView(peers, VIEW_ALL, groups).map((peer) => peer.id),
    ['A', 'B', 'C'],
  );
  assert.deepEqual(filterPeersByView(peers, VIEW_TARGET, groups, null), []);
  assert.deepEqual(filterPeersByView(peers, 'group:missing', groups), []);
});

test('isGroupDraftDirty detects name and node changes', () => {
  const groups = createGroup([], 'Alfa', ['A', 'B'], { id: 'grp_a' });
  const group = groups[0];
  assert.equal(isGroupDraftDirty(group, { name: 'Alfa', nodeIds: ['B', 'A'] }), false);
  assert.equal(isGroupDraftDirty(group, { name: ' Alfa ', nodeIds: ['lm-a', 'B'] }), false);
  assert.equal(isGroupDraftDirty(group, { name: 'Bravo', nodeIds: ['A', 'B'] }), true);
  assert.equal(isGroupDraftDirty(group, { name: 'Alfa', nodeIds: ['A'] }), true);
  assert.equal(isGroupDraftDirty(group, { name: 'Alfa', nodeIds: ['A', 'B', 'C'] }), true);
  assert.equal(isGroupDraftDirty(null, { name: 'Alfa', nodeIds: [] }), false);
});

test('v2 groups keep members and permissions', () => {
  const group = normalizeGroups([
    {
      id: 'grp_v2',
      name: 'Compartido',
      ownerNodeId: 'lm-a',
      members: [
        { nodeId: 'lm-a', status: 'accepted' },
        { nodeId: 'lm-b', status: 'accepted' },
        { nodeId: 'lm-c', status: 'invited' },
      ],
    },
  ])[0];
  assert.deepEqual(group.nodeIds, ['A', 'B', 'C']);
  assert.equal(group.ownerNodeId, 'A');
  assert.equal(groupMemberStatus(group, 'C'), 'invited');
  assert.equal(canEditGroup(group, 'A'), true);
  assert.equal(canEditGroup(group, 'B'), false);
  assert.equal(canEditGroup(group, 'B', true), true);
  assert.equal(canInviteToGroup(group, 'B'), true);
  assert.equal(canInviteToGroup(group, 'C'), false);
});

test('deleted v2 groups are hidden unless requested', () => {
  const rows = [
    { id: 'a', name: 'Alfa', deletedAt: '2026-01-01' },
    { id: 'b', name: 'Bravo' },
  ];
  assert.deepEqual(normalizeGroups(rows).map((group) => group.id), ['b']);
  assert.deepEqual(
    normalizeGroups(rows, { includeDeleted: true }).map((group) => group.id),
    ['a', 'b'],
  );
});
