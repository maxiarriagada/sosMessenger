import { distanceMeters } from './lm_geo.js';

function toNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : NaN;
}

function validLatLon(lat, lon) {
  return Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
}

function normalizePoint(lat, lon, extra = {}) {
  if (!validLatLon(lat, lon)) return null;
  const point = { lat, lon };
  if (Number.isFinite(extra.ele)) point.ele = extra.ele;
  if (typeof extra.time === 'string' && extra.time.trim()) point.time = extra.time.trim();
  return point;
}

function decodeXmlEntities(value) {
  return String(value ?? '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function getAttr(tag, name) {
  const re = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
  const m = re.exec(tag);
  return m ? decodeXmlEntities(m[1] ?? m[2] ?? '') : null;
}

function getTagText(block, name) {
  const re = new RegExp(`<\\s*(?:[\\w-]+:)?${name}\\b[^>]*>([\\s\\S]*?)<\\s*/\\s*(?:[\\w-]+:)?${name}\\s*>`, 'i');
  const m = re.exec(block);
  return m ? decodeXmlEntities(m[1]).trim() : null;
}

function parseCoordToken(token) {
  const parts = String(token).trim().split(/\s*,\s*|\s+/).filter(Boolean);
  if (parts.length < 2) return null;
  const lon = toNumber(parts[0]);
  const lat = toNumber(parts[1]);
  const ele = parts.length >= 3 ? toNumber(parts[2]) : NaN;
  return { lat, lon, ele };
}

export function parseGpx(text) {
  const xml = String(text ?? '');
  if (!/<\s*(?:[\w-]+:)?gpx\b/i.test(xml)) {
    return { format: 'gpx', points: [], name: null };
  }
  const name = getTagText(xml, 'name');
  const points = [];
  const pointBlocks = (tagName) =>
    xml.match(new RegExp(`<\\s*(?:[\\w-]+:)?${tagName}\\b(?:[^>]*\\/\\s*>|[\\s\\S]*?<\\s*\\/\\s*(?:[\\w-]+:)?${tagName}\\s*>)`, 'gi')) || [];
  const parsePtBlocks = (tagName) => {
    for (const block of pointBlocks(tagName)) {
      const tag = block.match(new RegExp(`<\\s*(?:[\\w-]+:)?${tagName}\\b[^>]*>`, 'i'))?.[0] || '';
      const lat = toNumber(getAttr(tag, 'lat'));
      const lon = toNumber(getAttr(tag, 'lon'));
      const ele = toNumber(getTagText(block, 'ele'));
      const time = getTagText(block, 'time');
      const point = normalizePoint(lat, lon, { ele, time });
      if (point) points.push(point);
    }
  };
  parsePtBlocks('trkpt');
  if (!points.length) parsePtBlocks('rtept');
  if (!points.length) parsePtBlocks('wpt');
  return { format: 'gpx', points, name };
}

export function parseKml(text) {
  const xml = String(text ?? '');
  if (!/<\s*(?:[\w-]+:)?kml\b/i.test(xml)) {
    return { format: 'kml', points: [], name: null };
  }
  const name = getTagText(xml, 'name');
  const points = [];
  const lineStrings = xml.match(/<\s*(?:[\w-]+:)?LineString\b[\s\S]*?<\s*\/\s*(?:[\w-]+:)?LineString\s*>/gi) || [];
  for (const block of lineStrings) {
    const coordsText = getTagText(block, 'coordinates');
    if (!coordsText) continue;
    const tokens = coordsText.trim().split(/\s+/).filter(Boolean);
    for (const token of tokens) {
      const c = parseCoordToken(token);
      if (!c) continue;
      const point = normalizePoint(c.lat, c.lon, { ele: c.ele });
      if (point) points.push(point);
    }
  }
  if (!points.length) {
    const pointBlocks = xml.match(/<\s*(?:[\w-]+:)?Point\b[\s\S]*?<\s*\/\s*(?:[\w-]+:)?Point\s*>/gi) || [];
    for (const block of pointBlocks) {
      const coordsText = getTagText(block, 'coordinates');
      if (!coordsText) continue;
      const c = parseCoordToken(coordsText);
      if (!c) continue;
      const point = normalizePoint(c.lat, c.lon, { ele: c.ele });
      if (point) points.push(point);
    }
  }
  const hasGxTrack = /<\s*(?:gx:)?Track\b/i.test(xml) || /<\s*gx:coord\b/i.test(xml);
  return { format: 'kml', points, name, hasGxTrack };
}

export function trackBounds(points) {
  const valid = (points || []).filter((p) => validLatLon(p?.lat, p?.lon));
  if (!valid.length) return null;
  let minLat = valid[0].lat;
  let maxLat = valid[0].lat;
  let minLon = valid[0].lon;
  let maxLon = valid[0].lon;
  for (const p of valid) {
    if (p.lat < minLat) minLat = p.lat;
    if (p.lat > maxLat) maxLat = p.lat;
    if (p.lon < minLon) minLon = p.lon;
    if (p.lon > maxLon) maxLon = p.lon;
  }
  return { minLat, minLon, maxLat, maxLon };
}

export function trackLengthMeters(points) {
  const pts = (points || []).filter((p) => validLatLon(p?.lat, p?.lon));
  let total = 0;
  for (let i = 1; i < pts.length; i += 1) {
    total += distanceMeters(pts[i - 1].lat, pts[i - 1].lon, pts[i].lat, pts[i].lon) || 0;
  }
  return total;
}

function projectToSegmentMeters(lat, lon, a, b) {
  const refLat = toNumber(lat);
  const refLon = toNumber(lon);
  const mPerLat = 111320;
  const mPerLon = 111320 * Math.cos((refLat * Math.PI) / 180);
  const ax = 0;
  const ay = 0;
  const bx = (b.lon - a.lon) * mPerLon;
  const by = (b.lat - a.lat) * mPerLat;
  const px = (refLon - a.lon) * mPerLon;
  const py = (refLat - a.lat) * mPerLat;
  const ab2 = bx * bx + by * by;
  let t = 0;
  if (ab2 > 0) t = Math.max(0, Math.min(1, (px * bx + py * by) / ab2));
  const cx = ax + bx * t;
  const cy = ay + by * t;
  const dx = px - cx;
  const dy = py - cy;
  const latProj = a.lat + (b.lat - a.lat) * t;
  const lonProj = a.lon + (b.lon - a.lon) * t;
  return { t, distance: Math.sqrt(dx * dx + dy * dy), lat: latProj, lon: lonProj };
}

export function nearestTrackPoint(points, lat, lon) {
  const pts = (points || []).filter((p) => validLatLon(p?.lat, p?.lon));
  if (!pts.length || !validLatLon(lat, lon)) return null;
  let best = null;
  for (let i = 0; i < pts.length; i += 1) {
    const d = distanceMeters(lat, lon, pts[i].lat, pts[i].lon);
    if (!Number.isFinite(d)) continue;
    if (!best || d < best.distance) {
      best = { index: i, distance: d, lat: pts[i].lat, lon: pts[i].lon, kind: 'point' };
    }
  }
  for (let i = 0; i < pts.length - 1; i += 1) {
    const proj = projectToSegmentMeters(lat, lon, pts[i], pts[i + 1]);
    if (!best || proj.distance < best.distance) {
      best = {
        index: i + (proj.t >= 1 ? 1 : 0),
        segmentIndex: i,
        distance: proj.distance,
        lat: proj.lat,
        lon: proj.lon,
        kind: 'segment',
        t: proj.t,
      };
    }
  }
  return best;
}

export function distanceToTrackMeters(points, lat, lon) {
  const nearest = nearestTrackPoint(points, lat, lon);
  return nearest ? nearest.distance : NaN;
}

export function trackProgress(points, progressIndex = 0) {
  const pts = (points || []).filter((p) => validLatLon(p?.lat, p?.lon));
  const total = trackLengthMeters(pts);
  const idx = Math.max(0, Math.min(progressIndex, Math.max(0, pts.length - 1)));
  let done = 0;
  for (let i = 1; i <= idx && i < pts.length; i += 1) {
    done += distanceMeters(pts[i - 1].lat, pts[i - 1].lon, pts[i].lat, pts[i].lon) || 0;
  }
  const remaining = Math.max(0, total - done);
  return {
    index: idx,
    totalPoints: pts.length,
    totalDistance: total,
    doneDistance: done,
    remainingDistance: remaining,
    ratio: total > 0 ? Math.min(1, Math.max(0, done / total)) : 0,
  };
}

export function nextTrackTarget(points, progressIndex = 0, lat, lon, radiusM = 25) {
  const pts = (points || []).filter((p) => validLatLon(p?.lat, p?.lon));
  if (!pts.length) return null;
  let idx = Math.max(0, Math.min(progressIndex, pts.length - 1));
  const radius = Math.max(5, Number(radiusM) || 25);
  if (validLatLon(lat, lon)) {
    while (idx < pts.length - 1) {
      const d = distanceMeters(lat, lon, pts[idx].lat, pts[idx].lon);
      if (!Number.isFinite(d) || d > radius) break;
      idx += 1;
    }
    const dLast = distanceMeters(lat, lon, pts[pts.length - 1].lat, pts[pts.length - 1].lon);
    if (Number.isFinite(dLast) && dLast <= radius) idx = pts.length - 1;
  }
  const target = pts[idx];
  const completed = idx >= pts.length - 1 && validLatLon(lat, lon)
    ? distanceMeters(lat, lon, target.lat, target.lon) <= radius
    : false;
  return { index: idx, point: target, completed };
}

export function parseTrackFile(fileName, text) {
  const nameHint = String(fileName || '').toLowerCase();
  const raw = String(text ?? '');
  const isKml = nameHint.endsWith('.kml') || /<\s*(?:[\w-]+:)?kml\b/i.test(raw);
  const isGpx = nameHint.endsWith('.gpx') || /<\s*(?:[\w-]+:)?gpx\b/i.test(raw);
  let parsed;
  if (isKml) parsed = parseKml(raw);
  else if (isGpx) parsed = parseGpx(raw);
  else {
    parsed = parseGpx(raw);
    if (!parsed.points.length) parsed = parseKml(raw);
  }
  const points = (parsed.points || []).filter((p) => validLatLon(p?.lat, p?.lon));
  const bounds = trackBounds(points);
  const lengthM = trackLengthMeters(points);
  const format = parsed.format || (isKml ? 'kml' : 'gpx');
  const name = parsed.name || String(fileName || '').replace(/\.[^.]+$/, '') || 'Track';
  return {
    name,
    format,
    points,
    bounds,
    lengthM,
    hasGxTrack: Boolean(parsed.hasGxTrack),
  };
}
