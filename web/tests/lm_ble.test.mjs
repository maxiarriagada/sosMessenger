import test from 'node:test';
import assert from 'node:assert/strict';
import { LmBle, LM_BLE_UUIDS } from '../lm_ble.js';
import {
  LM_BLE_CLOUD_FLAG_API_CONFIGURED,
  LM_BLE_CLOUD_FLAG_WIFI_CONFIGURED,
  LM_BLE_CLOUD_FLAG_WIFI_CONNECTED,
  LM_BLE_MAGIC,
  LM_BLE_TYPE_CLOUD_STATUS,
  LM_BLE_TYPE_NAME,
  LM_BLE_TYPE_STATUS,
  LM_BLE_TYPE_TEXT_ACK,
  LM_BLE_VERSION,
  LM_CLOUD_CONFIG_CHUNK_BYTES,
  LM_CLOUD_STATUS_PACKET_BYTES,
  LM_NAME_PACKET_BYTES,
  LM_PEER_SNAPSHOT_HEADER_BYTES,
  LM_RADIO_MAGIC,
  LM_RADIO_TYPE_PEER_SNAPSHOT,
  LM_RADIO_VERSION,
  decodeGpsPacket,
  decodeText,
  encodeGpsPacket,
  encodeNameConfigPacket,
  encodeTextPacket,
} from '../lm_packets.js';

const encoder = new TextEncoder();

function writeFixed(view, offset, length, value) {
  const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  const encoded = encoder.encode(value);
  bytes.fill(0, offset, offset + length);
  bytes.set(encoded.subarray(0, Math.min(encoded.length, length)), offset);
}

function statusBytes(overrides = {}) {
  const bytes = new Uint8Array(56);
  const view = new DataView(bytes.buffer);
  view.setUint16(0, LM_BLE_MAGIC, true);
  view.setUint8(2, LM_BLE_VERSION);
  view.setUint8(3, LM_BLE_TYPE_STATUS);
  writeFixed(view, 4, 17, overrides.nodeId ?? '5494');
  view.setUint8(21, overrides.hasFix ?? 1);
  view.setUint8(22, overrides.gpsSource ?? 2);
  view.setUint8(23, overrides.satellites ?? 8);
  view.setUint8(24, overrides.peerCount ?? 0);
  view.setFloat32(28, overrides.lat ?? 4.6, true);
  view.setFloat32(32, overrides.lon ?? -74.1, true);
  view.setFloat32(36, overrides.accuracy ?? 10, true);
  view.setInt32(40, overrides.altitudeM ?? 2600, true);
  view.setUint16(44, overrides.fixAgeMs ?? 1000, true);
  view.setUint16(46, overrides.bootId ?? 25701, true);
  view.setUint32(48, overrides.uptimeS ?? 60, true);
  view.setUint32(52, overrides.seq ?? 7, true);
  return bytes;
}

function peerBytes() {
  const bytes = new Uint8Array(LM_PEER_SNAPSHOT_HEADER_BYTES + 56);
  const view = new DataView(bytes.buffer);
  view.setUint16(0, LM_RADIO_MAGIC, true);
  view.setUint8(2, LM_RADIO_VERSION);
  view.setUint8(3, LM_RADIO_TYPE_PEER_SNAPSHOT);
  view.setUint8(4, 1);
  view.setUint32(8, 300, true);
  const offset = LM_PEER_SNAPSHOT_HEADER_BYTES;
  writeFixed(view, offset, 17, 'A608');
  view.setUint8(offset + 17, 1);
  view.setUint8(offset + 18, 6);
  view.setUint8(offset + 19, 1);
  view.setFloat32(offset + 24, 4.61, true);
  view.setFloat32(offset + 28, -74.11, true);
  view.setFloat32(offset + 32, 12, true);
  view.setInt32(offset + 36, 2550, true);
  view.setUint32(offset + 40, 1200, true);
  view.setUint32(offset + 44, 9, true);
  view.setUint16(offset + 48, 25701, true);
  view.setUint16(offset + 50, 2000, true);
  view.setUint16(offset + 52, 12, true);
  view.setInt8(offset + 54, -67);
  return bytes;
}

function nameBytes() {
  const bytes = new Uint8Array(LM_NAME_PACKET_BYTES);
  const view = new DataView(bytes.buffer);
  view.setUint16(0, LM_BLE_MAGIC, true);
  view.setUint8(2, LM_BLE_VERSION);
  view.setUint8(3, LM_BLE_TYPE_NAME);
  writeFixed(view, 4, 17, 'A608');
  writeFixed(view, 21, 33, 'Guardia Norte');
  writeFixed(view, 54, 61, 'Albatros');
  return bytes;
}

function cloudStatusBytes(overrides = {}) {
  const bytes = new Uint8Array(LM_CLOUD_STATUS_PACKET_BYTES);
  const view = new DataView(bytes.buffer);
  view.setUint16(0, LM_BLE_MAGIC, true);
  view.setUint8(2, LM_BLE_VERSION);
  view.setUint8(3, LM_BLE_TYPE_CLOUD_STATUS);
  writeFixed(view, 4, 17, overrides.nodeId ?? '5494');
  view.setUint8(
    21,
    overrides.flags ??
      (LM_BLE_CLOUD_FLAG_WIFI_CONFIGURED | LM_BLE_CLOUD_FLAG_API_CONFIGURED),
  );
  view.setUint8(22, overrides.wifiState ?? 1);
  view.setUint8(23, overrides.cloudState ?? 1);
  view.setUint8(24, overrides.nodeStatus ?? 0);
  view.setUint8(25, overrides.nodeRole ?? 0);
  view.setUint8(26, overrides.invitations ?? 0);
  view.setUint8(27, overrides.groups ?? 0);
  view.setUint32(32, overrides.revision ?? 0, true);
  view.setUint32(36, overrides.lastSyncAgeS ?? 0, true);
  writeFixed(view, 40, 48, overrides.error ?? '');
  return bytes;
}

function ackBytes(msgId = 123) {
  const bytes = new Uint8Array(48);
  const view = new DataView(bytes.buffer);
  view.setUint16(0, LM_BLE_MAGIC, true);
  view.setUint8(2, LM_BLE_VERSION);
  view.setUint8(3, LM_BLE_TYPE_TEXT_ACK);
  view.setUint32(4, msgId, true);
  writeFixed(view, 8, 17, '5494');
  writeFixed(view, 25, 17, 'A608');
  view.setUint16(42, 25701, true);
  view.setUint8(44, 0);
  return bytes;
}

class FakeCharacteristic extends EventTarget {
  constructor(properties = { write: true, writeWithoutResponse: true }) {
    super();
    this.properties = properties;
    this.value = null;
    this.writes = [];
    this.notifying = false;
  }

  async startNotifications() {
    this.notifying = true;
    return this;
  }

  async readValue() {
    return this.value;
  }

  async writeValueWithoutResponse(bytes) {
    this.writes.push({ mode: 'without', bytes: new Uint8Array(bytes) });
  }

  async writeValueWithResponse(bytes) {
    this.writes.push({ mode: 'with', bytes: new Uint8Array(bytes) });
  }

  notify(bytes) {
    this.value = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.dispatchEvent(new Event('characteristicvaluechanged'));
  }
}

function makeDevice() {
  const chars = {
    [LM_BLE_UUIDS.gpsRx]: new FakeCharacteristic(),
    [LM_BLE_UUIDS.peerTx]: new FakeCharacteristic(),
    [LM_BLE_UUIDS.status]: new FakeCharacteristic(),
    [LM_BLE_UUIDS.textRx]: new FakeCharacteristic(),
    [LM_BLE_UUIDS.textTx]: new FakeCharacteristic(),
    [LM_BLE_UUIDS.nameRx]: new FakeCharacteristic(),
    [LM_BLE_UUIDS.nameTx]: new FakeCharacteristic(),
    [LM_BLE_UUIDS.cloudConfigRx]: new FakeCharacteristic({ write: true }),
    [LM_BLE_UUIDS.cloudStatus]: new FakeCharacteristic(),
  };
  chars[LM_BLE_UUIDS.status].value = new DataView(statusBytes().buffer);
  chars[LM_BLE_UUIDS.cloudStatus].value = new DataView(
    cloudStatusBytes().buffer,
  );
  const service = {
    async getCharacteristic(uuid) {
      if (!chars[uuid]) {
        throw new Error(`missing characteristic ${uuid}`);
      }
      return chars[uuid];
    },
  };
  const device = new EventTarget();
  device.name = 'LM-5494';
  device.id = 'fake-device';
  device.gatt = {
    connected: false,
    async connect() {
      this.connected = true;
      return {
        async getPrimaryService() {
          return service;
        },
      };
    },
    disconnect() {
      this.connected = false;
      device.dispatchEvent(new Event('gattserverdisconnected'));
    },
  };
  return { device, chars };
}

test('BLE service connects, parses notifications and writes packets', async () => {
  const ble = new LmBle();
  const { device, chars } = makeDevice();
  const texts = [];
  const acks = [];
  ble.addEventListener('text', (event) => texts.push(event.detail));
  ble.addEventListener('ack', (event) => acks.push(event.detail));

  await ble.connectDevice(device);
  assert.equal(ble.connected, true);
  assert.equal(ble.status.nodeId, '5494');
  assert.equal(ble.status.bootId, 25701);
  assert.equal(chars[LM_BLE_UUIDS.status].notifying, true);
  assert.equal(chars[LM_BLE_UUIDS.peerTx].notifying, true);
  assert.equal(chars[LM_BLE_UUIDS.textTx].notifying, true);
  assert.equal(chars[LM_BLE_UUIDS.nameTx].notifying, true);
  assert.equal(ble.nameReady, true);

  chars[LM_BLE_UUIDS.status].notify(statusBytes({ nodeId: 'A608', hasFix: 0, seq: 8 }));
  assert.equal(ble.status.nodeId, 'A608');
  assert.equal(ble.status.hasFix, false);
  assert.equal(ble.status.seq, 8);

  chars[LM_BLE_UUIDS.peerTx].notify(peerBytes());
  assert.equal(ble.peers.length, 1);
  assert.equal(ble.peers[0].id, 'A608');
  assert.equal(ble.hubUptimeS, 300);

  const textPacket = {
    msgId: 55,
    sentAt: 1700000000,
    from: '5494',
    to: '*',
    fromBootId: 25701,
    ttl: 2,
    flags: 1,
    text: 'hola',
  };
  chars[LM_BLE_UUIDS.textTx].notify(encodeTextPacket(textPacket));
  assert.equal(texts.length, 1);
  assert.equal(texts[0].msgId, 55);
  assert.equal(texts[0].text, 'hola');

  chars[LM_BLE_UUIDS.textTx].notify(ackBytes(55));
  assert.equal(acks.length, 1);
  assert.equal(acks[0].msgId, 55);
  assert.equal(acks[0].isError, false);

  chars[LM_BLE_UUIDS.nameTx].notify(nameBytes());
  assert.equal(ble.getName('A608').nodeName, 'Guardia Norte');
  assert.equal(ble.nameFor('A608'), 'Guardia Norte');
  assert.equal(ble.snapshot().names.length, 1);
  const nameUpdatedAt = ble.getName('A608').updatedAt;
  chars[LM_BLE_UUIDS.nameTx].notify(nameBytes());
  assert.equal(ble.getName('A608').updatedAt, nameUpdatedAt);

  const gps = encodeGpsPacket({
    seq: 12,
    lat: 4.6,
    lon: -74.1,
    accuracy: 9,
    altitudeM: 2500,
    fixAgeMs: 500,
    satellites: 0,
    valid: true,
  });
  assert.equal(await ble.writeGps(gps), true);
  assert.equal(chars[LM_BLE_UUIDS.gpsRx].writes.length, 1);
  assert.equal(chars[LM_BLE_UUIDS.gpsRx].writes[0].mode, 'without');
  assert.equal(decodeGpsPacket(chars[LM_BLE_UUIDS.gpsRx].writes[0].bytes).seq, 12);

  const outgoing = encodeTextPacket({ ...textPacket, msgId: 56, text: 'adios' });
  assert.equal(await ble.sendText(outgoing), true);
  assert.equal(chars[LM_BLE_UUIDS.textRx].writes.length, 1);
  assert.equal(chars[LM_BLE_UUIDS.textRx].writes[0].mode, 'with');
  assert.equal(decodeText(chars[LM_BLE_UUIDS.textRx].writes[0].bytes).text, 'adios');

  const names = encodeNameConfigPacket({ nodeName: 'Nodo', vesselName: 'Barco' });
  assert.equal(await ble.writeNames(names), true);
  assert.equal(chars[LM_BLE_UUIDS.nameRx].writes.length, 1);
  assert.equal(chars[LM_BLE_UUIDS.nameRx].writes[0].mode, 'with');

  assert.equal(ble.cloudReady, true);
  assert.equal(ble.cloudStatusReady, true);
  assert.equal(ble.cloudStatus.nodeId, '5494');
  assert.equal(chars[LM_BLE_UUIDS.cloudStatus].notifying, true);
  chars[LM_BLE_UUIDS.cloudStatus].notify(
    cloudStatusBytes({
      nodeId: 'A608',
      flags:
        LM_BLE_CLOUD_FLAG_WIFI_CONFIGURED |
        LM_BLE_CLOUD_FLAG_API_CONFIGURED |
        LM_BLE_CLOUD_FLAG_WIFI_CONNECTED,
      wifiState: 2,
      cloudState: 3,
      nodeStatus: 2,
      revision: 9,
      groups: 2,
    }),
  );
  assert.equal(ble.cloudStatus.nodeId, 'A608');
  assert.equal(ble.cloudStatus.wifiConnected, true);
  assert.equal(ble.cloudStatus.cloudState, 3);
  assert.equal(ble.cloudStatus.revision, 9);
  assert.equal(ble.cloudStatus.groups, 2);

  const cloudConfig = {
    wifiSsid: 'Red',
    wifiPass: 'clave',
    url: 'https://flota.example.com',
    fleetCode: 'FLT',
    enrollSecret: 'secreto',
  };
  assert.equal(await ble.writeCloudConfig(cloudConfig, 7), true);
  const cloudWrites = chars[LM_BLE_UUIDS.cloudConfigRx].writes;
  assert.ok(cloudWrites.length >= 1);
  assert.equal(cloudWrites.every((entry) => entry.mode === 'with'), true);
  const total = new DataView(
    cloudWrites[0].bytes.buffer,
    cloudWrites[0].bytes.byteOffset,
    cloudWrites[0].bytes.byteLength,
  ).getUint16(8, true);
  const merged = new Uint8Array(total);
  for (const entry of cloudWrites) {
    const view = new DataView(
      entry.bytes.buffer,
      entry.bytes.byteOffset,
      entry.bytes.byteLength,
    );
    const index = view.getUint8(6);
    const offset = index * LM_CLOUD_CONFIG_CHUNK_BYTES;
    const size = Math.min(LM_CLOUD_CONFIG_CHUNK_BYTES, total - offset);
    merged.set(entry.bytes.subarray(10, 10 + size), offset);
  }
  assert.deepEqual(JSON.parse(new TextDecoder().decode(merged)), cloudConfig);

  await ble.disconnect();
  assert.equal(ble.connected, false);
  assert.equal(ble.status, null);
  assert.equal(ble.cloudStatus, null);
  assert.equal(ble.peers.length, 0);
  assert.equal(ble.names.size, 0);
});

test('name characteristics are optional for older firmware', async () => {
  const ble = new LmBle();
  const { device, chars } = makeDevice();
  delete chars[LM_BLE_UUIDS.nameRx];
  delete chars[LM_BLE_UUIDS.nameTx];
  delete chars[LM_BLE_UUIDS.cloudConfigRx];
  delete chars[LM_BLE_UUIDS.cloudStatus];
  await ble.connectDevice(device);
  assert.equal(ble.connected, true);
  assert.equal(ble.nameReady, false);
  assert.equal(ble.cloudReady, false);
  assert.equal(ble.cloudStatusReady, false);
  assert.equal(await ble.writeNames(new Uint8Array(98)), false);
  assert.equal(await ble.writeCloudConfig({ clear: true }), false);
  await ble.disconnect();
});

test('text write falls back to without response', async () => {
  const ble = new LmBle();
  const { device, chars } = makeDevice();
  await ble.connectDevice(device);
  const characteristic = chars[LM_BLE_UUIDS.textRx];
  characteristic.writeValueWithResponse = async () => {
    throw new Error('long write failed');
  };
  const ok = await ble.sendText(
    encodeTextPacket({
      msgId: 77,
      sentAt: 1,
      from: '5494',
      to: '*',
      fromBootId: 25701,
      ttl: 0,
      flags: 1,
      text: 'fallback',
    }),
  );
  assert.equal(ok, true);
  assert.equal(characteristic.writes.length, 1);
  assert.equal(characteristic.writes[0].mode, 'without');
  await ble.disconnect();
});
