import {
  MEMBER_ACCEPTED,
  MEMBER_REJECTED,
  normalizeGroups,
  normalizeNodeId,
} from './lm_groups.js';

export const GROUP_QUEUE_KEY = 'lm_group_queue_v1';
export const MAX_QUEUE_OPS = 500;

const OP_TYPES = new Set([
  'group.upsert',
  'group.invite',
  'group.respond',
  'group.remove',
  'group.delete',
]);

function storage() {
  try {
    return globalThis.localStorage || null;
  } catch (_) {
    return null;
  }
}

export function normalizeQueue(raw) {
  const source = Array.isArray(raw) ? raw : [];
  const result = [];
  const seen = new Set();
  for (const value of source) {
    if (!value || typeof value !== 'object') {
      continue;
    }
    const opId = String(value.opId ?? '').trim();
    const type = String(value.type ?? '').trim();
    if (!opId || seen.has(opId) || !OP_TYPES.has(type)) {
      continue;
    }
    seen.add(opId);
    result.push({ ...value, opId, type });
    if (result.length >= MAX_QUEUE_OPS) {
      break;
    }
  }
  return result;
}

export function loadQueue() {
  const store = storage();
  if (!store) {
    return [];
  }
  try {
    return normalizeQueue(JSON.parse(store.getItem(GROUP_QUEUE_KEY) || '[]'));
  } catch (_) {
    return [];
  }
}

export function saveQueue(queue) {
  const store = storage();
  if (!store) {
    return;
  }
  try {
    store.setItem(GROUP_QUEUE_KEY, JSON.stringify(normalizeQueue(queue)));
  } catch (_) {}
}

function makeOpId(prefix = 'op') {
  if (globalThis.crypto?.randomUUID) {
    return `${prefix}_${globalThis.crypto.randomUUID().replace(/-/g, '')}`;
  }
  return `${prefix}_${Date.now().toString(36)}${Math.random()
    .toString(36)
    .slice(2, 10)}`;
}

export function enqueue(queue, op, options = {}) {
  const list = normalizeQueue(queue);
  const type = String(op?.type ?? '').trim();
  if (!OP_TYPES.has(type)) {
    throw new Error('Operación de grupo inválida.');
  }
  const opId = String(op?.opId ?? '').trim() || makeOpId(type.split('.')[1]);
  const groupId = String(op?.groupId ?? '').trim();
  const filtered =
    options.replaceGroup && groupId
      ? list.filter(
          (item) => !(item.type === type && item.groupId === groupId),
        )
      : list;
  return normalizeQueue([...filtered, { ...op, opId, type }]);
}

export function queueGroupUpsert(queue, group, opId) {
  return enqueue(
    queue,
    {
      opId,
      type: 'group.upsert',
      groupId: group.id,
      name: group.name,
      members: group.nodeIds,
    },
    { replaceGroup: true },
  );
}

export function queueGroupDelete(queue, groupId, opId) {
  return enqueue(queue, { opId, type: 'group.delete', groupId });
}

export function queueGroupInvite(queue, groupId, nodeId, opId) {
  return enqueue(queue, {
    opId,
    type: 'group.invite',
    groupId,
    nodeId: normalizeNodeId(nodeId),
  });
}

export function queueGroupRespond(queue, groupId, status, opId) {
  const normalized = status === MEMBER_REJECTED ? MEMBER_REJECTED : MEMBER_ACCEPTED;
  return enqueue(
    queue,
    {
      opId,
      type: 'group.respond',
      groupId,
      status: normalized,
    },
    { replaceGroup: true },
  );
}

export function queueGroupRemove(queue, groupId, nodeId, opId) {
  return enqueue(queue, {
    opId,
    type: 'group.remove',
    groupId,
    nodeId: normalizeNodeId(nodeId),
  });
}

export function pendingGroupIds(queue) {
  const ids = new Set();
  for (const op of normalizeQueue(queue)) {
    if (op.groupId) {
      ids.add(String(op.groupId));
    }
  }
  return [...ids];
}

export function removeAppliedOps(queue, result = {}) {
  const ids = new Set(
    [...(result.appliedOpIds || []), ...(result.failedOpIds || [])].map(String),
  );
  if (ids.size === 0) {
    return normalizeQueue(queue);
  }
  return normalizeQueue(queue).filter((op) => !ids.has(op.opId));
}

export function mergeGroups(localGroups, serverGroups, options = {}) {
  const pending = new Set(options.pendingGroupIds || []);
  const server = normalizeGroups(serverGroups, { includeDeleted: true });
  const serverIds = new Set(server.map((group) => group.id));
  const visible = server.filter((group) => !group.deletedAt);
  const keepLocal = normalizeGroups(localGroups).filter(
    (group) => !serverIds.has(group.id) && pending.has(group.id),
  );
  return normalizeGroups([...visible, ...keepLocal]);
}

export function mergeSnapshot(localGroups, snapshot, queue = []) {
  const pending = pendingGroupIds(queue);
  return {
    groups: mergeGroups(localGroups, snapshot?.groups || [], {
      pendingGroupIds: pending,
    }),
    invitations: normalizeInvitations(snapshot?.invitations),
    pendingNodes: normalizeNodes(snapshot?.pendingNodes),
    nodes: normalizeNodes(snapshot?.nodes),
    node: snapshot?.node || null,
    revision: Number(snapshot?.revision) || 0,
  };
}

export function normalizeInvitations(raw) {
  const source = Array.isArray(raw) ? raw : [];
  return source
    .filter((item) => item && typeof item === 'object')
    .map((item) => ({
      groupId: String(item.groupId ?? '').trim(),
      groupName: String(item.groupName ?? '').trim(),
      ownerNodeId: normalizeNodeId(item.ownerNodeId),
      invitedBy: normalizeNodeId(item.invitedBy),
      invitedAt: item.invitedAt ? String(item.invitedAt) : '',
      updatedAt: item.updatedAt ? String(item.updatedAt) : '',
    }))
    .filter((item) => item.groupId && item.groupName);
}

export function normalizeNodes(raw) {
  const source = Array.isArray(raw) ? raw : [];
  return source
    .filter((item) => item && typeof item === 'object')
    .map((item) => ({
      id: normalizeNodeId(item.id),
      status: String(item.status ?? ''),
      role: String(item.role ?? 'member'),
      createdAt: item.createdAt ? String(item.createdAt) : '',
      approvedAt: item.approvedAt ? String(item.approvedAt) : null,
      approvedBy: item.approvedBy ? normalizeNodeId(item.approvedBy) : null,
      lastSeenAt: item.lastSeenAt ? String(item.lastSeenAt) : null,
    }))
    .filter((item) => item.id);
}
