import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DASHBOARD_STALE_MS,
  mergeMonitor,
  relativeTime,
  statusLabel,
} from '../lm_dashboard_store.js';

const NOW = Date.parse('2026-01-01T12:00:00.000Z');

function iso(offsetMs) {
  return new Date(NOW + offsetMs).toISOString();
}

test('relativeTime boundaries', () => {
  assert.equal(relativeTime(NOW - 2000, NOW), 'ahora');
  assert.equal(relativeTime(NOW - 30000, NOW), 'hace 30 s');
  assert.equal(relativeTime(NOW - 5 * 60000, NOW), 'hace 5 min');
  assert.equal(relativeTime(NOW - 2 * 3600000, NOW), 'hace 2 h');
  assert.equal(relativeTime(NOW - 3 * 86400000, NOW), 'hace 3 d');
  assert.equal(relativeTime('', NOW), '');
  assert.equal(relativeTime('no-fecha', NOW), '');
});

test('statusLabel', () => {
  assert.equal(statusLabel('live'), 'En vivo');
  assert.equal(statusLabel('stale'), 'Sin datos');
  assert.equal(statusLabel('nofix'), 'Sin GPS');
  assert.equal(statusLabel(''), '');
});

test('mergeMonitor normaliza flotas, nombres y staleness', () => {
  const snapshot = {
    generatedAt: iso(-2000),
    fleets: [
      { id: 'north', name: 'Norte' },
      { id: 'south', name: 'Sur' },
    ],
    positions: [
      {
        id: 'B',
        fleetId: 'south',
        hasFix: true,
        lat: -34,
        lon: -58,
        vesselName: 'Buque B',
        updatedAt: iso(-DASHBOARD_STALE_MS - 1000),
      },
      {
        id: 'A',
        fleetId: 'north',
        hasFix: true,
        lat: -33,
        lon: -59,
        nodeName: 'Nodo A',
        updatedAt: iso(-1000),
      },
      {
        id: 'C',
        fleetId: 'north',
        hasFix: false,
        updatedAt: iso(-1000),
      },
      {
        id: 'D',
        fleetId: 'north',
        hasFix: true,
        lat: 999,
        lon: 0,
        updatedAt: iso(-1000),
      },
    ],
    nodes: [
      { id: 'A', fleetId: 'north', status: 'approved', lastSeenAt: iso(-1000) },
      { id: 'E', fleetId: 'north', status: 'pending', lastSeenAt: iso(-1000) },
    ],
    messages: [
      {
        fleetId: 'north',
        from: 'A',
        to: '*',
        text: 'viejo',
        msgId: 1,
        bootId: 2,
        receivedAt: iso(-60000),
      },
      {
        fleetId: 'north',
        from: 'A',
        to: '*',
        text: 'nuevo',
        msgId: 2,
        bootId: 2,
        receivedAt: iso(-1000),
      },
    ],
  };

  const view = mergeMonitor(snapshot, { now: NOW });
  assert.deepEqual(
    view.fleets.map((fleet) => fleet.name),
    ['Norte', 'Sur'],
  );
  assert.equal(view.positions.length, 4);

  const north = view.positions.filter((row) => row.fleetId === 'north');
  const a = north.find((row) => row.id === 'A');
  assert.equal(a.label, 'Nodo A');
  assert.equal(a.fleetName, 'Norte');
  assert.equal(a.status, 'live');
  assert.equal(a.hasCoords, true);

  const b = view.positions.find((row) => row.id === 'B');
  assert.equal(b.label, 'Buque B');
  assert.equal(b.status, 'stale');
  assert.equal(b.statusLabel, 'Sin datos');

  const c = view.positions.find((row) => row.id === 'C');
  assert.equal(c.status, 'nofix');
  assert.equal(c.hasCoords, false);

  const d = view.positions.find((row) => row.id === 'D');
  assert.equal(d.hasFix, true);
  assert.equal(d.hasCoords, false);

  assert.deepEqual(view.summary, {
    fleets: 2,
    positions: 4,
    live: 2,
    stale: 1,
    nofix: 1,
    nodes: 2,
    pendingNodes: 1,
    messages: 2,
    generatedAt: iso(-2000),
  });

  assert.equal(view.messages[0].text, 'nuevo');
  assert.equal(view.messages[1].text, 'viejo');
});

test('mergeMonitor tolera payloads vacíos o inválidos', () => {
  const view = mergeMonitor(null, { now: NOW });
  assert.deepEqual(view.positions, []);
  assert.deepEqual(view.nodes, []);
  assert.deepEqual(view.messages, []);
  assert.deepEqual(view.fleets, []);
  assert.equal(view.summary.positions, 0);
});

test('usa el ID como label si no hay nombres', () => {
  const view = mergeMonitor(
    {
      fleets: [{ id: 'x', name: '' }],
      positions: [{ id: 'N1', fleetId: 'x', hasFix: true, lat: 1, lon: 2 }],
    },
    { now: NOW },
  );
  assert.equal(view.positions[0].label, 'N1');
  assert.equal(view.positions[0].fleetName, 'x');
});
