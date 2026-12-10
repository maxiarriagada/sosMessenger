const OSM_TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const OSM_ATTRIBUTION = '&copy; OpenStreetMap contributors';

const STATUS_STYLE = {
  live: { color: '#22d3ee', fillColor: '#0ea5b7' },
  stale: { color: '#f59e0b', fillColor: '#b45309' },
  nofix: { color: '#94a3b8', fillColor: '#475569' },
};

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => {
    switch (char) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      default:
        return '&#39;';
    }
  });
}

function popupHtml(position) {
  const lines = [
    `<strong>${escapeHtml(position.label)}</strong>`,
    `<span>${escapeHtml(position.fleetName)}</span>`,
    `<span>${escapeHtml(position.statusLabel)} · ${escapeHtml(position.updatedLabel)}</span>`,
  ];
  if (position.satellites !== null) {
    lines.push(`<span>Satélites: ${escapeHtml(position.satellites)}</span>`);
  }
  if (position.rssi !== null) {
    lines.push(`<span>RSSI: ${escapeHtml(position.rssi)} dBm</span>`);
  }
  return lines.join('<br>');
}

export class DashboardMap {
  constructor(elementId, { tileUrl = OSM_TILE_URL } = {}) {
    this.elementId = elementId;
    this.tileUrl = tileUrl;
    this.map = null;
    this.layer = null;
  }

  ensure() {
    if (this.map) {
      return this.map;
    }
    const L = globalThis.L;
    const element = globalThis.document?.getElementById(this.elementId);
    if (!L || !element) {
      return null;
    }
    const map = L.map(element, {
      zoomControl: true,
      attributionControl: true,
      worldCopyJump: true,
    });
    map.setView([-34.6, -58.4], 5);
    L.tileLayer(this.tileUrl, {
      maxZoom: 19,
      attribution: OSM_ATTRIBUTION,
    }).addTo(map);
    this.layer = L.layerGroup().addTo(map);
    this.map = map;
    return map;
  }

  invalidate() {
    this.map?.invalidateSize();
  }

  render(positions, { focus = false } = {}) {
    const map = this.ensure();
    if (!map) {
      return;
    }
    this.layer.clearLayers();
    const bounds = [];
    for (const position of positions) {
      if (!position.hasCoords) {
        continue;
      }
      const style = STATUS_STYLE[position.status] || STATUS_STYLE.nofix;
      const marker = globalThis.L.circleMarker(
        [position.lat, position.lon],
        {
          radius: 8,
          weight: 2,
          color: style.color,
          fillColor: style.fillColor,
          fillOpacity: 0.85,
        },
      );
      marker.bindPopup(popupHtml(position));
      marker.addTo(this.layer);
      bounds.push([position.lat, position.lon]);
    }
    if (focus && bounds.length === 1) {
      map.setView(bounds[0], 13);
    } else if (focus && bounds.length > 1) {
      map.fitBounds(globalThis.L.latLngBounds(bounds), {
        padding: [40, 40],
        maxZoom: 14,
      });
    }
  }
}
