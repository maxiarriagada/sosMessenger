import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  availableZones,
  findZone,
  formatBytes,
  normalizeText,
  validateCatalog,
  zoneBounds,
} from '../lm_offline_maps.js';

const catalog = JSON.parse(readFileSync(new URL('../maps/catalog.json', import.meta.url), 'utf8'));

test('offline catalog is valid', () => {
  assert.deepEqual(validateCatalog(catalog), []);
  assert.ok(catalog.countries.length > 100);
  assert.ok(catalog.countries.every((country) => country.zones.length > 0));
});

test('available zones have complete metadata', () => {
  const zones = availableZones(catalog);
  assert.equal(zones.length, 2);

  const caba = zones.find((zone) => zone.id === 'ARG-caba-amba-z14');
  assert.ok(caba);
  assert.equal(caba.file, 'maps/argentina/caba-amba-z14.pmtiles');
  assert.equal(caba.maxZoom, 14);
  assert.equal(caba.size, 11668335);
  assert.match(caba.sha256, /^[0-9a-f]{64}$/);

  const buenosAires = zones.find((zone) => zone.id === 'ARG-buenos-aires');
  assert.ok(buenosAires);
  assert.equal(buenosAires.file, 'maps/argentina/buenos-aires-z14.pmtiles');
  assert.equal(buenosAires.maxZoom, 14);
  assert.equal(buenosAires.size, 70034534);
  assert.equal(
    buenosAires.sha256,
    '0dace50dd2ac19a91c6fe860de8038b60c50482baeb67fc6c3de1768d7f44e6d',
  );
});

test('findZone includes country data', () => {
  const zone = findZone(catalog, 'ARG-caba-amba-z14');
  assert.equal(zone.countryId, 'ARG');
  assert.equal(zone.countryName, 'Argentina');
  assert.equal(findZone(catalog, 'missing'), null);
});

test('zoneBounds converts bbox to leaflet bounds', () => {
  assert.deepEqual(zoneBounds({ bbox: [-58.75, -34.85, -58.2, -34.45] }), [
    [-34.85, -58.75],
    [-34.45, -58.2],
  ]);
  assert.equal(zoneBounds(null), null);
});

test('offline helpers normalize text and bytes', () => {
  assert.equal(normalizeText('Córdoba'), 'cordoba');
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(2048), '2.0 kB');
  assert.equal(formatBytes(11668335), '11.1 MB');
});
