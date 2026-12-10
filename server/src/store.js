import {
  HttpError,
  MAX_GROUP_MEMBERS,
  bearerToken,
  createToken,
  hashSecret,
  hashToken,
  normalizeGroupId,
  normalizeGroupName,
  normalizeNodeId,
  publicNode,
  validGroupId,
  validNodeId,
  verifySecret,
} from './security.js';

const ROLES = new Set(['member', 'approver', 'super_admin']);
const MEMBER_STATUSES = new Set(['invited', 'accepted', 'rejected']);
const NODE_STATUSES = new Set(['pending', 'approved', 'rejected']);

function isoNow() {
  return new Date().toISOString();
}

function memberIds(value) {
  const source = Array.isArray(value) ? value : [];
  const result = [];
  const seen = new Set();
  for (const item of source) {
    const raw = typeof item === 'string' ? item : item?.nodeId;
    const id = normalizeNodeId(raw);
    if (!id || !validNodeId(id) || seen.has(id)) {
      continue;
    }
    seen.add(id);
    result.push(id);
  }
  return result;
}

function groupToJson(group, members) {
  return {
    id: group.id,
    name: group.name,
    ownerNodeId: group.owner_node_id,
    createdAt: group.created_at,
    updatedAt: group.updated_at,
    deletedAt: group.deleted_at || null,
    members: group.deleted_at
      ? []
      : members.map((member) => ({
          nodeId: member.node_id,
          status: member.status,
          invitedBy: member.invited_by,
          invitedAt: member.invited_at,
          respondedAt: member.responded_at || null,
          updatedAt: member.updated_at,
        })),
  };
}

const BROADCAST_ID = '*';

function clampInt(value, min, max, fallback = 0) {
  const number = Number(value);
  if (!Number.isFinite(number)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, Math.trunc(number)));
}

function normalizeTelemetryPosition(raw, nowIso) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const nodeId = normalizeNodeId(raw.id ?? raw.nodeId);
  if (!validNodeId(nodeId)) {
    return null;
  }
  const hasFix = raw.hasFix === true || raw.hasFix === 1;
  const lat = Number(raw.lat);
  const lon = Number(raw.lon);
  const fixValid =
    hasFix &&
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= -90 &&
    lat <= 90 &&
    lon >= -180 &&
    lon <= 180;
  return {
    nodeId,
    hasFix: fixValid ? 1 : 0,
    lat: fixValid ? lat : null,
    lon: fixValid ? lon : null,
    accuracy: fixValid ? Math.max(0, Number(raw.accuracy) || 0) : null,
    altitudeM: fixValid ? clampInt(raw.altitudeM, -20000, 60000, 0) : null,
    satellites: clampInt(raw.satellites, 0, 255, 0),
    gpsSource: clampInt(raw.gpsSource, 0, 255, 0),
    fixAgeMs: clampInt(raw.fixAgeMs, 0, 65535, 0),
    rssi: clampInt(raw.rssi, -128, 0, 0),
    bootId: clampInt(raw.bootId, 0, 65535, 0),
    seq: clampInt(raw.seq, 0, 4294967295, 0),
    observedAt: nowIso,
  };
}

function normalizeTelemetryMessage(raw, nowIso) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const from = normalizeNodeId(raw.from ?? raw.fromNodeId);
  if (!validNodeId(from)) {
    return null;
  }
  const rawTo = String(raw.to ?? raw.toNodeId ?? '').trim();
  const to = rawTo === BROADCAST_ID ? BROADCAST_ID : normalizeNodeId(rawTo);
  if (to !== BROADCAST_ID && !validNodeId(to)) {
    return null;
  }
  const text = String(raw.text ?? '').slice(0, 180);
  if (text.length === 0) {
    return null;
  }
  const msgId = clampInt(raw.msgId, 0, 4294967295, 0);
  const bootId = clampInt(raw.fromBootId ?? raw.bootId, 0, 65535, 0);
  return {
    key: `${from}:${bootId}:${msgId}`,
    from,
    to,
    msgId,
    bootId,
    text,
    sentAt: raw.sentAt ? String(raw.sentAt).slice(0, 40) : nowIso,
    receivedAt: nowIso,
  };
}

export function createStore({
  db,
  fleetId = 'default',
  fleetName = 'LoRa Messenger',
  fleetCode,
  superAdminNodeId = '',
}) {
  if (!db) {
    throw new Error('db is required');
  }
  if (!fleetCode) {
    throw new Error('fleetCode is required');
  }

  function getFleet() {
    return db.get('SELECT * FROM fleets WHERE id = ?', [fleetId]);
  }

  function bumpRevision() {
    db.run('UPDATE fleets SET revision = revision + 1 WHERE id = ?', [fleetId]);
  }

  function setNodeStatus(nodeId, status, extra = {}) {
    db.run(
      `UPDATE nodes
       SET status = ?,
           role = COALESCE(?, role),
           approved_at = ?,
           approved_by = ?,
           last_seen_at = COALESCE(?, last_seen_at)
       WHERE fleet_id = ? AND node_id = ?`,
      [
        status,
        extra.role || null,
        extra.approvedAt ?? null,
        extra.approvedBy ?? null,
        extra.lastSeenAt ?? null,
        fleetId,
        nodeId,
      ],
    );
  }

  function fleetRevision() {
    return getFleet()?.revision || 0;
  }

  function ensureFleet() {
    const normalizedSuper = normalizeNodeId(superAdminNodeId);
    const existing = getFleet();
    if (!existing) {
      db.run(
        `INSERT INTO fleets
         (id, name, code_hash, revision, super_admin_node_id, created_at)
         VALUES (?, ?, ?, 0, ?, ?)`,
        [
          fleetId,
          fleetName,
          hashSecret(fleetCode),
          normalizedSuper || null,
          isoNow(),
        ],
      );
    }

    const fleet = getFleet();
    if (normalizedSuper) {
      if (!fleet.super_admin_node_id) {
        db.run(
          'UPDATE fleets SET super_admin_node_id = ? WHERE id = ?',
          [normalizedSuper, fleetId],
        );
      }
      if (fleet.super_admin_node_id === normalizedSuper) {
        const node = db.get(
          'SELECT * FROM nodes WHERE fleet_id = ? AND node_id = ?',
          [fleetId, normalizedSuper],
        );
        if (node) {
          setNodeStatus(normalizedSuper, 'approved', {
            role: 'super_admin',
            approvedAt: node.approved_at || isoNow(),
            approvedBy: node.approved_by || 'config',
          });
        }
      }
    }
    db.persist();
    return getFleet();
  }

  function enroll({ fleetCode: code, nodeId: rawNodeId, enrollSecret, clientId, platform }) {
    const nodeId = normalizeNodeId(rawNodeId);
    if (!validNodeId(nodeId)) {
      throw new HttpError(400, 'Node ID inválido.');
    }
    const secret = String(enrollSecret ?? '').trim();
    if (secret.length < 6 || secret.length > 128) {
      throw new HttpError(400, 'Secreto de nodo inválido.');
    }
    const fleet = getFleet();
    if (!fleet || !verifySecret(String(code ?? ''), fleet.code_hash)) {
      throw new HttpError(403, 'Código de flota inválido.');
    }

    const now = isoNow();
    const token = createToken();
    const tokenHash = hashToken(token);
    const normalizedClient = String(clientId ?? '').trim().slice(0, 100) || null;
    const normalizedPlatform = String(platform ?? '').trim().slice(0, 32) || null;

    db.transaction(() => {
      let node = db.get(
        'SELECT * FROM nodes WHERE fleet_id = ? AND node_id = ?',
        [fleetId, nodeId],
      );
      if (!node) {
        db.run(
          `INSERT INTO nodes
           (fleet_id, node_id, secret_hash, status, role, created_at)
           VALUES (?, ?, ?, 'pending', 'member', ?)`,
          [fleetId, nodeId, hashSecret(secret), now],
        );
        node = db.get(
          'SELECT * FROM nodes WHERE fleet_id = ? AND node_id = ?',
          [fleetId, nodeId],
        );
      } else if (!node.secret_hash) {
        db.run(
          'UPDATE nodes SET secret_hash = ? WHERE fleet_id = ? AND node_id = ?',
          [hashSecret(secret), fleetId, nodeId],
        );
      } else if (!verifySecret(secret, node.secret_hash)) {
        throw new HttpError(403, 'Secreto de nodo inválido.');
      }

      const isConfiguredSuper =
        getFleet().super_admin_node_id &&
        getFleet().super_admin_node_id === nodeId;
      if (isConfiguredSuper) {
        setNodeStatus(nodeId, 'approved', {
          role: 'super_admin',
          approvedAt: node.approved_at || now,
          approvedBy: node.approved_by || 'config',
        });
      }

      db.run(
        `INSERT INTO node_tokens
         (token_hash, fleet_id, node_id, client_id, platform, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [tokenHash, fleetId, nodeId, normalizedClient, normalizedPlatform, now],
      );
      db.run(
        'UPDATE nodes SET last_seen_at = ? WHERE fleet_id = ? AND node_id = ?',
        [now, fleetId, nodeId],
      );
    });

    const node = db.get(
      'SELECT * FROM nodes WHERE fleet_id = ? AND node_id = ?',
      [fleetId, nodeId],
    );
    return {
      token,
      node: publicNode(node),
      fleet: { id: fleetId, revision: getFleet().revision },
    };
  }

  function authenticate(request) {
    const token = bearerToken(request);
    if (!token) {
      throw new HttpError(401, 'Token requerido.');
    }
    const row = db.get(
      `SELECT t.*, n.status, n.role, n.approved_at, n.created_at AS node_created_at,
              f.super_admin_node_id
       FROM node_tokens t
       JOIN nodes n ON n.fleet_id = t.fleet_id AND n.node_id = t.node_id
       JOIN fleets f ON f.id = t.fleet_id
       WHERE t.token_hash = ? AND t.fleet_id = ?`,
      [hashToken(token), fleetId],
    );
    if (!row) {
      throw new HttpError(401, 'Token inválido.');
    }
    return {
      fleetId,
      nodeId: row.node_id,
      status: row.status,
      role: row.role,
      isSuperAdmin:
        row.role === 'super_admin' || row.super_admin_node_id === row.node_id,
      isApprover:
        row.role === 'approver' ||
        row.role === 'super_admin' ||
        row.super_admin_node_id === row.node_id,
      clientId: row.client_id || '',
    };
  }

  function assertApproved(ctx) {
    if (ctx.status !== 'approved') {
      throw new HttpError(403, 'Nodo pendiente de aprobación.');
    }
  }

  function assertApprover(ctx) {
    assertApproved(ctx);
    if (!ctx.isApprover) {
      throw new HttpError(403, 'Permisos insuficientes.');
    }
  }

  function assertSuperAdmin(ctx) {
    assertApproved(ctx);
    if (!ctx.isSuperAdmin) {
      throw new HttpError(403, 'Solo el super admin puede hacer esto.');
    }
  }

  function loadGroups(includeDeleted = true) {
    const groups = db.all(
      `SELECT * FROM groups
       WHERE fleet_id = ? ${includeDeleted ? '' : 'AND deleted_at IS NULL'}
       ORDER BY updated_at DESC, id ASC`,
      [fleetId],
    );
    const members = db.all(
      'SELECT * FROM group_members WHERE fleet_id = ? ORDER BY node_id ASC',
      [fleetId],
    );
    const byGroup = new Map();
    for (const member of members) {
      if (!byGroup.has(member.group_id)) {
        byGroup.set(member.group_id, []);
      }
      byGroup.get(member.group_id).push(member);
    }
    return groups.map((group) =>
      groupToJson(group, byGroup.get(group.id) || []),
    );
  }

  function loadInvitations(ctx) {
    return db.all(
      `SELECT m.group_id, m.invited_by, m.invited_at, m.updated_at,
              g.name AS group_name, g.owner_node_id
       FROM group_members m
       JOIN groups g ON g.fleet_id = m.fleet_id AND g.id = m.group_id
       WHERE m.fleet_id = ? AND m.node_id = ? AND m.status = 'invited'
         AND g.deleted_at IS NULL
       ORDER BY m.updated_at DESC`,
      [fleetId, ctx.nodeId],
    ).map((row) => ({
      groupId: row.group_id,
      groupName: row.group_name,
      ownerNodeId: row.owner_node_id,
      invitedBy: row.invited_by,
      invitedAt: row.invited_at,
      updatedAt: row.updated_at,
    }));
  }

  function loadAdminNodes(ctx) {
    if (!ctx.isApprover) {
      return { pendingNodes: [], nodes: [] };
    }
    const rows = db.all(
      `SELECT * FROM nodes WHERE fleet_id = ? ORDER BY created_at ASC, node_id ASC`,
      [fleetId],
    );
    const pendingNodes = rows
      .filter((row) => row.status === 'pending')
      .map((row) => publicNode(row));
    return {
      pendingNodes,
      nodes: ctx.isSuperAdmin ? rows.map((row) => publicNode(row)) : [],
    };
  }

  function snapshot(ctx) {
    const fleet = getFleet();
    const own = db.get(
      'SELECT * FROM nodes WHERE fleet_id = ? AND node_id = ?',
      [fleetId, ctx.nodeId],
    );
    const base = {
      revision: fleet.revision,
      serverTime: isoNow(),
      node: publicNode(own),
      groups: [],
      invitations: [],
      pendingNodes: [],
      nodes: [],
    };
    if (ctx.status !== 'approved') {
      return base;
    }
    return {
      ...base,
      groups: loadGroups(true),
      invitations: loadInvitations(ctx),
      ...loadAdminNodes(ctx),
    };
  }

  function getGroup(groupId) {
    return db.get('SELECT * FROM groups WHERE fleet_id = ? AND id = ?', [
      fleetId,
      groupId,
    ]);
  }

  function getMember(groupId, nodeId) {
    return db.get(
      'SELECT * FROM group_members WHERE fleet_id = ? AND group_id = ? AND node_id = ?',
      [fleetId, groupId, nodeId],
    );
  }

  function countMembers(groupId) {
    return (
      db.get(
        'SELECT COUNT(*) AS count FROM group_members WHERE fleet_id = ? AND group_id = ?',
        [fleetId, groupId],
      )?.count || 0
    );
  }

  function groupAccess(ctx, group) {
    return (
      ctx.isSuperAdmin ||
      group.owner_node_id === ctx.nodeId ||
      getMember(group.id, ctx.nodeId)?.status === 'accepted'
    );
  }

  function canEditGroup(ctx, group) {
    return ctx.isSuperAdmin || group.owner_node_id === ctx.nodeId;
  }

  function insertMember(groupId, nodeId, status, actor, now) {
    db.run(
      `INSERT INTO group_members
       (fleet_id, group_id, node_id, status, invited_by, invited_at, responded_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`,
      [fleetId, groupId, nodeId, status, actor, now, now],
    );
  }

  function applyGroupUpsert(ctx, op, now) {
    const groupId = normalizeGroupId(op.groupId ?? op.group?.id);
    if (!validGroupId(groupId)) {
      throw new HttpError(400, 'Grupo inválido.');
    }
    const name = normalizeGroupName(op.name ?? op.group?.name);
    const incomingIds = memberIds(
      op.members ?? op.group?.members ?? op.nodeIds ?? op.group?.nodeIds,
    );
    if (incomingIds.length > MAX_GROUP_MEMBERS) {
      throw new HttpError(400, `Máximo ${MAX_GROUP_MEMBERS} nodos por grupo.`);
    }
    let group = getGroup(groupId);
    if (group && !canEditGroup(ctx, group)) {
      throw new HttpError(403, 'Solo el dueño puede editar el grupo.');
    }
    if (!group) {
      if (!name) {
        throw new HttpError(400, 'El nombre del grupo es obligatorio.');
      }
      group = {
        fleet_id: fleetId,
        id: groupId,
        name,
        owner_node_id: ctx.nodeId,
        created_at: now,
        updated_at: now,
        deleted_at: null,
      };
      db.run(
        `INSERT INTO groups
         (fleet_id, id, name, owner_node_id, created_at, updated_at, deleted_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL)`,
        [fleetId, groupId, name, ctx.nodeId, now, now],
      );
    } else if (group.deleted_at) {
      throw new HttpError(410, 'El grupo está eliminado.');
    } else if (name && name !== group.name) {
      db.run(
        'UPDATE groups SET name = ?, updated_at = ? WHERE fleet_id = ? AND id = ?',
        [name, now, fleetId, groupId],
      );
      group.name = name;
      group.updated_at = now;
    }

    const hasMemberList =
      op.members !== undefined ||
      op.group?.members !== undefined ||
      op.nodeIds !== undefined ||
      op.group?.nodeIds !== undefined;
    if (hasMemberList) {
      const existing = db.all(
        'SELECT * FROM group_members WHERE fleet_id = ? AND group_id = ?',
        [fleetId, groupId],
      );
      const existingById = new Map(existing.map((row) => [row.node_id, row]));
      const incomingSet = new Set(incomingIds);
      for (const nodeId of incomingIds) {
        if (existingById.has(nodeId)) {
          continue;
        }
        const status = nodeId === group.owner_node_id ? 'accepted' : 'invited';
        insertMember(groupId, nodeId, status, ctx.nodeId, now);
      }
      for (const row of existing) {
        if (!incomingSet.has(row.node_id)) {
          db.run(
            'DELETE FROM group_members WHERE fleet_id = ? AND group_id = ? AND node_id = ?',
            [fleetId, groupId, row.node_id],
          );
        }
      }
    }
    db.run('UPDATE groups SET updated_at = ? WHERE fleet_id = ? AND id = ?', [
      now,
      fleetId,
      groupId,
    ]);
    bumpRevision();
  }

  function applyGroupInvite(ctx, op, now) {
    const groupId = normalizeGroupId(op.groupId);
    const nodeId = normalizeNodeId(op.nodeId);
    const group = getGroup(groupId);
    if (!group || group.deleted_at) {
      throw new HttpError(404, 'Grupo no encontrado.');
    }
    if (!validNodeId(nodeId)) {
      throw new HttpError(400, 'Node ID inválido.');
    }
    if (!groupAccess(ctx, group)) {
      throw new HttpError(403, 'No podés invitar a este grupo.');
    }
    const existing = getMember(groupId, nodeId);
    if (existing?.status === 'accepted') {
      return;
    }
    if (!existing && countMembers(groupId) >= MAX_GROUP_MEMBERS) {
      throw new HttpError(400, `Máximo ${MAX_GROUP_MEMBERS} nodos por grupo.`);
    }
    if (existing) {
      db.run(
        `UPDATE group_members
         SET status = 'invited', invited_by = ?, invited_at = ?, responded_at = NULL,
             updated_at = ?
         WHERE fleet_id = ? AND group_id = ? AND node_id = ?`,
        [ctx.nodeId, now, now, fleetId, groupId, nodeId],
      );
    } else {
      insertMember(groupId, nodeId, 'invited', ctx.nodeId, now);
    }
    db.run('UPDATE groups SET updated_at = ? WHERE fleet_id = ? AND id = ?', [
      now,
      fleetId,
      groupId,
    ]);
    bumpRevision();
  }

  function applyGroupRespond(ctx, op, now) {
    const groupId = normalizeGroupId(op.groupId);
    const status = String(op.status ?? '').trim();
    if (!MEMBER_STATUSES.has(status) || status === 'invited') {
      throw new HttpError(400, 'Respuesta inválida.');
    }
    const group = getGroup(groupId);
    if (!group || group.deleted_at) {
      throw new HttpError(404, 'Grupo no encontrado.');
    }
    const member = getMember(groupId, ctx.nodeId);
    if (!member || member.status !== 'invited') {
      throw new HttpError(409, 'No hay invitación pendiente.');
    }
    db.run(
      `UPDATE group_members
       SET status = ?, responded_at = ?, updated_at = ?
       WHERE fleet_id = ? AND group_id = ? AND node_id = ?`,
      [status, now, now, fleetId, groupId, ctx.nodeId],
    );
    db.run('UPDATE groups SET updated_at = ? WHERE fleet_id = ? AND id = ?', [
      now,
      fleetId,
      groupId,
    ]);
    bumpRevision();
  }

  function applyGroupRemove(ctx, op, now) {
    const groupId = normalizeGroupId(op.groupId);
    const nodeId = normalizeNodeId(op.nodeId);
    const group = getGroup(groupId);
    if (!group || group.deleted_at) {
      throw new HttpError(404, 'Grupo no encontrado.');
    }
    if (!canEditGroup(ctx, group)) {
      throw new HttpError(403, 'Solo el dueño puede quitar miembros.');
    }
    db.run(
      'DELETE FROM group_members WHERE fleet_id = ? AND group_id = ? AND node_id = ?',
      [fleetId, groupId, nodeId],
    );
    db.run('UPDATE groups SET updated_at = ? WHERE fleet_id = ? AND id = ?', [
      now,
      fleetId,
      groupId,
    ]);
    bumpRevision();
  }

  function applyGroupDelete(ctx, op, now) {
    const groupId = normalizeGroupId(op.groupId);
    const group = getGroup(groupId);
    if (!group || group.deleted_at) {
      return;
    }
    if (!canEditGroup(ctx, group)) {
      throw new HttpError(403, 'Solo el dueño o super admin puede eliminarlo.');
    }
    db.run(
      'UPDATE groups SET deleted_at = ?, updated_at = ? WHERE fleet_id = ? AND id = ?',
      [now, now, fleetId, groupId],
    );
    bumpRevision();
  }

  function applyOperation(ctx, op, now) {
    const type = String(op?.type ?? '').trim();
    switch (type) {
      case 'group.upsert':
        applyGroupUpsert(ctx, op, now);
        return;
      case 'group.invite':
        applyGroupInvite(ctx, op, now);
        return;
      case 'group.respond':
        applyGroupRespond(ctx, op, now);
        return;
      case 'group.remove':
        applyGroupRemove(ctx, op, now);
        return;
      case 'group.delete':
        applyGroupDelete(ctx, op, now);
        return;
      default:
        throw new HttpError(400, `Operación desconocida: ${type || '(vacía)'}`);
    }
  }

  function sync(ctx, payload = {}) {
    const ops = Array.isArray(payload.ops) ? payload.ops : [];
    if (ops.length > 500) {
      throw new HttpError(413, 'Demasiadas operaciones.');
    }
    const appliedOpIds = [];
    const failedOpIds = [];
    const errors = [];

    if (ctx.status === 'approved' && ops.length > 0) {
      db.transaction(() => {
        for (const op of ops) {
          const opId = String(op?.opId ?? '').trim();
          if (!opId || opId.length > 100) {
            failedOpIds.push(opId);
            errors.push({ opId, message: 'opId inválido.' });
            continue;
          }
          const seen = db.get(
            'SELECT 1 AS found FROM sync_ops WHERE fleet_id = ? AND op_id = ?',
            [fleetId, opId],
          );
          if (seen) {
            appliedOpIds.push(opId);
            continue;
          }
          try {
            applyOperation(ctx, op, isoNow());
            db.run(
              `INSERT INTO sync_ops (fleet_id, op_id, node_id, created_at)
               VALUES (?, ?, ?, ?)`,
              [fleetId, opId, ctx.nodeId, isoNow()],
            );
            appliedOpIds.push(opId);
          } catch (error) {
            failedOpIds.push(opId);
            errors.push({
              opId,
              message: error?.message || 'No se pudo aplicar la operación.',
            });
          }
        }
        db.run(
          'UPDATE nodes SET last_seen_at = ? WHERE fleet_id = ? AND node_id = ?',
          [isoNow(), fleetId, ctx.nodeId],
        );
      });
    } else {
      db.run(
        'UPDATE nodes SET last_seen_at = ? WHERE fleet_id = ? AND node_id = ?',
        [isoNow(), fleetId, ctx.nodeId],
      );
    }

    return {
      ...snapshot(ctx),
      appliedOpIds,
      failedOpIds,
      errors,
    };
  }

  function ingestTelemetry(ctx, payload = {}) {
    assertApproved(ctx);
    const rawPositions = Array.isArray(payload.positions)
      ? payload.positions
      : [];
    const rawMessages = Array.isArray(payload.messages) ? payload.messages : [];
    if (rawPositions.length > 64) {
      throw new HttpError(413, 'Demasiadas posiciones.');
    }
    if (rawMessages.length > 50) {
      throw new HttpError(413, 'Demasiados mensajes.');
    }
    const now = isoNow();
    const positions = rawPositions
      .map((item) => normalizeTelemetryPosition(item, now))
      .filter(Boolean);
    const messageMap = new Map();
    for (const item of rawMessages) {
      const message = normalizeTelemetryMessage(item, now);
      if (message && !messageMap.has(message.key)) {
        messageMap.set(message.key, message);
      }
    }
    const messages = Array.from(messageMap.values());

    db.transaction(() => {
      for (const position of positions) {
        db.run(
          `INSERT OR REPLACE INTO node_positions
             (fleet_id, node_id, boot_id, seq, has_fix, lat, lon, accuracy,
              altitude_m, satellites, gps_source, fix_age_ms, rssi,
              uplink_node_id, observed_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            fleetId,
            position.nodeId,
            position.bootId,
            position.seq,
            position.hasFix,
            position.lat,
            position.lon,
            position.accuracy,
            position.altitudeM,
            position.satellites,
            position.gpsSource,
            position.fixAgeMs,
            position.rssi,
            ctx.nodeId,
            position.observedAt,
            now,
          ],
        );
      }
      for (const message of messages) {
        db.run(
          `INSERT OR IGNORE INTO node_messages
             (fleet_id, message_key, from_node_id, to_node_id, boot_id, msg_id,
              text, sent_at, received_at, uplink_node_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            fleetId,
            message.key,
            message.from,
            message.to,
            message.bootId,
            message.msgId,
            message.text,
            message.sentAt,
            message.receivedAt,
            ctx.nodeId,
          ],
        );
      }
      db.run(
        'UPDATE nodes SET last_seen_at = ? WHERE fleet_id = ? AND node_id = ?',
        [now, fleetId, ctx.nodeId],
      );
    });

    return { positions: positions.length, messages: messages.length };
  }

  function listPositions(ctx) {
    assertApprover(ctx);
    return db
      .all(
        `SELECT * FROM node_positions WHERE fleet_id = ?
         ORDER BY updated_at DESC, node_id ASC`,
        [fleetId],
      )
      .map((row) => ({
        id: row.node_id,
        bootId: row.boot_id,
        seq: row.seq,
        hasFix: row.has_fix === 1,
        lat: row.lat,
        lon: row.lon,
        accuracy: row.accuracy,
        altitudeM: row.altitude_m,
        satellites: row.satellites,
        gpsSource: row.gps_source,
        fixAgeMs: row.fix_age_ms,
        rssi: row.rssi,
        uplinkNodeId: row.uplink_node_id,
        observedAt: row.observed_at,
        updatedAt: row.updated_at,
      }));
  }

  function listMessages(ctx) {
    assertApprover(ctx);
    return db
      .all(
        `SELECT * FROM node_messages WHERE fleet_id = ?
         ORDER BY received_at DESC LIMIT 200`,
        [fleetId],
      )
      .map((row) => ({
        from: row.from_node_id,
        to: row.to_node_id,
        bootId: row.boot_id,
        msgId: row.msg_id,
        text: row.text,
        sentAt: row.sent_at,
        receivedAt: row.received_at,
        uplinkNodeId: row.uplink_node_id,
      }));
  }

  function listNodes(ctx) {
    assertApprover(ctx);
    return db
      .all(
        `SELECT * FROM nodes WHERE fleet_id = ?
         ORDER BY status ASC, created_at ASC, node_id ASC`,
        [fleetId],
      )
      .map((row) => publicNode(row));
  }

  function approveNode(ctx, rawNodeId) {
    assertApprover(ctx);
    const nodeId = normalizeNodeId(rawNodeId);
    const node = db.get(
      'SELECT * FROM nodes WHERE fleet_id = ? AND node_id = ?',
      [fleetId, nodeId],
    );
    if (!node) {
      throw new HttpError(404, 'Nodo no encontrado.');
    }
    db.transaction(() => {
      setNodeStatus(nodeId, 'approved', {
        role: node.role === 'super_admin' ? 'super_admin' : node.role,
        approvedAt: isoNow(),
        approvedBy: ctx.nodeId,
      });
      bumpRevision();
    });
    return publicNode(
      db.get('SELECT * FROM nodes WHERE fleet_id = ? AND node_id = ?', [
        fleetId,
        nodeId,
      ]),
    );
  }

  function rejectNode(ctx, rawNodeId) {
    assertApprover(ctx);
    const nodeId = normalizeNodeId(rawNodeId);
    const node = db.get(
      'SELECT * FROM nodes WHERE fleet_id = ? AND node_id = ?',
      [fleetId, nodeId],
    );
    if (!node) {
      throw new HttpError(404, 'Nodo no encontrado.');
    }
    if (ctx.isSuperAdmin && nodeId === ctx.nodeId) {
      throw new HttpError(400, 'El super admin no puede rechazarse a sí mismo.');
    }
    db.transaction(() => {
      setNodeStatus(nodeId, 'rejected', {
        role: 'member',
        approvedAt: null,
        approvedBy: ctx.nodeId,
      });
      bumpRevision();
    });
    return publicNode(
      db.get('SELECT * FROM nodes WHERE fleet_id = ? AND node_id = ?', [
        fleetId,
        nodeId,
      ]),
    );
  }

  function setNodeRole(ctx, rawNodeId, rawRole) {
    assertSuperAdmin(ctx);
    const nodeId = normalizeNodeId(rawNodeId);
    const role = String(rawRole ?? '').trim();
    if (!ROLES.has(role)) {
      throw new HttpError(400, 'Rol inválido.');
    }
    const node = db.get(
      'SELECT * FROM nodes WHERE fleet_id = ? AND node_id = ?',
      [fleetId, nodeId],
    );
    if (!node) {
      throw new HttpError(404, 'Nodo no encontrado.');
    }
    if (node.status !== 'approved' && role !== 'member') {
      throw new HttpError(409, 'El nodo debe estar aprobado.');
    }
    db.transaction(() => {
      const fleet = getFleet();
      if (role === 'super_admin') {
        if (fleet.super_admin_node_id && fleet.super_admin_node_id !== nodeId) {
          db.run(
            `UPDATE nodes SET role = 'approver'
             WHERE fleet_id = ? AND node_id = ? AND role = 'super_admin'`,
            [fleetId, fleet.super_admin_node_id],
          );
        }
        db.run('UPDATE fleets SET super_admin_node_id = ? WHERE id = ?', [
          nodeId,
          fleetId,
        ]);
        setNodeStatus(nodeId, 'approved', {
          role: 'super_admin',
          approvedAt: node.approved_at || isoNow(),
          approvedBy: ctx.nodeId,
        });
      } else {
        if (fleet.super_admin_node_id === nodeId) {
          throw new HttpError(
            409,
            'Transferí el rol de super admin a otro nodo antes de cambiarlo.',
          );
        }
        setNodeStatus(nodeId, node.status, {
          role,
          approvedAt: node.approved_at || isoNow(),
          approvedBy: node.approved_by || ctx.nodeId,
        });
      }
      bumpRevision();
    });
    return publicNode(
      db.get('SELECT * FROM nodes WHERE fleet_id = ? AND node_id = ?', [
        fleetId,
        nodeId,
      ]),
    );
  }

  function bootstrapSuperAdmin(rawNodeId, { force = false } = {}) {
    const nodeId = normalizeNodeId(rawNodeId);
    if (!validNodeId(nodeId)) {
      throw new HttpError(400, 'Node ID inválido.');
    }
    const fleet = getFleet();
    if (
      fleet.super_admin_node_id &&
      fleet.super_admin_node_id !== nodeId &&
      !force
    ) {
      throw new HttpError(
        409,
        `Ya existe super admin: ${fleet.super_admin_node_id}. Usá --force para transferir.`,
      );
    }
    db.transaction(() => {
      const node = db.get(
        'SELECT * FROM nodes WHERE fleet_id = ? AND node_id = ?',
        [fleetId, nodeId],
      );
      if (!node) {
        db.run(
          `INSERT INTO nodes
           (fleet_id, node_id, secret_hash, status, role, created_at,
            approved_at, approved_by)
           VALUES (?, ?, NULL, 'approved', 'super_admin', ?, ?, 'bootstrap')`,
          [fleetId, nodeId, isoNow(), isoNow()],
        );
      } else {
        if (fleet.super_admin_node_id && fleet.super_admin_node_id !== nodeId) {
          db.run(
            `UPDATE nodes SET role = 'approver'
             WHERE fleet_id = ? AND node_id = ? AND role = 'super_admin'`,
            [fleetId, fleet.super_admin_node_id],
          );
        }
        setNodeStatus(nodeId, 'approved', {
          role: 'super_admin',
          approvedAt: node.approved_at || isoNow(),
          approvedBy: 'bootstrap',
        });
      }
      db.run('UPDATE fleets SET super_admin_node_id = ? WHERE id = ?', [
        nodeId,
        fleetId,
      ]);
      bumpRevision();
    });
    return publicNode(
      db.get('SELECT * FROM nodes WHERE fleet_id = ? AND node_id = ?', [
        fleetId,
        nodeId,
      ]),
    );
  }

  ensureFleet();

  return {
    fleetId,
    fleetRevision,
    ensureFleet,
    enroll,
    authenticate,
    sync,
    snapshot,
    ingestTelemetry,
    listPositions,
    listMessages,
    listNodes,
    approveNode,
    rejectNode,
    setNodeRole,
    bootstrapSuperAdmin,
    close: () => db.close(),
  };
}
