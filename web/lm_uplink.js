import { normalizeNodeId } from './lm_groups.js';

export const LM_UPLINK_STORAGE_KEY = 'lm_uplink_v1';
export const LM_UPLINK_MAX_POSITIONS = 64;
export const LM_UPLINK_MAX_MESSAGES = 100;
export const LM_UPLINK_BATCH_MESSAGES = 50;
const LM_UPLINK_MAX_TEXT = 180;
const LM_UPLINK_MAX_NODE_NAME = 32;
const LM_UPLINK_MAX_VESSEL_NAME = 60;
const BROADCAST_ID = '*';

function toName(value, max) {
  return String(value ?? '').trim().slice(0, max);
}

function toInt(value, min, max, fallback = 0) {
  const number = Number(value);
  if (!Number.isFinite(number)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, Math.trunc(number)));
}

function toNodeId(value) {
  const raw = String(value ?? '').trim();
  if (raw === BROADCAST_ID) {
    return BROADCAST_ID;
  }
  const id = normalizeNodeId(raw);
  return /^[A-Z0-9_-]{1,16}$/.test(id) ? id : '';
}

function messageKey(message) {
  return `${message.from}:${message.bootId}:${message.msgId}`;
}

function normalizePosition(raw) {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const nodeId = toNodeId(raw.id ?? raw.nodeId);
  if (!nodeId || nodeId === BROADCAST_ID) {
    return null;
  }
  return {
    id: nodeId,
    hasFix: raw.hasFix === true || raw.hasFix === 1,
    lat: Number(raw.lat) || 0,
    lon: Number(raw.lon) || 0,
    accuracy: Math.max(0, Number(raw.accuracy) || 0),
    altitudeM: toInt(raw.altitudeM, -20000, 60000, 0),
    satellites: toInt(raw.satellites, 0, 255, 0),
    gpsSource: toInt(raw.gpsSource, 0, 255, 0),
    fixAgeMs: toInt(raw.fixAgeMs, 0, 65535, 0),
    bootId: toInt(raw.bootId, 0, 65535, 0),
    seq: toInt(raw.seq, 0, 4294967295, 0),
    rssi: toInt(raw.rssi, -128, 0, 0),
    nodeName: toName(raw.nodeName, LM_UPLINK_MAX_NODE_NAME),
    vesselName: toName(raw.vesselName, LM_UPLINK_MAX_VESSEL_NAME),
  };
}

function normalizeMessage(raw) {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const from = toNodeId(raw.from ?? raw.fromNodeId);
  const to = toNodeId(raw.to ?? raw.toNodeId);
  if (!from || from === BROADCAST_ID || !to) {
    return null;
  }
  const msgId = toInt(raw.msgId, 0, 4294967295, 0);
  const bootId = toInt(raw.fromBootId ?? raw.bootId, 0, 65535, 0);
  const text = String(raw.text ?? '').slice(0, LM_UPLINK_MAX_TEXT);
  if (!text) {
    return null;
  }
  return {
    from,
    to,
    msgId,
    bootId,
    text,
    sentAt: raw.sentAt ? String(raw.sentAt).slice(0, 40) : '',
  };
}

export class LmUplink {
  constructor(storage = globalThis.localStorage) {
    this.storage = storage || null;
    this.positions = new Map();
    this.messages = [];
    this.keys = new Set();
    this.load();
  }

  load() {
    if (!this.storage) {
      return;
    }
    let data = null;
    try {
      data = JSON.parse(this.storage.getItem(LM_UPLINK_STORAGE_KEY) || 'null');
    } catch {
      data = null;
    }
    if (!data || typeof data !== 'object') {
      return;
    }
    for (const raw of Array.isArray(data.positions) ? data.positions : []) {
      const position = normalizePosition(raw);
      if (position) {
        this.positions.set(position.id, position);
      }
    }
    for (const raw of Array.isArray(data.messages) ? data.messages : []) {
      const message = normalizeMessage(raw);
      if (message) {
        const key = messageKey(message);
        if (!this.keys.has(key)) {
          this.keys.add(key);
          this.messages.push(message);
        }
      }
    }
    this.trimMessages();
  }

  save() {
    if (!this.storage) {
      return;
    }
    try {
      this.storage.setItem(
        LM_UPLINK_STORAGE_KEY,
        JSON.stringify({
          positions: Array.from(this.positions.values()),
          messages: this.messages,
        }),
      );
    } catch {
      // ignore storage quota/availability errors
    }
  }

  trimMessages() {
    if (this.messages.length > LM_UPLINK_MAX_MESSAGES) {
      const dropped = this.messages.splice(
        0,
        this.messages.length - LM_UPLINK_MAX_MESSAGES,
      );
      for (const message of dropped) {
        this.keys.delete(messageKey(message));
      }
    }
  }

  addPosition(raw) {
    const position = normalizePosition(raw);
    if (!position) {
      return false;
    }
    this.positions.set(position.id, position);
    if (this.positions.size > LM_UPLINK_MAX_POSITIONS) {
      const oldest = this.positions.keys().next().value;
      this.positions.delete(oldest);
    }
    return true;
  }

  addStatus(status) {
    if (!status) {
      return false;
    }
    return this.addPosition({
      id: status.nodeId,
      hasFix: status.hasFix,
      lat: status.lat,
      lon: status.lon,
      accuracy: status.accuracy,
      altitudeM: status.altitudeM,
      satellites: status.satellites,
      gpsSource: status.gpsSource,
      fixAgeMs: status.fixAgeMs,
      bootId: status.bootId,
      seq: status.seq,
      nodeName: status.nodeName,
      vesselName: status.vesselName,
    });
  }

  addPeers(peers) {
    let added = 0;
    for (const peer of Array.isArray(peers) ? peers : []) {
      if (this.addPosition(peer)) {
        added += 1;
      }
    }
    return added;
  }

  addMessage(raw) {
    const message = normalizeMessage(raw);
    if (!message) {
      return false;
    }
    const key = messageKey(message);
    if (this.keys.has(key)) {
      return false;
    }
    this.keys.add(key);
    this.messages.push(message);
    this.trimMessages();
    return true;
  }

  get pendingPositions() {
    return this.positions.size;
  }

  get pendingMessages() {
    return this.messages.length;
  }

  get pending() {
    return this.positions.size + this.messages.length;
  }

  async flush(api) {
    if (!api) {
      return { flushed: false, positions: 0, messages: 0 };
    }
    const positions = Array.from(this.positions.values());
    const messages = this.messages.slice(0, LM_UPLINK_BATCH_MESSAGES);
    if (positions.length === 0 && messages.length === 0) {
      return { flushed: false, positions: 0, messages: 0 };
    }
    const result = await api.telemetry({ positions, messages });
    this.positions.clear();
    for (const message of messages) {
      this.keys.delete(messageKey(message));
    }
    this.messages = this.messages.slice(messages.length);
    this.save();
    return {
      flushed: true,
      positions: positions.length,
      messages: messages.length,
      result,
    };
  }
}
