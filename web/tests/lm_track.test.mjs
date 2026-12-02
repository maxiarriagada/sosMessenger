import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseGpx,
  parseKml,
  parseTrackFile,
  trackBounds,
  trackLengthMeters,
  nearestTrackPoint,
  distanceToTrackMeters,
  trackProgress,
  nextTrackTarget,
} from '../lm_track.js';

const closeTo = (actual, expected, tolerance = 0.01) => {
  assert.ok(Math.abs(actual - expected) <= tolerance, `expected ${actual} to be within ${tolerance} of ${expected}`);
};

const gpxSample = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="test">
  <trk><name>Ruta GPX</name><trkseg>
    <trkpt lat="-34.60370" lon="-58.38160"><ele>10</ele></trkpt>
    <trkpt lat="-34.60370" lon="-58.38060"><ele>11</ele></trkpt>
    <trkpt lat="-34.60370" lon="-58.37960"><ele>12</ele></trkpt>
  </trkseg></trk>
</gpx>`;

const kmlSample = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document><name>Ruta KML</name>
    <Placemark><LineString><coordinates>
      -58.38160,-34.60370,10
      -58.38060,-34.60370,11
      -58.37960,-34.60370,12
    </coordinates></LineString></Placemark>
  </Document>
</kml>`;

test('parseGpx extracts track points', () => {
  const track = parseGpx(gpxSample);
  assert.equal(track.format, 'gpx');
  assert.equal(track.name, 'Ruta GPX');
  assert.equal(track.points.length, 3);
  closeTo(track.points[0].lat, -34.6037, 0.00001);
  closeTo(track.points[0].lon, -58.3816, 0.00001);
  assert.equal(track.points[0].ele, 10);
});

test('parseKml extracts LineString coordinates in lon,lat order', () => {
  const track = parseKml(kmlSample);
  assert.equal(track.format, 'kml');
  assert.equal(track.name, 'Ruta KML');
  assert.equal(track.points.length, 3);
  closeTo(track.points[1].lat, -34.6037, 0.00001);
  closeTo(track.points[1].lon, -58.3806, 0.00001);
  assert.equal(track.points[2].ele, 12);
});

test('parseTrackFile detects format and computes bounds/length', () => {
  const gpx = parseTrackFile('viaje.gpx', gpxSample);
  assert.equal(gpx.format, 'gpx');
  assert.equal(gpx.points.length, 3);
  assert.ok(gpx.lengthM > 150);
  assert.ok(gpx.bounds.minLon < gpx.bounds.maxLon);

  const kml = parseTrackFile('viaje.kml', kmlSample);
  assert.equal(kml.format, 'kml');
  assert.equal(kml.points.length, 3);
  closeTo(kml.lengthM, gpx.lengthM, 0.5);
});

test('track geometry helpers compute nearest and progress', () => {
  const { points } = parseGpx(gpxSample);
  const length = trackLengthMeters(points);
  assert.ok(length > 0);
  const nearest = nearestTrackPoint(points, -34.6038, -58.3806);
  assert.ok(nearest.distance < 30);
  const off = distanceToTrackMeters(points, -34.61, -58.38);
  assert.ok(off > 100);
  const progress = trackProgress(points, 1);
  assert.equal(progress.index, 1);
  assert.ok(progress.doneDistance > 0);
  assert.ok(progress.remainingDistance > 0);
});

test('nextTrackTarget advances by arrival radius', () => {
  const { points } = parseGpx(gpxSample);
  const next0 = nextTrackTarget(points, 0, -34.6037, -58.3816, 30);
  assert.equal(next0.index, 1);
  const next1 = nextTrackTarget(points, 1, -34.6037, -58.37960, 30);
  assert.equal(next1.index, 2);
  assert.equal(next1.completed, true);
  const noAdvance = nextTrackTarget(points, 0, -34.6037, -58.3810, 30);
  assert.equal(noAdvance.index, 0);
});
