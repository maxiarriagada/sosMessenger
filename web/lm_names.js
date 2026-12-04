import {
  LM_NODE_NAME_MAX_BYTES,
  LM_VESSEL_NAME_MAX_BYTES,
  truncateUtf8,
} from './lm_packets.js';
import { normalizeNodeId } from './lm_groups.js';

export const NODE_NAMES_KEY = 'lm_node_names_v1';
export const NODE_NAMES_PENDING_KEY = 'lm_node_names_pending_v1';
export const OWN_NODE_NAME_KEY = 'lm_own_node_name_v1';

function cleanName(value, maxBytes) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return truncateUtf8(text, maxBytes);
}

export function normalizeNodeName(value) {
  return cleanName(value, LM_NODE_NAME_MAX_BYTES);
}

export function normalizeVesselName(value) {
  return cleanName(value, LM_VESSEL_NAME_MAX_BYTES);
}

export function normalizeNameRecord(raw, fallbackId = '') {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const id = normalizeNodeId(raw.id ?? fallbackId);
  if (!id) {
    return null;
  }
  const updatedAt = Number(raw.updatedAt);
  return {
    id,
    nodeName: normalizeNodeName(raw.nodeName),
    vesselName: normalizeVesselName(raw.vesselName),
    updatedAt: Number.isFinite(updatedAt) && updatedAt > 0 ? updatedAt : 0,
  };
}

export function normalizeNameCache(raw) {
  const result = {};
  const source = raw instanceof Map ? Array.from(raw.values()) : raw;
  const values = Array.isArray(source)
    ? source
    : source && typeof source === 'object'
      ? Object.entries(source).map(([id, value]) => ({ id, ...value }))
      : [];
  for (const value of values) {
    const record = normalizeNameRecord(value);
    if (record) {
      result[record.id] = record;
    }
  }
  return result;
}

export function mergeNameCache(current, incoming) {
  const result = normalizeNameCache(current);
  for (const record of Object.values(normalizeNameCache(incoming))) {
    const existing = result[record.id];
    if (!existing || record.updatedAt >= existing.updatedAt) {
      result[record.id] = record;
    }
  }
  return result;
}

export function nameRecordFor(cache, id) {
  const normalized = normalizeNodeId(id);
  if (!normalized) {
    return null;
  }
  const raw = cache instanceof Map ? cache.get(normalized) : cache?.[normalized];
  return raw ? normalizeNameRecord(raw, normalized) : null;
}

export function nodeNameFor(cache, id) {
  return nameRecordFor(cache, id)?.nodeName || '';
}

export function vesselNameFor(cache, id) {
  return nameRecordFor(cache, id)?.vesselName || '';
}

export function nodeDisplayName(cache, id, fallback = '') {
  const normalized = normalizeNodeId(id);
  const name = nodeNameFor(cache, normalized);
  if (name) {
    return name;
  }
  if (normalized) {
    return `LM-${normalized}`;
  }
  return fallback || '—';
}

export function nodeWithId(cache, id) {
  const normalized = normalizeNodeId(id);
  const name = nodeNameFor(cache, normalized);
  return name ? `${name} · LM-${normalized}` : nodeDisplayName(cache, normalized);
}
