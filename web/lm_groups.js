export const NODE_GROUPS_KEY = 'lm_node_groups_v2';
export const LEGACY_NODE_GROUPS_KEY = 'lm_node_groups_v1';
export const NODE_VIEW_KEY = 'lm_node_view_v1';
export const LEGACY_SHOW_ALL_KEY = 'lm_show_all_nodes_v1';
export const VIEW_TARGET = 'target';
export const VIEW_ALL = 'all';
export const GROUP_VIEW_PREFIX = 'group:';
export const MAX_GROUP_NAME = 40;
export const MAX_NODE_ID = 16;
export const MAX_GROUP_MEMBERS = 8;
export const MEMBER_INVITED = 'invited';
export const MEMBER_ACCEPTED = 'accepted';
export const MEMBER_REJECTED = 'rejected';

export function normalizeNodeId(value) {
  const raw = String(value ?? '').trim().toUpperCase();
  if (!raw) {
    return '';
  }
  const withoutPrefix = raw.startsWith('LM-') ? raw.slice(3) : raw;
  return withoutPrefix.replace(/\s+/g, '').slice(0, MAX_NODE_ID);
}

export function normalizeNodeIds(values) {
  const source = Array.isArray(values) ? values : [];
  const result = [];
  const seen = new Set();
  for (const value of source) {
    const id = normalizeNodeId(value);
    if (id && !seen.has(id)) {
      seen.add(id);
      result.push(id);
    }
  }
  return result;
}

export function normalizeGroupName(value) {
  return String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, MAX_GROUP_NAME);
}

function normalizeMember(raw, fallbackStatus = MEMBER_ACCEPTED) {
  if (typeof raw === 'string') {
    const nodeId = normalizeNodeId(raw);
    return nodeId
      ? {
          nodeId,
          status: fallbackStatus,
          invitedBy: '',
          invitedAt: '',
          respondedAt: null,
          updatedAt: '',
        }
      : null;
  }
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const nodeId = normalizeNodeId(raw.nodeId ?? raw.id);
  if (!nodeId) {
    return null;
  }
  const status = [MEMBER_INVITED, MEMBER_ACCEPTED, MEMBER_REJECTED].includes(
    raw.status,
  )
    ? raw.status
    : fallbackStatus;
  return {
    nodeId,
    status,
    invitedBy: raw.invitedBy ? normalizeNodeId(raw.invitedBy) : '',
    invitedAt: raw.invitedAt ? String(raw.invitedAt) : '',
    respondedAt: raw.respondedAt ? String(raw.respondedAt) : null,
    updatedAt: raw.updatedAt ? String(raw.updatedAt) : '',
  };
}

export function normalizeGroup(raw) {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const id = String(raw.id ?? '').trim();
  const name = normalizeGroupName(raw.name);
  if (!id || !name) {
    return null;
  }
  const sourceMembers = Array.isArray(raw.members)
    ? raw.members
    : normalizeNodeIds(raw.nodeIds).map((nodeId) => ({
        nodeId,
        status: MEMBER_ACCEPTED,
      }));
  const members = [];
  const seen = new Set();
  for (const value of sourceMembers) {
    const member = normalizeMember(value);
    if (member && !seen.has(member.nodeId)) {
      seen.add(member.nodeId);
      members.push(member);
    }
  }
  const createdAt = raw.createdAt ? String(raw.createdAt) : '';
  return {
    id,
    name,
    ownerNodeId: normalizeNodeId(raw.ownerNodeId),
    createdAt,
    updatedAt: raw.updatedAt ? String(raw.updatedAt) : createdAt,
    deletedAt: raw.deletedAt ? String(raw.deletedAt) : null,
    members,
    nodeIds: members.map((member) => member.nodeId),
  };
}

export function normalizeGroups(raw, options = {}) {
  const source = Array.isArray(raw) ? raw : [];
  const result = [];
  const seen = new Set();
  for (const value of source) {
    const group = normalizeGroup(value);
    if (
      group &&
      !seen.has(group.id) &&
      (options.includeDeleted || !group.deletedAt)
    ) {
      seen.add(group.id);
      result.push(group);
    }
  }
  return result;
}

export function makeGroupId() {
  if (globalThis.crypto?.randomUUID) {
    return `grp_${globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
  }
  return `grp_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

function nameKey(value) {
  return normalizeGroupName(value).toLocaleLowerCase('es');
}

export function findGroup(groups, id) {
  const target = String(id ?? '').trim();
  if (!target) {
    return null;
  }
  return normalizeGroups(groups).find((group) => group.id === target) || null;
}

export function groupMember(group, nodeId) {
  const target = normalizeNodeId(nodeId);
  if (!target) {
    return null;
  }
  return (
    normalizeGroup(group)?.members.find((member) => member.nodeId === target) ||
    null
  );
}

export function groupMemberStatus(group, nodeId) {
  return groupMember(group, nodeId)?.status || '';
}

export function canEditGroup(group, ownNodeId, isSuperAdmin = false) {
  const normalized = normalizeGroup(group);
  if (!normalized) {
    return false;
  }
  return (
    Boolean(isSuperAdmin) ||
    (Boolean(ownNodeId) && normalized.ownerNodeId === normalizeNodeId(ownNodeId))
  );
}

export function canInviteToGroup(group, ownNodeId, isSuperAdmin = false) {
  return (
    canEditGroup(group, ownNodeId, isSuperAdmin) ||
    groupMemberStatus(group, ownNodeId) === MEMBER_ACCEPTED
  );
}

export function createGroup(groups, name, nodeIds = [], options = {}) {
  const list = normalizeGroups(groups);
  const groupName = normalizeGroupName(name);
  if (!groupName) {
    throw new Error('El nombre del grupo es obligatorio.');
  }
  if (list.some((group) => nameKey(group.name) === nameKey(groupName))) {
    throw new Error('Ya existe un grupo con ese nombre.');
  }
  const now = options.now || new Date().toISOString();
  let id = options.id ? String(options.id).trim() : makeGroupId();
  while (!id || list.some((group) => group.id === id)) {
    id = makeGroupId();
  }
  const ownerNodeId = normalizeNodeId(options.ownerNodeId);
  const members = normalizeNodeIds(nodeIds).map((nodeId) => ({
    nodeId,
    status: MEMBER_ACCEPTED,
    invitedBy: ownerNodeId,
    invitedAt: now,
    respondedAt: now,
    updatedAt: now,
  }));
  const group = normalizeGroup({
    id,
    name: groupName,
    ownerNodeId,
    members,
    createdAt: now,
    updatedAt: now,
  });
  if (!group) {
    throw new Error('No se pudo crear el grupo.');
  }
  return [...list, group];
}

export function isGroupDraftDirty(group, draft = {}) {
  const saved = normalizeGroup(group);
  if (!saved) {
    return false;
  }
  const name = normalizeGroupName(draft.name);
  const nodeIds = normalizeNodeIds(draft.nodeIds).sort();
  const savedIds = saved.nodeIds.slice().sort();
  return (
    name !== saved.name ||
    nodeIds.length !== savedIds.length ||
    nodeIds.some((id, index) => id !== savedIds[index])
  );
}

export function updateGroup(groups, id, patch = {}, options = {}) {
  const list = normalizeGroups(groups);
  const target = String(id ?? '').trim();
  const index = list.findIndex((group) => group.id === target);
  if (index < 0) {
    throw new Error('El grupo no existe.');
  }
  const current = list[index];
  const name =
    patch.name === undefined ? current.name : normalizeGroupName(patch.name);
  if (!name) {
    throw new Error('El nombre del grupo es obligatorio.');
  }
  if (
    list.some(
      (group) => group.id !== target && nameKey(group.name) === nameKey(name),
    )
  ) {
    throw new Error('Ya existe un grupo con ese nombre.');
  }
  const nodeIds =
    patch.nodeIds === undefined
      ? current.nodeIds
      : normalizeNodeIds(patch.nodeIds);
  const now = options.now || new Date().toISOString();
  const existing = new Map(current.members.map((member) => [member.nodeId, member]));
  const members = nodeIds.map((nodeId) => {
    const member = existing.get(nodeId);
    if (member) {
      return member;
    }
    return {
      nodeId,
      status: MEMBER_ACCEPTED,
      invitedBy: current.ownerNodeId,
      invitedAt: now,
      respondedAt: now,
      updatedAt: now,
    };
  });
  const updated = normalizeGroup({
    ...current,
    name,
    members,
    nodeIds,
    updatedAt: now,
  });
  if (!updated) {
    throw new Error('No se pudo actualizar el grupo.');
  }
  const next = list.slice();
  next[index] = updated;
  return next;
}

export function removeGroup(groups, id) {
  const target = String(id ?? '').trim();
  return normalizeGroups(groups).filter((group) => group.id !== target);
}

export function formatGroupView(groupId) {
  const id = String(groupId ?? '').trim();
  return id ? `${GROUP_VIEW_PREFIX}${id}` : VIEW_TARGET;
}

export function parseView(value) {
  const raw = String(value ?? '');
  if (raw === VIEW_ALL) {
    return { kind: 'all', groupId: null };
  }
  if (raw.startsWith(GROUP_VIEW_PREFIX)) {
    const groupId = raw.slice(GROUP_VIEW_PREFIX.length).trim();
    if (groupId) {
      return { kind: 'group', groupId };
    }
  }
  return { kind: 'target', groupId: null };
}

export function normalizeView(value, groups = []) {
  const parsed = parseView(value);
  if (parsed.kind === 'all') {
    return VIEW_ALL;
  }
  if (parsed.kind === 'group') {
    return findGroup(groups, parsed.groupId)
      ? formatGroupView(parsed.groupId)
      : VIEW_TARGET;
  }
  return VIEW_TARGET;
}

export function migrateLegacyView(showAll, groups = []) {
  return normalizeView(showAll ? VIEW_ALL : VIEW_TARGET, groups);
}

export function viewLabel(value, groups = []) {
  const parsed = parseView(normalizeView(value, groups));
  if (parsed.kind === 'all') {
    return 'Todos';
  }
  if (parsed.kind === 'group') {
    return findGroup(groups, parsed.groupId)?.name || 'Grupo';
  }
  return 'Objetivo';
}

export function viewOptions(groups = []) {
  return [
    { value: VIEW_TARGET, label: 'Objetivo', kind: 'target' },
    ...normalizeGroups(groups).map((group) => ({
      value: formatGroupView(group.id),
      label: group.name,
      kind: 'group',
    })),
    { value: VIEW_ALL, label: 'Todos', kind: 'all' },
  ];
}

export function filterPeersByView(peers, view, groups = [], navTarget = null) {
  const list = (Array.isArray(peers) ? peers : []).filter((peer) => peer?.id);
  const parsed = parseView(normalizeView(view, groups));
  if (parsed.kind === 'target') {
    const target = normalizeNodeId(navTarget);
    return target
      ? list.filter((peer) => normalizeNodeId(peer.id) === target)
      : [];
  }
  if (parsed.kind === 'group') {
    const group = findGroup(groups, parsed.groupId);
    if (!group) {
      return [];
    }
    const members = new Set(group.nodeIds);
    return list.filter((peer) => members.has(normalizeNodeId(peer.id)));
  }
  return list;
}
