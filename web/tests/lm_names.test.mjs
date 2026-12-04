import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mergeNameCache,
  nameRecordFor,
  nodeDisplayName,
  nodeNameFor,
  nodeWithId,
  normalizeNameCache,
  normalizeNameRecord,
  normalizeNodeName,
  normalizeVesselName,
  vesselNameFor,
} from '../lm_names.js';
import { utf8Length } from '../lm_packets.js';

test('name records normalize ids and UTF-8 limits', () => {
  assert.equal(normalizeNodeName('  Guardia   Norte  '), 'Guardia Norte');
  assert.equal(utf8Length(normalizeNodeName('Á'.repeat(20))), 32);
  assert.equal(utf8Length(normalizeVesselName('Mar'.repeat(30))), 60);
  const record = normalizeNameRecord({
    id: 'lm-a608',
    nodeName: '  Base  ',
    vesselName: ' Albatros ',
    updatedAt: '123',
  });
  assert.deepEqual(record, {
    id: 'A608',
    nodeName: 'Base',
    vesselName: 'Albatros',
    updatedAt: 123,
  });
  assert.equal(normalizeNameRecord({ nodeName: 'sin id' }), null);
});

test('name cache merges newest records', () => {
  const cache = normalizeNameCache({
    A608: { id: 'A608', nodeName: 'Viejo', updatedAt: 10 },
    B123: { id: 'B123', nodeName: 'Base', updatedAt: 5 },
  });
  const merged = mergeNameCache(cache, [
    { id: 'A608', nodeName: 'Nuevo', updatedAt: 20 },
    { id: 'C456', nodeName: 'Norte', updatedAt: 1 },
  ]);
  assert.equal(merged.A608.nodeName, 'Nuevo');
  assert.equal(merged.B123.nodeName, 'Base');
  assert.equal(merged.C456.nodeName, 'Norte');
  assert.equal(nameRecordFor(merged, 'lm-c456').nodeName, 'Norte');
});

test('display helpers prefer configured names and fall back to LM id', () => {
  const cache = normalizeNameCache({
    A608: { id: 'A608', nodeName: 'Guardia', vesselName: 'Albatros', updatedAt: 1 },
  });
  assert.equal(nodeDisplayName(cache, 'A608'), 'Guardia');
  assert.equal(nodeWithId(cache, 'A608'), 'Guardia · LM-A608');
  assert.equal(nodeNameFor(cache, 'A608'), 'Guardia');
  assert.equal(vesselNameFor(cache, 'A608'), 'Albatros');
  assert.equal(nodeDisplayName(cache, 'B123'), 'LM-B123');
  assert.equal(nodeDisplayName(cache, ''), '—');
});
