export const DASHBOARD_STALE_MS = 5 * 60 * 1000;

function parseTime(value) {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : 0;
  }
  const time = Date.parse(String(value ?? ''));
  return Number.isFinite(time) ? time : 0;
}

function toNumber(value) {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function text(value) {
  return String(value ?? '').trim();
}

export function relativeTime(value, now = Date.now()) {
  const time = parseTime(value);
  if (!time) {
    return '';
  }
  const diff = Math.max(0, now - time);
  if (diff < 5000) {
    return 'ahora';
  }
  if (diff < 60000) {
    return `hace ${Math.round(diff / 1000)} s`;
  }
  if (diff < 3600000) {
    return `hace ${Math.round(diff / 60000)} min`;
  }
  if (diff < 86400000) {
    return `hace ${Math.round(diff / 3600000)} h`;
  }
  return `hace ${Math.round(diff / 86400000)} d`;
}

export function statusLabel(status) {
  if (status === 'live') {
    return 'En vivo';
  }
  if (status === 'stale') {
    return 'Sin datos';
  }
  if (status === 'nofix') {
    return 'Sin GPS';
  }
  return status || '';
}

export function normalizeFleets(raw) {
  const source = Array.isArray(raw) ? raw : [];
  return source
    .map((fleet) => ({
      id: text(fleet?.id),
      name: text(fleet?.name) || text(fleet?.id),
    }))
    .filter((fleet) => fleet.id);
}

function normalizePosition(row, fleetNames, now) {
  const fleetId = text(row?.fleetId);
  const nodeId = text(row?.id);
  if (!nodeId) {
    return null;
  }
  const lat = toNumber(row?.lat);
  const lon = toNumber(row?.lon);
  const hasCoords =
    lat !== null &&
    lon !== null &&
    lat >= -90 &&
    lat <= 90 &&
    lon >= -180 &&
    lon <= 180;
  const hasFix = row?.hasFix === true || row?.hasFix === 1;
  const updatedAt = text(row?.updatedAt) || text(row?.observedAt);
  const updatedMs = parseTime(updatedAt);
  const ageMs = updatedMs ? Math.max(0, now - updatedMs) : null;
  const stale = hasFix && ageMs !== null && ageMs > DASHBOARD_STALE_MS;
  const status = !hasFix ? 'nofix' : stale ? 'stale' : 'live';
  const nodeName = text(row?.nodeName);
  const vesselName = text(row?.vesselName);
  return {
    id: nodeId,
    fleetId,
    fleetName: fleetNames.get(fleetId) || fleetId,
    nodeName,
    vesselName,
    label: vesselName || nodeName || nodeId,
    hasFix,
    hasCoords,
    lat: hasCoords ? lat : null,
    lon: hasCoords ? lon : null,
    accuracy: toNumber(row?.accuracy),
    altitudeM: toNumber(row?.altitudeM),
    satellites: toNumber(row?.satellites),
    gpsSource: toNumber(row?.gpsSource),
    fixAgeMs: toNumber(row?.fixAgeMs),
    rssi: toNumber(row?.rssi),
    uplinkNodeId: text(row?.uplinkNodeId),
    observedAt: text(row?.observedAt),
    updatedAt,
    ageMs,
    stale,
    status,
    statusLabel: statusLabel(status),
    updatedLabel: relativeTime(updatedAt, now),
  };
}

function normalizeNode(row, fleetNames, now) {
  const fleetId = text(row?.fleetId);
  const nodeId = text(row?.id);
  if (!nodeId) {
    return null;
  }
  return {
    id: nodeId,
    fleetId,
    fleetName: fleetNames.get(fleetId) || fleetId,
    status: text(row?.status),
    role: text(row?.role),
    approvedAt: text(row?.approvedAt),
    lastSeenAt: text(row?.lastSeenAt),
    lastSeenLabel: relativeTime(row?.lastSeenAt, now),
  };
}

function normalizeMessage(row, fleetNames) {
  const fleetId = text(row?.fleetId);
  const from = text(row?.from);
  const msgId = toNumber(row?.msgId);
  if (!from) {
    return null;
  }
  const receivedAt = text(row?.receivedAt);
  return {
    key: `${fleetId}:${from}:${toNumber(row?.bootId) ?? 0}:${msgId ?? 0}`,
    fleetId,
    fleetName: fleetNames.get(fleetId) || fleetId,
    from,
    to: text(row?.to) || '*',
    text: text(row?.text),
    sentAt: text(row?.sentAt),
    receivedAt,
    receivedLabel: relativeTime(receivedAt),
    uplinkNodeId: text(row?.uplinkNodeId),
  };
}

export function mergeMonitor(snapshot, { now = Date.now() } = {}) {
  const fleets = normalizeFleets(snapshot?.fleets);
  const fleetNames = new Map(fleets.map((fleet) => [fleet.id, fleet.name]));

  const positions = (Array.isArray(snapshot?.positions) ? snapshot.positions : [])
    .map((row) => normalizePosition(row, fleetNames, now))
    .filter(Boolean)
    .sort(
      (a, b) =>
        a.fleetName.localeCompare(b.fleetName) || a.label.localeCompare(b.label),
    );

  const nodes = (Array.isArray(snapshot?.nodes) ? snapshot.nodes : [])
    .map((row) => normalizeNode(row, fleetNames, now))
    .filter(Boolean)
    .sort(
      (a, b) =>
        a.fleetName.localeCompare(b.fleetName) || a.id.localeCompare(b.id),
    );

  const messages = (Array.isArray(snapshot?.messages) ? snapshot.messages : [])
    .map((row) => normalizeMessage(row, fleetNames))
    .filter(Boolean)
    .sort((a, b) => parseTime(b.receivedAt) - parseTime(a.receivedAt));

  const withFix = positions.filter((row) => row.hasFix);
  const summary = {
    fleets: fleets.length,
    positions: positions.length,
    live: withFix.filter((row) => row.status === 'live').length,
    stale: withFix.filter((row) => row.status === 'stale').length,
    nofix: positions.filter((row) => row.status === 'nofix').length,
    nodes: nodes.length,
    pendingNodes: nodes.filter((row) => row.status === 'pending').length,
    messages: messages.length,
    generatedAt: text(snapshot?.generatedAt),
  };

  return {
    fleets,
    positions,
    nodes,
    messages,
    summary,
    updatedAt: now,
  };
}
