import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LmUplink,
  LM_UPLINK_MAX_MESSAGES,
  LM_UPLINK_STORAGE_KEY,
} from '../lm_uplink.js';

function installStorage() {
  const data = new Map();
  globalThis.localStorage = {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: (key) => data.delete(key),
    clear: () => data.clear(),
  };
  return data;
}

function status(nodeId, seq) {
  return {
    nodeId,
    hasFix: true,
    lat: -34.6,
    lon: -58.4,
    accuracy: 5,
    altitudeM: 12,
    satellites: 9,
    gpsSource: 2,
    fixAgeMs: 1000,
    bootId: 3,
    seq,
  };
}

function message(from, msgId, extra = {}) {
  return {
    from,
    to: '*',
    msgId,
    fromBootId: 7,
    text: `hola ${msgId}`,
    sentAt: 1700000000,
    ...extra,
  };
}

test('adds status and peers deduped by node id', () => {
  installStorage();
  const uplink = new LmUplink();
  assert.equal(uplink.addStatus(status('aaaa', 1)), true);
  assert.equal(uplink.addPeers([status('bbbb', 2), status('aaaa', 5)]), 2);
  assert.equal(uplink.pendingPositions, 2);
  assert.equal(uplink.positions.get('AAAA').seq, 5);
  assert.equal(uplink.addPosition({ id: 'no válido', lat: 1, lon: 2 }), false);
});

test('dedupes messages by from:bootId:msgId', () => {
  installStorage();
  const uplink = new LmUplink();
  assert.equal(uplink.addMessage(message('aaaa', 10)), true);
  assert.equal(uplink.addMessage(message('aaaa', 10)), false);
  assert.equal(uplink.addMessage(message('aaaa', 11)), true);
  assert.equal(uplink.pendingMessages, 2);
  assert.equal(uplink.addMessage(message('aaaa', 12, { text: '' })), false);
});

test('flush sends batch and clears queue on success', async () => {
  installStorage();
  const uplink = new LmUplink();
  uplink.addStatus(status('aaaa', 1));
  uplink.addMessage(message('aaaa', 10));
  let received = null;
  const api = {
    telemetry: async (payload) => {
      received = payload;
      return { positions: payload.positions.length };
    },
  };
  const result = await uplink.flush(api);
  assert.equal(result.flushed, true);
  assert.equal(result.positions, 1);
  assert.equal(result.messages, 1);
  assert.equal(received.positions[0].id, 'AAAA');
  assert.equal(received.messages[0].from, 'AAAA');
  assert.equal(uplink.pending, 0);
});

test('flush keeps queue when request fails', async () => {
  installStorage();
  const uplink = new LmUplink();
  uplink.addStatus(status('aaaa', 1));
  const api = {
    telemetry: async () => {
      throw new Error('offline');
    },
  };
  await assert.rejects(() => uplink.flush(api));
  assert.equal(uplink.pendingPositions, 1);
});

test('persists queue and reloads from storage', async () => {
  const data = installStorage();
  const first = new LmUplink();
  first.addStatus(status('aaaa', 1));
  first.addMessage(message('bbbb', 20));
  first.save();
  assert.ok(data.get(LM_UPLINK_STORAGE_KEY));

  const second = new LmUplink();
  assert.equal(second.pendingPositions, 1);
  assert.equal(second.pendingMessages, 1);
  assert.equal(second.messages[0].from, 'BBBB');
});

test('trims oldest messages beyond max', () => {
  installStorage();
  const uplink = new LmUplink();
  for (let index = 0; index < LM_UPLINK_MAX_MESSAGES + 5; index += 1) {
    uplink.addMessage(message('aaaa', index));
  }
  assert.equal(uplink.pendingMessages, LM_UPLINK_MAX_MESSAGES);
  assert.equal(uplink.keys.has(`AAAA:7:0`), false);
});

test('keeps node and vessel names on positions', () => {
  installStorage();
  const uplink = new LmUplink();
  uplink.addPosition({
    id: 'aaaa',
    lat: 1,
    lon: 2,
    nodeName: '  Muelle  ',
    vesselName: 'Guardia',
  });
  const position = uplink.positions.get('AAAA');
  assert.equal(position.nodeName, 'Muelle');
  assert.equal(position.vesselName, 'Guardia');

  uplink.addStatus({
    ...status('bbbb', 1),
    nodeName: 'Nodo',
    vesselName: 'Buque',
  });
  assert.equal(uplink.positions.get('BBBB').nodeName, 'Nodo');
  assert.equal(uplink.positions.get('BBBB').vesselName, 'Buque');
});
