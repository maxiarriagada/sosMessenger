import { LmBle } from './lm_ble.js';
import { LM_CHAT_STATUS, LmChatStore } from './lm_chat_store.js';
import {
  bearingDegrees,
  formatDistance,
  formatHeading,
  formatMeters,
  formatRelative,
  formatSosCancelText,
  formatTrackText,
  normalizeHeading,
  parseSosCancelText,
  parseSosText,
  parseTrackText,
  relativeBearing,
  routeInfo,
} from './lm_geo.js';
import {
  parseTrackFile,
  distanceToTrackMeters,
  nextTrackTarget,
  trackProgress,
} from './lm_track.js';
import { putTrack, getTrack, deleteTrack } from './lm_track_store.js';
import {
  LEGACY_NODE_GROUPS_KEY,
  LEGACY_SHOW_ALL_KEY,
  MAX_GROUP_MEMBERS,
  MEMBER_ACCEPTED,
  MEMBER_REJECTED,
  NODE_GROUPS_KEY,
  NODE_VIEW_KEY,
  canEditGroup,
  canInviteToGroup,
  createGroup,
  filterPeersByView,
  findGroup,
  formatGroupView,
  groupMemberStatus,
  isGroupDraftDirty,
  migrateLegacyView,
  normalizeGroups,
  normalizeNodeId,
  normalizeView,
  parseView,
  removeGroup,
  updateGroup,
  viewLabel,
  viewOptions,
} from './lm_groups.js';
import {
  LmApi,
  clearApiSession,
  loadApiConfig,
  loadApiSession,
  normalizeApiUrl,
  saveApiConfig,
  saveApiSession,
} from './lm_api.js';
import { LmUplink } from './lm_uplink.js';
import {
  loadQueue,
  mergeSnapshot,
  queueGroupDelete,
  queueGroupInvite,
  queueGroupRespond,
  queueGroupUpsert,
  removeAppliedOps,
  saveQueue,
} from './lm_group_sync.js';
import {
  LM_TEXT_FLAG_BROADCAST,
  encodeGpsPacket,
  encodeNameConfigPacket,
  encodeTextPacket,
  nowSeconds,
  randomMsgId,
  sourceName,
  utf8Length,
} from './lm_packets.js';
import {
  NODE_NAMES_KEY,
  NODE_NAMES_PENDING_KEY,
  OWN_NODE_NAME_KEY,
  mergeNameCache,
  nodeDisplayName,
  nodeNameFor,
  nodeWithId,
  normalizeNameCache,
  normalizeNodeName,
  normalizeVesselName,
  vesselNameFor,
} from './lm_names.js';
import {
  ACTIVE_REGION_KEY,
  OFFLINE_MODE_KEY,
  availableZones,
  deleteRegion,
  downloadRegion,
  findZone,
  formatBytes,
  getRegion,
  listRegions,
  loadCatalog,
  normalizeText,
  zoneBounds,
} from './lm_offline_maps.js';

const $ = (id) => document.getElementById(id);

function loadSeenSos() {
  try {
    const decoded = JSON.parse(localStorage.getItem(SOS_SEEN_KEY) || '[]');
    return new Set(Array.isArray(decoded) ? decoded.filter((key) => typeof key === 'string') : []);
  } catch (_) {
    return new Set();
  }
}

function persistSeenSos() {
  try {
    localStorage.setItem(SOS_SEEN_KEY, JSON.stringify([...state.seenSosKeys]));
  } catch (_) {}
}

function loadSosCancelled() {
  try {
    const decoded = JSON.parse(localStorage.getItem(SOS_CANCELLED_KEY) || '[]');
    if (!Array.isArray(decoded)) {
      return new Set();
    }
    return new Set(
      decoded.map((value) => Number(value) >>> 0).filter((value) => Number.isFinite(value)),
    );
  } catch (_) {
    return new Set();
  }
}

function persistSosCancelled() {
  try {
    localStorage.setItem(SOS_CANCELLED_KEY, JSON.stringify([...state.sosCancelled]));
  } catch (_) {}
}

function loadTrackReplied() {
  try {
    const decoded = JSON.parse(localStorage.getItem(TRACK_REPLIED_KEY) || '[]');
    return new Set(Array.isArray(decoded) ? decoded.filter((key) => typeof key === 'string') : []);
  } catch (_) {
    return new Set();
  }
}

function persistTrackReplied() {
  try {
    localStorage.setItem(TRACK_REPLIED_KEY, JSON.stringify([...state.trackReplied]));
  } catch (_) {}
}

function loadMobWaypoint() {
  try {
    const value = JSON.parse(localStorage.getItem(MOB_WAYPOINT_KEY) || 'null');
    if (!value || typeof value !== 'object') {
      return null;
    }
    const lat = Number(value.lat);
    const lon = Number(value.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      return null;
    }
    return {
      id: typeof value.id === 'string' ? value.id : `mob:${Date.now()}`,
      lat,
      lon,
      accuracy: Number(value.accuracy) || 0,
      altitude: Number(value.altitude) || 0,
      createdAt: value.createdAt ? String(value.createdAt) : null,
    };
  } catch (_) {
    return null;
  }
}

function persistMobWaypoint() {
  try {
    localStorage.setItem(MOB_WAYPOINT_KEY, JSON.stringify(state.mobWaypoint));
  } catch (_) {}
}

function sosMessageKey(message) {
  return `sos:${message.msgId}:${message.from}:${message.fromBootId}`;
}

function findSosCancelMessage(message) {
  return (
    chat.messages.find(
      (item) =>
        !item.outgoing &&
        item.from === message.from &&
        parseSosCancelText(item.text)?.msgId === message.msgId,
    ) || null
  );
}

function getSosEntries() {
  const entries = [];
  for (const message of chat.messages) {
    if (message.outgoing) {
      continue;
    }
    const parsed = parseSosText(message.text);
    if (!parsed) {
      continue;
    }
    const cancelMessage = findSosCancelMessage(message);
    entries.push({
      ...parsed,
      key: sosMessageKey(message),
      message,
      from: message.from || 'peer',
      sentAt: message.sentAt,
      text: message.text,
      canceled: Boolean(cancelMessage),
      cancelMessage,
    });
  }
  return entries.sort((a, b) => Date.parse(b.sentAt) - Date.parse(a.sentAt));
}

function currentSosAlert() {
  return (
    getSosEntries().find(
      (entry) => !entry.canceled && !state.seenSosKeys.has(entry.key),
    ) || null
  );
}

function markSosSeen(entry) {
  if (!entry || state.seenSosKeys.has(entry.key)) {
    return;
  }
  state.seenSosKeys.add(entry.key);
  persistSeenSos();
  renderTabs();
}

function trackMessageKey(message, parsed) {
  const sosFrom = parsed.kind === 'REQ' ? message.to : message.from;
  return `${parsed.reqId}:${sosFrom}`;
}

function getTrackEntries() {
  const entries = [];
  for (const message of chat.messages) {
    const parsed = parseTrackText(message.text);
    if (!parsed) {
      continue;
    }
    const sosFrom = parsed.kind === 'REQ' ? message.to : message.from;
    entries.push({
      ...parsed,
      key: trackMessageKey(message, parsed),
      sosFrom,
      peerId: message.outgoing ? message.to : message.from,
      sentAt: message.sentAt,
      message,
    });
  }
  return entries.sort((a, b) => Date.parse(b.sentAt) - Date.parse(a.sentAt));
}

function getTrackEntry(key, kind) {
  return (
    getTrackEntries().find((entry) => entry.key === key && (!kind || entry.kind === kind)) || null
  );
}

function findTrackTargetEntry(id) {
  const raw = id.startsWith('track:') ? id.slice(6) : '';
  const split = raw.lastIndexOf(':');
  const msgId = split === -1 ? null : Number(raw.slice(split + 1));
  const key = Number.isFinite(msgId) && split !== -1 ? raw.slice(0, split) : raw;
  const entries = getTrackEntries();
  if (Number.isFinite(msgId)) {
    const exact = entries.find((entry) => entry.key === key && entry.message.msgId === msgId);
    if (exact) {
      return exact;
    }
  }
  return entries.find((entry) => entry.key === key) || null;
}

function getFileTrackNavTarget() {
  const track = state.activeTrack;
  if (!track || !Array.isArray(track.points) || track.points.length < 2) return null;
  const fix = state.lastFix;
  const next = nextTrackTarget(track.points, state.trackProgressIndex, fix?.lat, fix?.lon, state.trackArrivalRadiusM);
  if (!next) return null;
  if (next.index !== state.trackProgressIndex) {
    state.trackProgressIndex = next.index;
  }
  const progress = trackProgress(track.points, state.trackProgressIndex);
  const offTrack = fix ? distanceToTrackMeters(track.points, fix.lat, fix.lon) : NaN;
  return {
    id: `filetrack:${track.id}`,
    from: track.name || 'Track',
    isFileTrack: true,
    hasFix: true,
    lat: next.point.lat,
    lon: next.point.lon,
    text: `${track.format.toUpperCase()} · ${track.name}`,
    fixAgeMs: null,
    trackProgress: progress,
    trackOffRoute: offTrack,
    trackCompleted: Boolean(next.completed),
    trackPointIndex: next.index,
  };
}

async function restoreActiveTrack() {
  const id = state.activeTrackId;
  if (!id) return;
  try {
    const track = await getTrack(id);
    if (track?.points?.length >= 2) {
      state.activeTrack = track;
      state.trackProgressIndex = 0;
      state.trackCompletedNotified = false;
      state.mapHasCentered = false;
    } else {
      state.activeTrackId = null;
      savePreference(ACTIVE_TRACK_KEY, null);
    }
  } catch (_) {}
}

function advanceTrackProgress() {
  const track = state.activeTrack;
  if (!track?.points?.length || !state.trackFollowEnabled || !state.lastFix) return;
  const next = nextTrackTarget(
    track.points,
    state.trackProgressIndex,
    state.lastFix.lat,
    state.lastFix.lon,
    state.trackArrivalRadiusM,
  );
  if (next && next.index > state.trackProgressIndex) {
    state.trackProgressIndex = next.index;
  }
  if (next?.completed && !state.trackCompletedNotified) {
    state.trackCompletedNotified = true;
    toast('Track completado');
  }
}

async function onTrackFileSelected(event) {
  const file = event.target.files?.[0];
  event.target.value = '';
  if (!file) return;
  try {
    const text = await file.text();
    const parsed = parseTrackFile(file.name, text);
    if (!parsed.points || parsed.points.length < 2) {
      if (parsed.hasGxTrack) {
        toast('KML no compatible: usar LineString o GPX');
      } else {
        toast('No se encontraron puntos de track en el archivo');
      }
      return;
    }
    const id = `track_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const track = { id, ...parsed, createdAt: new Date().toISOString() };
    const wasFollowing = state.trackFollowEnabled;
    if (state.activeTrack?.id) {
      try { await deleteTrack(state.activeTrack.id); } catch (_) {}
    }
    await putTrack(track);
    state.activeTrack = track;
    state.activeTrackId = id;
    state.trackProgressIndex = 0;
    state.trackCompletedNotified = false;
    state.trackFollowEnabled = wasFollowing;
    if (wasFollowing) {
      state.navTarget = `filetrack:${id}`;
      savePreference('lm_nav_target_v1', state.navTarget);
    } else if (state.navTarget?.startsWith('filetrack:')) {
      state.navTarget = '';
      savePreference('lm_nav_target_v1', '');
    }
    savePreference(ACTIVE_TRACK_KEY, id);
    savePreference(TRACK_FOLLOW_KEY, state.trackFollowEnabled);
    state.mapHasCentered = false;
    toast(`Track cargado: ${track.name} · ${track.points.length} puntos`);
    render();
    const snapshot = ble.snapshot();
    renderNavigation(snapshot);
    renderMap(snapshot);
  } catch (err) {
    toast('No se pudo cargar el track');
  }
}

function toggleTrackFollow() {
  if (!state.activeTrack) {
    toast('Cargá un track primero');
    return;
  }
  if (state.trackFollowEnabled) {
    state.trackFollowEnabled = false;
    savePreference(TRACK_FOLLOW_KEY, false);
    if (state.navTarget === `filetrack:${state.activeTrack.id}`) {
      applyNavTarget('');
    }
    toast('Seguimiento de track detenido');
  } else {
    state.trackFollowEnabled = true;
    state.trackProgressIndex = 0;
    state.trackCompletedNotified = false;
    savePreference(TRACK_FOLLOW_KEY, true);
    applyNavTarget(`filetrack:${state.activeTrack.id}`);
    toast('Siguiendo track');
  }
  render();
}

async function clearActiveTrack() {
  if (!state.activeTrack) return;
  const id = state.activeTrack.id;
  try { await deleteTrack(id); } catch (_) {}
  if (state.navTarget === `filetrack:${id}`) {
    state.navTarget = '';
    savePreference('lm_nav_target_v1', '');
  }
  state.activeTrack = null;
  state.activeTrackId = null;
  state.trackFollowEnabled = false;
  state.trackProgressIndex = 0;
  state.trackCompletedNotified = false;
  savePreference(ACTIVE_TRACK_KEY, null);
  savePreference(TRACK_FOLLOW_KEY, false);
  clearTrackLayers();
  toast('Track eliminado');
  render();
  const snapshot = ble.snapshot();
  renderNavigation(snapshot);
  renderMap(snapshot);
}

function clearTrackLayers() {
  if (state.trackLayer) { state.trackLayer.remove(); state.trackLayer = null; }
  if (state.trackProgressLayer) { state.trackProgressLayer.remove(); state.trackProgressLayer = null; }
  if (state.trackNextMarker) { state.trackNextMarker.remove(); state.trackNextMarker = null; }
}

function renderTrackPanel() {
  const info = $('trackInfo');
  if (!info) return;
  const followBtn = $('trackFollowBtn');
  const clearBtn = $('trackClearBtn');
  const track = state.activeTrack;
  if (!track) {
    info.textContent = 'Cargá un archivo GPX o KML para navegar el recorrido.';
    info.classList.remove('track-info-active');
    followBtn.disabled = true;
    followBtn.textContent = 'Seguir track';
    followBtn.classList.remove('btn-track-active');
    clearBtn.disabled = true;
    return;
  }
  const progress = trackProgress(track.points, state.trackProgressIndex);
  const status = state.trackFollowEnabled
    ? `Siguiendo · ${progress.index + 1}/${progress.totalPoints} · restan ${formatMeters(progress.remainingDistance)}`
    : `Cargado · ${formatMeters(progress.totalDistance)} · seguimiento detenido`;
  info.textContent = `${track.name} · ${track.format.toUpperCase()} · ${track.points.length} puntos · ${status}`;
  info.classList.add('track-info-active');
  followBtn.disabled = false;
  followBtn.textContent = state.trackFollowEnabled ? 'Detener track' : 'Seguir track';
  followBtn.classList.toggle('btn-track-active', state.trackFollowEnabled);
  clearBtn.disabled = false;
}

function renderTrackLayers(map) {
  const track = state.activeTrack;
  if (!track?.points?.length) {
    clearTrackLayers();
    return;
  }
  const latlngs = track.points.map((point) => [point.lat, point.lon]);
  if (!state.trackLayer) {
    state.trackLayer = L.polyline(latlngs, {
      className: 'track-line',
      color: '#5aa9ff',
      weight: 4,
      opacity: 0.78,
      lineJoin: 'round',
    }).addTo(map);
  } else {
    state.trackLayer.setLatLngs(latlngs);
    if (!map.hasLayer(state.trackLayer)) state.trackLayer.addTo(map);
  }
  const idx = Math.max(0, Math.min(state.trackProgressIndex, latlngs.length - 1));
  const done = idx > 0 ? latlngs.slice(0, idx + 1) : [];
  if (done.length >= 2) {
    if (!state.trackProgressLayer) {
      state.trackProgressLayer = L.polyline(done, {
        className: 'track-progress-line',
        color: '#3ddc97',
        weight: 6,
        opacity: 1,
        lineCap: 'round',
      }).addTo(map);
    } else {
      state.trackProgressLayer.setLatLngs(done);
      if (!map.hasLayer(state.trackProgressLayer)) state.trackProgressLayer.addTo(map);
    }
  } else if (state.trackProgressLayer) {
    state.trackProgressLayer.remove();
    state.trackProgressLayer = null;
  }
  const nextPoint = track.points[idx];
  if (!nextPoint) return;
  if (!state.trackNextMarker) {
    state.trackNextMarker = L.circleMarker([nextPoint.lat, nextPoint.lon], {
      className: 'track-next-marker',
      radius: 7,
      color: '#ffffff',
      weight: 3,
      fillColor: '#3ddc97',
      fillOpacity: 1,
    }).addTo(map);
    state.trackNextMarker.bindTooltip('Próximo punto', { direction: 'top', offset: [0, -8] });
  } else {
    state.trackNextMarker.setLatLng([nextPoint.lat, nextPoint.lon]);
    if (!map.hasLayer(state.trackNextMarker)) state.trackNextMarker.addTo(map);
  }
}

function getOwnSosFix(reqId) {
  const message = chat.messages.find(
    (item) => item.outgoing && item.msgId === reqId && parseSosText(item.text),
  );
  const parsed = message ? parseSosText(message.text) : null;
  if (!parsed) {
    return null;
  }
  return {
    lat: parsed.lat,
    lon: parsed.lon,
    accuracy: parsed.accuracy || 0,
    altitude: parsed.altitude || 0,
    timestamp: Date.parse(message.sentAt),
  };
}

function getFreshTrackFix() {
  if (
    state.lastFix &&
    Number.isFinite(state.lastFix.lat) &&
    Number.isFinite(state.lastFix.lon) &&
    Date.now() - state.lastFix.timestamp <= 60000
  ) {
    return state.lastFix;
  }
  const status = ble.status;
  if (
    status?.hasFix &&
    Number.isFinite(status.lat) &&
    Number.isFinite(status.lon)
  ) {
    return {
      lat: status.lat,
      lon: status.lon,
      accuracy: 0,
      altitude: Number(status.altitude) || 0,
      timestamp: Date.now(),
    };
  }
  return null;
}
const NODE_STALE_MS = 8000;
const PEER_STALE_MS = 15000;
const SOS_SEEN_KEY = 'lm_sos_seen_v1';
const SOS_CANCELLED_KEY = 'lm_sos_cancelled_v1';
const OWN_SOS_KEY = 'lm_own_sos_v1';
const TRACK_REPLIED_KEY = 'lm_track_replied_v1';
const MOB_WAYPOINT_KEY = 'lm_mob_waypoint_v1';
const VESSEL_KEY = 'lm_vessel_v1';
const VESSEL_TRIP_KEY = 'lm_vessel_trip_v1';
const NODE_WIFI_SSID_KEY = 'lm_node_wifi_ssid_v1';
const MAP_CENTER_KEY = 'lm_map_center_v1';
const ACTIVE_TRACK_KEY = 'lm_active_track_id_v1';
const TRACK_FOLLOW_KEY = 'lm_track_follow_v1';
const TRACK_RADIUS_KEY = 'lm_track_radius_v1';
const DEFAULT_MAP_CENTER = [-34.6037, -58.3816];
const DEFAULT_MAP_ZOOM = 11;

function loadNodeGroups() {
  const current = loadPreference(NODE_GROUPS_KEY, null);
  if (current !== null) {
    return normalizeGroups(current);
  }
  const legacy = loadPreference(LEGACY_NODE_GROUPS_KEY, []);
  const groups = normalizeGroups(legacy);
  if (groups.length > 0) {
    savePreference(NODE_GROUPS_KEY, groups);
  }
  return groups;
}

function loadNodeView(groups) {
  const saved = loadPreference(NODE_VIEW_KEY, null);
  if (saved !== null) {
    return normalizeView(saved, groups);
  }
  return migrateLegacyView(loadPreference(LEGACY_SHOW_ALL_KEY, false), groups);
}

const initialNodeGroups = loadNodeGroups();
const ble = new LmBle();
const chat = new LmChatStore();
const uplink = new LmUplink();
const isIos =
  /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

const state = {
  tab: 'monitor',
  grantedDevices: [],
  geoWatchId: null,
  geoActive: false,
  autoConnectNode: loadPreference('lm_ble_autoconnect_v1', false),
  lastBleDeviceId: loadPreference('lm_ble_device_id_v1', null),
  lastFix: null,
  gpsError: null,
  gpsSentCount: 0,
  lastGpsSent: null,
  lastGpsWriteAt: 0,
  gpsWriteInFlight: false,
  seq: 0,
  broadcast: true,
  target: null,
  peerSignature: '',
  sending: false,
  sosSending: false,
  sosActive: false,
  sosActiveMsgId: null,
  sosCancelled: loadSosCancelled(),
  sosCountdownTimer: null,
  installPrompt: null,
  toastTimer: null,
  renderedChatCount: 0,
  heading: null,
  headingSource: null,
  compassActive: false,
  compassListening: false,
  compassPending: false,
  compassRestoreTimer: null,
  lastHeadingRender: 0,
  map: null,
  mapMarkers: new Map(),
  mapPoints: [],
  mapHasCentered: false,
  mapDefaultCentered: false,
  mapTileState: 'idle',
  mapTileErrors: 0,
  mapTileErrorNotified: false,
  onlineLayer: null,
  offlineLayer: null,
  offlineUrl: null,
  offlineAttribution: null,
  offlineCatalog: null,
  offlineRecords: new Map(),
  offlineMode: loadPreference(OFFLINE_MODE_KEY, false),
  activeOfflineZone: loadPreference(ACTIVE_REGION_KEY, null),
  offlinePanelOpen: false,
  offlineDownload: null,
  pendingOfflineFit: false,
  navTarget: loadPreference('lm_nav_target_v1', null),
  pendingClearNavTarget: null,
  nodeGroups: initialNodeGroups,
  nodeView: loadNodeView(initialNodeGroups),
  nodeViewSignature: '',
  groupEditingId: null,
  groupDraftName: '',
  groupDraftNodeIds: new Set(),
  apiConfig: loadApiConfig(),
  apiSession: loadApiSession(),
  nodeWifiSsid: String(loadPreference(NODE_WIFI_SSID_KEY, '') || ''),
  groupQueue: loadQueue(),
  cloudBusy: false,
  cloudAutoNode: '',
  syncInFlight: false,
  syncStatus: 'idle',
  syncError: '',
  syncRevision: Number(loadApiSession()?.revision) || 0,
  lastSyncAt: null,
  syncTimer: null,
  uplinkTimer: null,
  uplinkInFlight: false,
  invitations: [],
  pendingNodes: [],
  fleetNodes: [],
  remoteNode: null,
  activeTrack: null,
  activeTrackId: loadPreference(ACTIVE_TRACK_KEY, null),
  trackFollowEnabled: loadPreference(TRACK_FOLLOW_KEY, false),
  trackProgressIndex: 0,
  trackArrivalRadiusM: loadPreference(TRACK_RADIUS_KEY, 25),
  trackLayer: null,
  trackProgressLayer: null,
  trackNextMarker: null,
  trackCompletedNotified: false,
  mapExpanded: false,
  mapControlsVisible: true,
  mapControlsTimer: null,
  wakeLockEnabled: loadPreference('lm_wake_lock_v1', false),
  wakeLockSentinel: null,
  wakeLockError: null,
  navSignature: '',
  navLine: null,
  peerLines: new Map(),
  nodeIdentity: null,
  nodeName: normalizeNodeName(loadPreference(OWN_NODE_NAME_KEY, '')),
  nodeNames: normalizeNameCache(loadPreference(NODE_NAMES_KEY, {})),
  pendingNames: normalizePendingNames(
    loadPreference(NODE_NAMES_PENDING_KEY, null),
  ),
  namesFlushInFlight: false,
  unread: 0,
  notifySupported: typeof Notification !== 'undefined',
  flushing: false,
  seenSosKeys: loadSeenSos(),
  trackReplied: loadTrackReplied(),
  mobWaypoint: loadMobWaypoint(),
  vessel: loadPreference(VESSEL_KEY, { name: '', registration: '', type: '' }),
  lastTrip: loadPreference(VESSEL_TRIP_KEY, null),
  activeSosEntry: null,
  scrollChatTop: false,
};

const api = new LmApi({
  baseUrl: state.apiConfig.url,
  token: state.apiSession?.token || '',
});

function init() {
  chat.addEventListener('change', onChatChange);
  chat.load();
  savePreference(NODE_VIEW_KEY, state.nodeView);
  restoreOwnSosSession();
  restoreActiveTrack().then(() => {
    if (state.activeTrack) render();
  });
  bindEvents();
  ble.addEventListener('state', onBleState);
  ble.addEventListener('text', onIncomingText);
  ble.addEventListener('ack', onAck);
  window.addEventListener('beforeinstallprompt', onInstallPrompt);
  window.addEventListener('appinstalled', onInstalled);
  window.addEventListener('hashchange', onHashChange);
  registerServiceWorker();
  render();
  renderVessel();
  renderCloud();
  renderInvitations();
  renderAdminNodes();
  renderMessages();
  restoreSession();
  if (state.apiSession) {
    scheduleGroupSync(1500);
  }
  initOfflineMaps();
  if (location.hash === '#map') {
    setTab('map');
  } else if (location.hash === '#rumbo') {
    setTab('rumbo');
  } else if (location.hash === '#chat') {
    setTab('chat');
  }
  document.addEventListener('visibilitychange', onVisibilityChange);
  setInterval(renderFreshness, 1000);
  setInterval(() => {
    if (!document.hidden && state.apiSession && state.apiConfig.url) {
      scheduleGroupSync(200);
    }
  }, 60000);
  if (state.wakeLockEnabled) {
    acquireWakeLock();
  }
}

function bindEvents() {
  $('connectBtn').addEventListener('click', async () => {
    await ble.requestAndConnect();
    await loadGrantedDevices();
  });
  $('disconnectBtn').addEventListener('click', disconnectNode);
  $('disconnectBtn2').addEventListener('click', disconnectNode);
  $('gpsBtn').addEventListener('click', toggleGps);
  $('compassBtn').addEventListener('click', toggleCompass);
  $('wakeLockToggle')?.addEventListener('change', (event) => {
    setWakeLock(event.target.checked);
  });
  $('mapCenterBtn').addEventListener('click', requestMapCenter);
  $('loadTrackBtn')?.addEventListener('click', () => $('trackFileInput')?.click());
  $('trackFileInput')?.addEventListener('change', onTrackFileSelected);
  $('trackFollowBtn')?.addEventListener('click', toggleTrackFollow);
  $('trackClearBtn')?.addEventListener('click', clearActiveTrack);
  $('mapExpandBtn')?.addEventListener('click', toggleMapExpanded);
  window.addEventListener('online', onNetworkStatusChange);
  window.addEventListener('offline', onNetworkStatusChange);
  window.addEventListener('beforeunload', onBeforeUnload);
  $('mapEmpty')?.addEventListener('click', handleMapSurfaceClick);
  $('mapCard')?.addEventListener('pointerdown', (event) => {
    if (event.target.closest('.card-head, .map-expand-btn')) {
      scheduleMapControlsHide();
    }
  });
  $('offlineBtn')?.addEventListener('click', openOfflinePanel);
  $('offlineCloseBtn')?.addEventListener('click', closeOfflinePanel);
  $('offlineSearch')?.addEventListener('input', () => renderOfflineCatalog());
  $('offlineToggle')?.addEventListener('change', onOfflineToggle);
  $('vesselSaveBtn')?.addEventListener('click', saveVesselData);
  $('vesselLastTrip')?.addEventListener('click', () => openVesselTripModal(Boolean(state.lastTrip)));
  $('vesselNewTripBtn')?.addEventListener('click', () => openVesselTripModal(false));
  $('tripSaveBtn')?.addEventListener('click', saveVesselTrip);
  $('tripCancelBtn')?.addEventListener('click', () => closeDialog('vesselTripModal'));
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && state.offlinePanelOpen) {
      closeOfflinePanel();
    }
  });
  $('mobBtn')?.addEventListener('click', markMobWaypoint);
  $('mobCancelConfirm')?.addEventListener('click', deactivateMob);
  $('mobCancelKeep')?.addEventListener('click', () => closeDialog('mobCancelModal'));
  $('navTargetSelect').addEventListener('change', onNavTargetChange);
  $('trackStopConfirm')?.addEventListener('click', confirmStopTracking);
  $('trackStopCancel')?.addEventListener('click', cancelStopTracking);
  $('trackStopModal')?.addEventListener('close', onTrackStopModalClose);
  $('cloudConnectBtn')?.addEventListener('click', () => {
    connectCloud({ manual: true });
  });
  $('cloudSyncBtn')?.addEventListener('click', () => {
    syncGroups({ manual: true });
  });
  $('cloudForgetBtn')?.addEventListener('click', forgetCloudToken);
  $('nodeCloudConfigBtn')?.addEventListener('click', configureNodeCloud);
  $('nodeCloudClearBtn')?.addEventListener('click', clearNodeCloudConfig);
  $('groupCreateBtn').addEventListener('click', createGroupFromInput);
  $('groupNameInput').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      createGroupFromInput();
    }
  });
  $('mapViewSelect').addEventListener('change', onNodeViewChange);
  $('rumboViewSelect').addEventListener('change', onNodeViewChange);
  $('broadcastToggle').addEventListener('change', (event) => {
    state.broadcast = event.target.checked;
    renderChatMeta();
  });
  $('targetSelect').addEventListener('change', (event) => {
    state.target = event.target.value || null;
    renderChatMeta();
  });
  $('messageInput').addEventListener('input', (event) => {
    state.draft = event.target.value;
    renderChatMeta();
  });
  $('sendBtn').addEventListener('click', sendText);
  $('sosBtn')?.addEventListener('click', onSosButtonClick);
  $('sosCountdownCancel')?.addEventListener('click', cancelSos);
  $('sosCancelConfirm')?.addEventListener('click', cancelSos);
  $('sosCancelKeep')?.addEventListener('click', () => closeDialog('sosCancelModal'));
  $('sosCountdownModal')?.addEventListener('close', () => {
    if (state.sosCountdownTimer) {
      cancelSos();
    }
  });
  $('sosTrackBtn')?.addEventListener('click', trackActiveSos);
  $('sosModalClose')?.addEventListener('click', () => {
    $('sosModal')?.close?.();
  });
  $('sosModal')?.addEventListener('close', () => {
    state.activeSosEntry = null;
  });
  $('clearChatBtn').addEventListener('click', () => {
    if (chat.count === 0) {
      return;
    }
    if (window.confirm('¿Borrar todo el historial de mensajes de este teléfono?')) {
      chat.clear();
    }
  });
  $('monitorTab').addEventListener('click', () => setTab('monitor', true));
  $('mapTab')?.addEventListener('click', () => setTab('map', true));
  $('rumboTab')?.addEventListener('click', () => setTab('rumbo', true));
  $('chatTab').addEventListener('click', () => setTab('chat', true));
  $('installBtn').addEventListener('click', installApp);
  $('notifyBtn').addEventListener('click', requestNotifications);
}

function onBleState(snapshot) {
  if (snapshot.status) {
    state.nodeIdentity = {
      id: snapshot.status.nodeId,
      bootId: snapshot.status.bootId,
    };
  }
  const namesChanged = applyIncomingNodeNames(snapshot.names);
  if (snapshot.connected && state.pendingNames) {
    void flushPendingNames();
  }
  if (snapshot.connected && snapshot.deviceId) {
    state.autoConnectNode = true;
    state.lastBleDeviceId = snapshot.deviceId;
    savePreference('lm_ble_autoconnect_v1', true);
    savePreference('lm_ble_device_id_v1', snapshot.deviceId);
  }
  render();
  if (namesChanged) {
    renderMessages();
  }
  void maybeAutoConnectCloud();
  if (snapshot.connected && state.apiSession) {
    scheduleGroupSync(1200);
  }
  if (state.apiSession) {
    let captured = false;
    if (snapshot.status) {
      const status = {
        ...snapshot.status,
        nodeName:
          nodeNameFor(state.nodeNames, snapshot.status.nodeId) ||
          state.nodeName,
        vesselName: vesselNameFor(state.nodeNames, snapshot.status.nodeId),
      };
      captured = uplink.addStatus(status) || captured;
    }
    if (snapshot.peers?.length) {
      const peers = snapshot.peers.map((peer) => ({
        ...peer,
        nodeName: nodeNameFor(state.nodeNames, peer.id),
        vesselName: vesselNameFor(state.nodeNames, peer.id),
      }));
      captured = uplink.addPeers(peers) > 0 || captured;
    }
    if (captured) {
      uplink.save();
    }
    if (uplink.pending > 0) {
      scheduleUplink(snapshot.connected ? 8000 : 20000);
    }
  }
  flushPending();
}

function onIncomingText(event) {
  const message = event.detail;
  const before = chat.count;
  const sos = parseSosText(message.text);
  const sosCancel = parseSosCancelText(message.text);
  const track = parseTrackText(message.text);
  if (sos || sosCancel || track) {
    state.scrollChatTop = true;
  }
  chat.addIncoming(message);
  if (chat.count === before) {
    return;
  }
  if (state.apiSession && uplink.addMessage(message)) {
    uplink.save();
    scheduleUplink(6000);
  }
  const viewingChat = state.tab === 'chat' && !document.hidden;
  if (!viewingChat) {
    state.unread += 1;
    notifyMessage(message);
  }
  const fromLabel = message.from ? nodeLabel(message.from) : 'peer';
  if (sosCancel) {
    handleSosCancelMessage(message, sosCancel);
  } else if (sos) {
    toast(`SOS recibido de ${fromLabel}`);
  } else if (track) {
    toast(
      track.kind === 'REQ'
        ? `Trackeo solicitado por ${fromLabel}`
        : `Trackeo confirmado por ${fromLabel}`,
    );
    if (track.kind === 'REQ') {
      respondToTrackRequest(message, track);
    }
  } else {
    toast(`Mensaje de ${fromLabel}`);
  }
}

function onAck(event) {
  chat.applyAck(event.detail);
}

function onChatChange() {
  if (
    state.sosActiveMsgId != null &&
    !chat.messages.some(
      (message) => message.outgoing && message.msgId === state.sosActiveMsgId,
    )
  ) {
    setSosActive(false);
  }
  renderChatMeta();
  renderMessages();
  renderTabs();
}

function onHashChange() {
  if (location.hash === '#chat') {
    setTab('chat');
  } else if (location.hash === '#map') {
    setTab('map');
  } else if (location.hash === '#rumbo') {
    setTab('rumbo');
  } else {
    setTab('monitor');
  }
}

async function requestNotifications() {
  if (!state.notifySupported) {
    return;
  }
  try {
    const permission = await Notification.requestPermission();
    renderSupport(ble.snapshot());
    toast(
      permission === 'granted'
        ? 'Avisos activados'
        : permission === 'denied'
          ? 'Avisos bloqueados en el navegador'
          : 'Avisos no activados',
    );
  } catch (_) {
    toast('No se pudieron activar los avisos');
  }
}

function notifyMessage(message) {
  if (!state.notifySupported || Notification.permission !== 'granted') {
    return;
  }
  const from = message.from ? nodeLabel(message.from) : 'peer';
  const track = parseTrackText(message.text);
  const title = parseSosText(message.text)
    ? `SOS de ${from}`
    : track
      ? `Trackeo ${track.kind === 'REQ' ? 'de' : 'confirmado por'} ${from}`
      : `Mensaje de ${from}`;
  const options = {
    body: String(message.text ?? '').slice(0, 120),
    tag: `lm-${message.msgId}`,
    icon: './icons/icon-192.png',
    data: { url: './#chat' },
  };
  try {
    if (navigator.serviceWorker?.ready) {
      navigator.serviceWorker.ready
        .then((registration) => registration.showNotification(title, options))
        .catch(() => new Notification(title, options));
    } else {
      new Notification(title, options);
    }
  } catch (_) {}
}

async function flushPending() {
  if (state.flushing || !ble.connected || !ble.status) {
    return;
  }
  const pending = chat.pendingMessages;
  if (pending.length === 0) {
    return;
  }
  state.flushing = true;
  try {
    for (const message of pending) {
      if (!ble.connected || !ble.status) {
        break;
      }
      if (
        message.from !== ble.status.nodeId ||
        message.fromBootId !== ble.status.bootId
      ) {
        continue;
      }
      const sent = await ble.sendText(encodeTextPacket(packetFromMessage(message)));
      if (!sent) {
        break;
      }
      chat.setStatus(message.msgId, LM_CHAT_STATUS.sent);
    }
    if (chat.pendingMessages.length === 0) {
      toast('Mensajes pendientes enviados');
    }
  } finally {
    state.flushing = false;
  }
}

function onInstallPrompt(event) {
  event.preventDefault();
  state.installPrompt = event;
  renderSupport(ble.snapshot());
}

function onInstalled() {
  state.installPrompt = null;
  renderSupport(ble.snapshot());
}

async function loadGrantedDevices() {
  state.grantedDevices = await ble.getGrantedDevices();
  renderConnection(ble.snapshot());
}

async function restoreSession() {
  await loadGrantedDevices();
  await restoreBleSession();
  restoreGpsSession();
  restoreCompassSession();
}

async function restoreBleSession() {
  if (!state.autoConnectNode) {
    return;
  }
  const device =
    state.grantedDevices.find((item) => item.id === state.lastBleDeviceId) ||
    (!state.lastBleDeviceId ? state.grantedDevices[0] : null);
  if (!device) {
    if (state.grantedDevices.length > 0) {
      toast('No se encontró el nodo autorizado; usá Reconectar');
    }
    return;
  }
  await ble.connectDevice(device, { isReconnect: true });
}

async function disconnectNode() {
  state.autoConnectNode = false;
  savePreference('lm_ble_autoconnect_v1', false);
  await ble.disconnect();
  await loadGrantedDevices();
}

function render() {
  const snapshot = ble.snapshot();
  ensureNodeView();
  renderHeader(snapshot);
  renderSupport(snapshot);
  renderConnection(snapshot);
  renderNode(snapshot);
  renderVessel();
  renderGps();
  renderTrackPanel();
  renderPeers(snapshot);
  renderGroups(snapshot);
  renderInvitations();
  renderAdminNodes();
  renderCloud();
  renderNodeCloud(snapshot);
  renderNodeViewControls();
  renderNavigation(snapshot);
  renderStaleBanner(snapshot);
  renderMap(snapshot);
  renderEvent(snapshot);
  renderChatMeta();
  renderTabs();
  if (chat.count === 0) {
    renderMessages();
  }
}

function renderHeader(snapshot) {
  const status = snapshot.status;
  const subtitle = snapshot.connected
    ? `${status?.nodeId ? nodeLabel(status.nodeId) : snapshot.deviceName}${snapshot.deviceId ? ` · ${snapshot.deviceId}` : ''}`
    : snapshot.connecting
      ? 'Conectando...'
      : snapshot.reconnecting
        ? 'Reconectando...'
        : 'Sin conexión';
  $('connectionSubtitle').textContent = subtitle;
  const badge = snapshot.connected
    ? ['Conectado', 'ok']
    : snapshot.connecting
      ? ['Conectando', 'info']
      : snapshot.reconnecting
        ? ['Reconectando', 'warn']
        : ['Desconectado', 'muted'];
  setBadge($('connBadge'), badge[0], badge[1]);
  $('disconnectBtn').hidden = !snapshot.connected;
}

function renderSupport(snapshot) {
  $('supportBanner').hidden = snapshot.supported || isIos;
  $('iosBanner').hidden = !(isIos && !snapshot.supported);
  $('installBanner').hidden = !state.installPrompt || isStandalone();
  const notifyBtn = $('notifyBtn');
  notifyBtn.hidden = !state.notifySupported;
  const permission = state.notifySupported ? Notification.permission : 'denied';
  notifyBtn.disabled = permission === 'granted' || permission === 'denied';
  notifyBtn.textContent =
    permission === 'granted'
      ? 'Avisos activos'
      : permission === 'denied'
        ? 'Avisos bloqueados'
        : 'Activar avisos';
}

function formatVesselDateTime(value) {
  const text = String(value || '').trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/.exec(text);
  if (!match) {
    return text;
  }
  const [, year, month, day, hour, minute] = match;
  return hour ? `${day}/${month}/${year} ${hour}:${minute}` : `${day}/${month}/${year}`;
}

function formatVesselTrip(trip) {
  if (!trip || typeof trip !== 'object') {
    return 'Sin datos registrados';
  }
  const parts = [];
  const departure = formatVesselDateTime(trip.departure);
  if (departure) {
    parts.push(`Salida ${departure}`);
  }
  const arrival = formatVesselDateTime(trip.arrival);
  if (arrival) {
    parts.push(`Llegada ${arrival}`);
  }
  if (trip.crew != null && Number.isFinite(Number(trip.crew))) {
    parts.push(`${Number(trip.crew)} tripulantes`);
  }
  if (trip.origin || trip.destination) {
    parts.push(`${trip.origin || '?'} → ${trip.destination || '?'}`);
  }
  if (trip.finished) {
    parts.push('Finalizado');
  }
  return parts.length ? parts.join(' · ') : 'Sin datos registrados';
}

function currentOwnNodeId() {
  const connected = normalizeNodeId(
    state.nodeIdentity?.id || ble.status?.nodeId || '',
  );
  return connected || normalizeNodeId(state.apiSession?.nodeId || '');
}

function nodeLabel(id) {
  return nodeDisplayName(state.nodeNames, id);
}

function nodeLabelWithId(id) {
  return nodeWithId(state.nodeNames, id);
}

function saveNodeNamesCache(next) {
  state.nodeNames = next;
  savePreference(NODE_NAMES_KEY, next);
}

function normalizePendingNames(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  return {
    nodeName: normalizeNodeName(raw.nodeName),
    vesselName: normalizeVesselName(raw.vesselName),
  };
}

function applyIncomingNodeNames(entries) {
  if (!Array.isArray(entries) || entries.length === 0) {
    return false;
  }
  const merged = mergeNameCache(state.nodeNames, entries);
  const changed = JSON.stringify(merged) !== JSON.stringify(state.nodeNames);
  if (changed) {
    saveNodeNamesCache(merged);
  }
  const ownId = currentOwnNodeId();
  if (!ownId || state.pendingNames) {
    return changed;
  }
  const own = state.nodeNames[ownId];
  if (!own) {
    return changed;
  }
  if (own.nodeName !== state.nodeName) {
    state.nodeName = own.nodeName;
    savePreference(OWN_NODE_NAME_KEY, state.nodeName);
  }
  if (own.vesselName !== (state.vessel?.name || '')) {
    state.vessel = { ...(state.vessel || {}), name: own.vesselName };
    savePreference(VESSEL_KEY, state.vessel);
  }
  return changed;
}

async function flushPendingNames() {
  if (
    !state.pendingNames ||
    state.namesFlushInFlight ||
    !ble.connected ||
    !ble.nameReady
  ) {
    return false;
  }
  state.namesFlushInFlight = true;
  const pendingToken = state.pendingNames;
  const pending = {
    nodeName: normalizeNodeName(pendingToken.nodeName),
    vesselName: normalizeVesselName(pendingToken.vesselName),
  };
  try {
    const ok = await ble.writeNames(encodeNameConfigPacket(pending));
    if (ok && state.pendingNames === pendingToken) {
      state.nodeName = pending.nodeName;
      state.vessel = { ...state.vessel, name: pending.vesselName };
      savePreference(OWN_NODE_NAME_KEY, pending.nodeName);
      savePreference(VESSEL_KEY, state.vessel);
      const ownId = currentOwnNodeId();
      if (ownId) {
        saveNodeNamesCache(
          mergeNameCache(state.nodeNames, [
            {
              id: ownId,
              nodeName: pending.nodeName,
              vesselName: pending.vesselName,
              updatedAt: Date.now(),
            },
          ]),
        );
      }
      state.pendingNames = null;
      savePreference(NODE_NAMES_PENDING_KEY, null);
      toast('Nombres sincronizados con el nodo');
    }
    return ok;
  } finally {
    state.namesFlushInFlight = false;
    renderVessel();
  }
}

function renderVessel() {
  const vessel = state.vessel || {};
  const summary = [state.nodeName, vessel.name, vessel.registration, vessel.type]
    .filter(Boolean)
    .join(' · ');
  const summaryEl = $('vesselSummary');
  if (summaryEl) {
    summaryEl.textContent = summary || 'Sin datos cargados';
  }
  const nodeNameInput = $('nodeNameInput');
  if (nodeNameInput && document.activeElement !== nodeNameInput) {
    nodeNameInput.value = state.nodeName || '';
  }
  const nameInput = $('vesselNameInput');
  if (nameInput && document.activeElement !== nameInput) {
    nameInput.value = vessel.name || '';
  }
  const registrationInput = $('vesselRegistrationInput');
  if (registrationInput && document.activeElement !== registrationInput) {
    registrationInput.value = vessel.registration || '';
  }
  const typeInput = $('vesselTypeInput');
  if (typeInput && document.activeElement !== typeInput) {
    typeInput.value = vessel.type || '';
  }
  const syncHint = $('namesSyncHint');
  if (syncHint) {
    const message = state.pendingNames
      ? 'Nombres pendientes de envío al nodo.'
      : ble.connected && !ble.nameReady
        ? 'Este firmware no permite configurar nombres por BLE.'
        : '';
    syncHint.textContent = message;
    syncHint.hidden = !message;
  }
  const lastTripEl = $('vesselLastTrip');
  if (lastTripEl) {
    lastTripEl.textContent = formatVesselTrip(state.lastTrip);
    lastTripEl.classList.toggle('is-finished', Boolean(state.lastTrip?.finished));
  }
}

async function saveVesselData() {
  const saveToken = (state.namesSaveSeq || 0) + 1;
  state.namesSaveSeq = saveToken;
  const vessel = {
    name: normalizeVesselName($('vesselNameInput')?.value),
    registration: $('vesselRegistrationInput')?.value.trim() || '',
    type: $('vesselTypeInput')?.value.trim() || '',
  };
  const nodeName = normalizeNodeName($('nodeNameInput')?.value);
  state.nodeName = nodeName;
  state.vessel = vessel;
  savePreference(OWN_NODE_NAME_KEY, nodeName);
  savePreference(VESSEL_KEY, vessel);
  const pending = { nodeName, vesselName: vessel.name };
  state.pendingNames = pending;
  savePreference(NODE_NAMES_PENDING_KEY, pending);
  let sent = false;
  if (ble.connected && ble.nameReady) {
    sent = await ble.writeNames(encodeNameConfigPacket(pending));
  }
  if (state.namesSaveSeq !== saveToken) {
    return;
  }
  state.nodeName = nodeName;
  state.vessel = { ...state.vessel, name: vessel.name };
  savePreference(OWN_NODE_NAME_KEY, nodeName);
  savePreference(VESSEL_KEY, state.vessel);
  const ownId = currentOwnNodeId();
  if (ownId) {
    saveNodeNamesCache(
      mergeNameCache(state.nodeNames, [
        {
          id: ownId,
          nodeName,
          vesselName: vessel.name,
          updatedAt: Date.now(),
        },
      ]),
    );
  }
  state.pendingNames = sent ? null : pending;
  savePreference(NODE_NAMES_PENDING_KEY, state.pendingNames);
  renderVessel();
  toast(
    sent
      ? 'Nombres guardados y enviados al nodo'
      : ble.connected
        ? 'Datos guardados; no se pudieron enviar los nombres al nodo'
        : 'Datos guardados; nombres pendientes para la próxima conexión',
  );
}

function openVesselTripModal(loadCurrent = false) {
  const trip = loadCurrent && state.lastTrip ? state.lastTrip : {};
  $('vesselTripTitle').textContent = loadCurrent && state.lastTrip ? 'Editar salida' : 'Nueva salida';
  $('tripDepartureInput').value = trip.departure || '';
  $('tripArrivalInput').value = trip.arrival || '';
  $('tripCrewInput').value = trip.crew > 0 ? String(trip.crew) : '';
  $('tripOriginInput').value = trip.origin || '';
  $('tripDestinationInput').value = trip.destination || '';
  $('tripFinishedInput').checked = Boolean(trip.finished);
  openDialog('vesselTripModal');
  $('tripDepartureInput')?.focus?.();
}

function saveVesselTrip() {
  const crewValue = parseInt($('tripCrewInput')?.value, 10);
  const trip = {
    departure: $('tripDepartureInput')?.value || '',
    arrival: $('tripArrivalInput')?.value || '',
    crew: Number.isFinite(crewValue) ? Math.max(0, crewValue) : 0,
    origin: $('tripOriginInput')?.value.trim() || '',
    destination: $('tripDestinationInput')?.value.trim() || '',
    finished: Boolean($('tripFinishedInput')?.checked),
    savedAt: new Date().toISOString(),
  };
  if (!trip.departure && !trip.arrival && !trip.origin && !trip.destination && !trip.crew) {
    toast('Completá los datos de la salida');
    return;
  }
  state.lastTrip = trip;
  savePreference(VESSEL_TRIP_KEY, trip);
  renderVessel();
  closeDialog('vesselTripModal');
  toast(trip.finished ? 'Viaje finalizado' : 'Salida guardada');
}

function renderConnection(snapshot) {
  const connected = snapshot.connected;
  const ownId = snapshot.status?.nodeId || '';
  const ownLabel = ownId ? nodeLabelWithId(ownId) : snapshot.deviceName;
  $('connectionDetail').textContent = connected
    ? `${ownLabel}${snapshot.deviceId ? ` · ${snapshot.deviceId}` : ''}`
    : snapshot.reconnecting
      ? snapshot.lastEvent || 'Reconectando...'
      : 'Conectá el nodo LM por Bluetooth';
  const badge = connected
    ? ['Conectado', 'ok']
    : snapshot.connecting
      ? ['Conectando', 'info']
      : snapshot.reconnecting
        ? ['Reconectando', 'warn']
        : ['Sin conexión', 'muted'];
  setBadge($('connectionState'), badge[0], badge[1]);
  $('connectBtn').hidden = connected;
  $('connectBtn').disabled = snapshot.connecting;
  $('connectBtn').textContent = snapshot.connecting ? 'Conectando...' : 'Buscar nodo LM';
  $('disconnectBtn2').hidden = !connected;
  $('connectionError').hidden = !snapshot.error;
  $('connectionError').textContent = snapshot.error || '';

  const showGranted =
    !connected && !snapshot.connecting && state.grantedDevices.length > 0;
  $('grantedDevices').hidden = !showGranted;
  const list = $('grantedList');
  clear(list);
  if (!showGranted) {
    return;
  }
  for (const device of state.grantedDevices) {
    const item = document.createElement('div');
    item.className = 'granted-item';
    const name = document.createElement('span');
    name.textContent = device.name || 'Nodo LM';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn btn-small';
    button.textContent = 'Reconectar';
    button.addEventListener('click', async () => {
      await ble.connectDevice(device);
      await loadGrantedDevices();
    });
    item.append(name, button);
    list.append(item);
  }
}

function freshness(snapshot) {
  const nodeAge = snapshot.lastStatusAt ? Date.now() - snapshot.lastStatusAt : Infinity;
  const peersAge = snapshot.lastPeersAt ? Date.now() - snapshot.lastPeersAt : Infinity;
  return {
    nodeAge,
    peersAge,
    nodeStale: Boolean(snapshot.lastStatusAt) && snapshot.connected && nodeAge > NODE_STALE_MS,
    peersStale: Boolean(snapshot.lastPeersAt) && snapshot.connected && peersAge > PEER_STALE_MS,
  };
}

function renderStaleBanner(snapshot) {
  const info = freshness(snapshot);
  const stale = info.nodeStale || info.peersStale;
  $('staleBanner').hidden = !stale;
  if (stale) {
    $('staleText').textContent = info.nodeStale
      ? `Sin estado del nodo hace ${formatAge(info.nodeAge)}. Puede estar ocupado o fuera de alcance.`
      : `Sin snapshot de peers hace ${formatAge(info.peersAge)}. Las posiciones pueden estar desactualizadas.`;
  }
}

function renderFreshness() {
  const snapshot = ble.snapshot();
  renderNode(snapshot);
  renderPeers(snapshot);
  renderNavigation(snapshot);
  renderStaleBanner(snapshot);
}

function renderNode(snapshot) {
  const card = $('nodeCard');
  card.hidden = !snapshot.connected;
  if (!snapshot.connected) {
    return;
  }
  const status = snapshot.status;
  const fresh = freshness(snapshot);
  $('nodeUpdated').textContent = !snapshot.lastStatusAt
    ? 'Esperando status...'
    : fresh.nodeStale
      ? `Sin estado reciente (${formatAge(fresh.nodeAge)})`
      : `Actualizado ${formatClock(snapshot.lastStatusAt)}`;
  setBadge(
    $('fixBadge'),
    fresh.nodeStale ? 'SIN DATOS' : status?.hasFix ? 'FIX' : 'SIN FIX',
    fresh.nodeStale ? 'warn' : status?.hasFix ? 'ok' : status ? 'error' : 'muted',
  );
  const info = $('nodeInfo');
  clear(info);
  if (!status) {
    info.append(infoItem('Estado', 'Esperando status del nodo...'));
    return;
  }
  const rows = [
    ['ID', status.nodeId || '—'],
    ...(nodeNameFor(state.nodeNames, status.nodeId)
      ? [['Nombre', nodeLabel(status.nodeId)]]
      : []),
    ['Origen GPS', sourceName(status.gpsSource)],
    ['Satélites', String(status.satellites)],
    ['Edad fix', formatMs(status.fixAgeMs)],
    ['Peers', String(status.peerCount)],
    ['Uptime', formatUptime(status.uptimeS)],
    ['Secuencia', String(status.seq)],
  ];
  if (status.hasFix) {
    rows.push([
      'Ubicación',
      `${status.lat.toFixed(6)}, ${status.lon.toFixed(6)}`,
    ]);
    rows.push([
      'Precisión',
      `${status.accuracy.toFixed(1)} m · ${status.altitudeM} m`,
    ]);
    if (status.gpsSource !== 2 && state.lastFix) {
      const distance = formatDistance(
        state.lastFix.lat,
        state.lastFix.lon,
        status.lat,
        status.lon,
      );
      const bearing = bearingDegrees(
        state.lastFix.lat,
        state.lastFix.lon,
        status.lat,
        status.lon,
      );
      if (distance) {
        rows.push(['Distancia al nodo', distance]);
      }
      if (Number.isFinite(bearing)) {
        rows.push(['Rumbo al nodo', formatHeading(bearing)]);
      }
    }
  }
  const peers = snapshot.peers || [];
  if (peers.length > 0) {
    const bestRssi = peers.reduce(
      (best, peer) => Math.max(best, Number(peer.rssi) || -127),
      -127,
    );
    rows.push([
      'LoRa',
      `${peers.length} peer${peers.length === 1 ? '' : 's'} · ${bestRssi} dBm`,
    ]);
  }
  for (const [label, value] of rows) {
    info.append(infoItem(label, value));
  }
}

function renderGps() {
  const fix = state.lastFix;
  setBadge(
    $('gpsBadge'),
    state.geoActive ? 'ACTIVO' : 'DETENIDO',
    state.geoActive ? 'ok' : 'muted',
  );
  const button = $('gpsBtn');
  button.textContent = state.geoActive ? 'Detener GPS' : 'Iniciar GPS';
  button.classList.toggle('btn-danger', state.geoActive);
  button.classList.toggle('btn-primary', !state.geoActive);
  const compassButton = $('compassBtn');
  const compassNeedsGesture = state.compassActive && state.compassPending;
  compassButton.textContent = compassNeedsGesture ? 'Activar brújula' : state.compassActive
    ? 'Detener brújula'
    : 'Activar brújula';
  compassButton.classList.toggle('btn-danger', state.compassActive && !state.compassPending);

  const info = $('gpsInfo');
  clear(info);
  if (fix) {
    info.append(
      infoItem('Posición', `${fix.lat.toFixed(6)}, ${fix.lon.toFixed(6)}`),
      infoItem(
        'Precisión',
        `${Number(fix.accuracy).toFixed(1)} m · ${Math.round(fix.altitude)} m`,
      ),
      infoItem(
        'Edad',
        `${Math.max(0, Math.round((Date.now() - fix.timestamp) / 1000))} s`,
      ),
    );
  } else {
    info.append(infoItem('Posición', 'Sin posición todavía'));
  }
  const headingText = Number.isFinite(state.heading)
    ? `${formatHeading(state.heading)}${state.headingSource === 'gps' ? ' · GPS' : ''}`
    : '—';
  info.append(
    infoItem('Rumbo', headingText),
    infoItem(
      'Brújula',
      state.compassPending
        ? 'esperando permiso'
        : state.compassActive
          ? Number.isFinite(state.heading)
            ? 'activa'
            : 'esperando'
          : 'inactiva',
    ),
    infoItem('Enviados', String(state.gpsSentCount)),
    infoItem('Último envío', state.lastGpsSent ? formatClock(state.lastGpsSent) : '—'),
  );
  const compassNote = $('compassNote');
  if (compassNote) {
    compassNote.hidden = !state.compassPending;
    compassNote.textContent = state.compassPending
      ? 'Brújula pendiente: tocá Activar brújula para autorizarla.'
      : '';
  }
  $('gpsError').hidden = !state.gpsError;
  $('gpsError').textContent = state.gpsError || '';
  $('gpsNote').hidden = !(state.geoActive && !ble.connected);
  refreshNoFixHint();
  renderWakeLock();
}

function wakeLockSupported() {
  return typeof navigator !== 'undefined' && 'wakeLock' in navigator;
}

function wakeLockStatusText() {
  if (!wakeLockSupported()) {
    return 'No soportado en este navegador; usá Auto-Lock > Nunca o la app Flutter.';
  }
  if (!state.wakeLockEnabled) {
    return 'La pantalla puede apagarse normalmente.';
  }
  if (document.hidden) {
    return 'Se reactiva al volver a la app.';
  }
  if (state.wakeLockError) {
    return state.wakeLockError;
  }
  if (state.wakeLockSentinel) {
    return 'Activo: la pantalla no se apagará.';
  }
  return 'Solicitando permiso al navegador...';
}

function renderWakeLock() {
  const toggle = $('wakeLockToggle');
  if (!toggle) {
    return;
  }
  const supported = wakeLockSupported();
  toggle.checked = state.wakeLockEnabled;
  toggle.disabled = !supported;
  const status = $('wakeLockStatus');
  if (status) {
    status.textContent = wakeLockStatusText();
  }
}

async function setWakeLock(enabled) {
  state.wakeLockEnabled = Boolean(enabled);
  state.wakeLockError = null;
  savePreference('lm_wake_lock_v1', state.wakeLockEnabled);
  if (state.wakeLockEnabled) {
    await acquireWakeLock();
  } else {
    await releaseWakeLock();
  }
  renderWakeLock();
}

async function acquireWakeLock() {
  if (!state.wakeLockEnabled || document.hidden || state.wakeLockSentinel) {
    renderWakeLock();
    return;
  }
  if (!wakeLockSupported()) {
    state.wakeLockError = 'No soportado en este navegador.';
    renderWakeLock();
    return;
  }
  try {
    const sentinel = await navigator.wakeLock.request('screen');
    if (!state.wakeLockEnabled) {
      await sentinel.release().catch(() => {});
      return;
    }
    state.wakeLockSentinel = sentinel;
    state.wakeLockError = null;
    sentinel.addEventListener('release', () => {
      if (state.wakeLockSentinel === sentinel) {
        state.wakeLockSentinel = null;
      }
      renderWakeLock();
    });
  } catch (error) {
    state.wakeLockError =
      error?.name === 'NotAllowedError'
        ? 'El navegador bloqueó el Wake Lock.'
        : 'No se pudo mantener la pantalla encendida.';
  }
  renderWakeLock();
}

async function releaseWakeLock() {
  const sentinel = state.wakeLockSentinel;
  state.wakeLockSentinel = null;
  state.wakeLockError = null;
  if (sentinel) {
    try {
      await sentinel.release();
    } catch (_) {}
  }
  renderWakeLock();
}

function onVisibilityChange() {
  if (!document.hidden && state.apiSession) {
    scheduleGroupSync(500);
  }
  if (!state.wakeLockEnabled) {
    renderWakeLock();
    return;
  }
  if (!document.hidden) {
    acquireWakeLock();
  } else {
    renderWakeLock();
  }
}

function getRouteOrigin(snapshot) {
  if (state.lastFix && Number.isFinite(state.lastFix.lat) && Number.isFinite(state.lastFix.lon)) {
    return state.lastFix;
  }
  const node = snapshot?.status;
  if (node?.hasFix && Number.isFinite(node.lat) && Number.isFinite(node.lon)) {
    return { lat: node.lat, lon: node.lon };
  }
  return null;
}

function renderNearby(snapshot) {
  const list = $('nearbyList');
  if (!list) {
    return;
  }
  const badge = $('nearbyBadge');
  const origin = getRouteOrigin(snapshot);
  const peersWithFix = (snapshot.peers || []).filter(
    (peer) =>
      peer?.id &&
      peer.hasFix &&
      Number.isFinite(peer.lat) &&
      Number.isFinite(peer.lon),
  );
  const peers = filterPeersByView(
    peersWithFix,
    state.nodeView,
    state.nodeGroups,
    state.navTarget,
  );
  setBadge(badge, String(peers.length), origin ? 'info' : 'muted');
  clear(list);
  if (peers.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'nearby-empty';
    empty.textContent =
      peersWithFix.length === 0
        ? 'No hay nodos con fix.'
        : `La vista ${viewLabel(state.nodeView, state.nodeGroups)} no tiene nodos con fix en alcance.`;
    list.append(empty);
    return;
  }
  if (!origin) {
    const empty = document.createElement('p');
    empty.className = 'nearby-empty';
    empty.textContent = 'Activá el GPS o esperá el fix del nodo para calcular distancia y rumbo.';
    list.append(empty);
    return;
  }
  const rows = peers
    .map((peer) => ({
      peer,
      route: routeInfo(origin, peer, state.heading),
    }))
    .sort((a, b) => a.route.distance - b.route.distance);
  for (const { peer, route } of rows) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `nearby-item${state.navTarget === peer.id ? ' nearby-item-active' : ''}`;
    const copy = document.createElement('span');
    copy.className = 'nearby-copy';
    const title = document.createElement('span');
    title.className = 'nearby-title';
    title.textContent = nodeLabel(peer.id);
    const meta = document.createElement('span');
    meta.className = 'nearby-meta';
    const parts = [];
    if (nodeNameFor(state.nodeNames, peer.id)) {
      parts.push(`LM-${peer.id}`);
    }
    const vessel = vesselNameFor(state.nodeNames, peer.id);
    if (vessel) {
      parts.push(vessel);
    }
    parts.push(route.distanceText, route.headingText);
    if (Number.isFinite(state.heading)) {
      parts.push(formatRelative(route.relative));
    }
    if (Number.isFinite(peer.ageS)) {
      parts.push(`hace ${peer.ageS} s`);
    }
    meta.textContent = parts.join(' · ');
    const arrow = document.createElement('span');
    arrow.className = 'nearby-arrow';
    arrow.textContent = '→';
    copy.append(title, meta);
    button.append(copy, arrow);
    button.title = `${title.textContent} · ${meta.textContent}`;
    button.addEventListener('click', () => applyNavTarget(peer.id));
    list.append(button);
  }
}

function renderPeers(snapshot) {
  const peers = snapshot.peers || [];
  const info = freshness(snapshot);
  setBadge($('peersBadge'), String(peers.length), info.peersStale ? 'warn' : 'muted');
  $('peersUpdated').textContent = !snapshot.connected
    ? 'Sin conexión'
    : info.peersStale
      ? `Sin snapshot reciente (${formatAge(info.peersAge)})`
      : snapshot.hubUptimeS
        ? `Red ${formatUptime(snapshot.hubUptimeS)}`
        : 'Sin snapshot';
  const list = $('peersList');
  clear(list);
  if (peers.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'muted small';
    empty.textContent = snapshot.connected
      ? 'Sin peers en la red.'
      : 'Conectá el nodo para ver peers.';
    list.append(empty);
    return;
  }
  const ownHasFix = Boolean(state.lastFix) || Boolean(snapshot.status?.hasFix);
  const ownLat = state.lastFix?.lat ?? snapshot.status?.lat;
  const ownLon = state.lastFix?.lon ?? snapshot.status?.lon;
  for (const peer of peers) {
    const item = document.createElement('div');
    item.className = `peer-item${peer.hasFix ? ' peer-fix' : ''}`;
    const copy = document.createElement('div');
    copy.className = 'peer-copy';
    const title = document.createElement('div');
    title.className = 'peer-title';
    title.textContent = peer.id ? nodeLabel(peer.id) : '—';
    const sub = document.createElement('p');
    sub.className = 'peer-sub';
    const parts = [];
    if (peer.id && nodeNameFor(state.nodeNames, peer.id)) {
      parts.push(`LM-${peer.id}`);
    }
    const vessel = peer.id ? vesselNameFor(state.nodeNames, peer.id) : '';
    if (vessel) {
      parts.push(vessel);
    }
    parts.push(
      sourceName(peer.gpsSource),
      `${peer.satellites} sat`,
      `LoRa ${peer.rssi} dBm`,
      `edad ${peer.ageS} s`,
    );
    if (peer.hasFix && ownHasFix && Number.isFinite(ownLat) && Number.isFinite(ownLon)) {
      const distance = formatDistance(ownLat, ownLon, peer.lat, peer.lon);
      if (distance) {
        parts.push(distance);
      }
      const bearing = bearingDegrees(ownLat, ownLon, peer.lat, peer.lon);
      if (Number.isFinite(bearing)) {
        parts.push(`rumbo ${formatHeading(bearing)}`);
        if (Number.isFinite(state.heading)) {
          parts.push(
            `desvío ${formatRelative(relativeBearing(bearing, state.heading))}`,
          );
        }
      }
    }
    sub.textContent = parts.join(' · ');
    copy.append(title, sub);
    const coords = document.createElement('div');
    coords.className = 'peer-coords';
    coords.textContent = peer.hasFix
      ? `${peer.lat.toFixed(4)}\n${peer.lon.toFixed(4)}`
      : 'sin fix';
    item.append(copy, coords);
    list.append(item);
  }
}

function persistNodeGroups() {
  savePreference(NODE_GROUPS_KEY, state.nodeGroups);
}

function getGroupEditorDirty() {
  if (!state.groupEditingId) {
    return false;
  }
  const group = findGroup(state.nodeGroups, state.groupEditingId);
  if (!group) {
    return false;
  }
  return isGroupDraftDirty(group, {
    name: state.groupDraftName,
    nodeIds: [...state.groupDraftNodeIds],
  });
}

function confirmDiscardGroupDraft(action) {
  if (!getGroupEditorDirty()) {
    return true;
  }
  return window.confirm(
    `Hay cambios sin guardar en el grupo. ¿Querés descartarlos y ${action}?`,
  );
}

function onBeforeUnload(event) {
  if (!getGroupEditorDirty()) {
    return;
  }
  event.preventDefault();
  event.returnValue = '';
}

function updateGroupDirtyUi() {
  const dirty = getGroupEditorDirty();
  const editor = document.querySelector('[data-group-editor]');
  if (editor) {
    const badge = editor.querySelector('[data-group-dirty-badge]');
    const hint = editor.querySelector('[data-group-dirty-hint]');
    const saveBtn = editor.querySelector('[data-group-save]');
    if (badge) {
      badge.hidden = !dirty;
    }
    if (hint) {
      hint.hidden = !dirty;
    }
    if (saveBtn) {
      saveBtn.disabled = !dirty;
    }
  }
  renderNodeViewControls();
}

function ensureNodeView() {
  const next = normalizeView(state.nodeView, state.nodeGroups);
  if (next !== state.nodeView) {
    state.nodeView = next;
    savePreference(NODE_VIEW_KEY, next);
  }
  return state.nodeView;
}

function setNodeView(value) {
  state.nodeView = normalizeView(value, state.nodeGroups);
  savePreference(NODE_VIEW_KEY, state.nodeView);
  state.nodeViewSignature = '';
  const snapshot = ble.snapshot();
  renderGroups(snapshot, { force: true });
  renderNodeViewControls();
  renderNavigation(snapshot);
  renderMap(snapshot);
  centerMap(true);
}

function onNodeViewChange(event) {
  setNodeView(event.target.value);
}

function renderNodeViewControls() {
  const dirtyGroupId = getGroupEditorDirty() ? state.groupEditingId : null;
  const options = viewOptions(state.nodeGroups).map((option) => {
    if (dirtyGroupId && option.value === formatGroupView(dirtyGroupId)) {
      return { ...option, label: `${option.label} (sin guardar)`, disabled: true };
    }
    return option;
  });
  const signature = `${state.nodeView}|${dirtyGroupId || ''}|${options
    .map((option) => `${option.value}:${option.label}:${option.disabled ? 1 : 0}`)
    .join('|')}`;
  const changed = signature !== state.nodeViewSignature;
  for (const id of ['mapViewSelect', 'rumboViewSelect']) {
    const select = $(id);
    if (!select) {
      continue;
    }
    if (changed) {
      clear(select);
      for (const option of options) {
        const node = document.createElement('option');
        node.value = option.value;
        node.textContent = option.label;
        node.disabled = Boolean(option.disabled);
        select.append(node);
      }
    }
    select.value = state.nodeView;
  }
  state.nodeViewSignature = signature;
}

function renderGroups(snapshot, options = {}) {
  const list = $('groupsList');
  if (!list) {
    return;
  }
  const existingEditor = list.querySelector('[data-group-editor]');
  if (
    state.groupEditingId &&
    !options.force &&
    existingEditor?.dataset.groupEditor === state.groupEditingId
  ) {
    return;
  }
  const peers = (snapshot?.peers || []).filter((peer) => peer?.id);
  setBadge(
    $('groupsBadge'),
    String(state.nodeGroups.length),
    state.nodeGroups.length > 0 ? 'info' : 'muted',
  );
  $('groupsSummary').textContent =
    state.nodeGroups.length > 0
      ? `${state.nodeGroups.length} grupo${state.nodeGroups.length === 1 ? '' : 's'} · vista ${viewLabel(state.nodeView, state.nodeGroups)}`
      : 'Sin grupos. Creá uno para agrupar nodos.';
  clear(list);
  if (state.nodeGroups.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'muted small';
    empty.textContent = 'Todavía no hay grupos.';
    list.append(empty);
    return;
  }
  for (const group of state.nodeGroups) {
    const item = document.createElement('div');
    item.className = `group-item${state.nodeView === formatGroupView(group.id) ? ' group-item-active' : ''}`;
    if (state.groupEditingId === group.id) {
      renderGroupEditor(item, group, peers);
    } else {
      renderGroupRow(item, group);
    }
    list.append(item);
  }
}

function renderGroupRow(item, group) {
  const ownId = currentOwnNodeId();
  const editable = canEditGroup(group, ownId, isCloudSuperAdmin());
  const invitable = canInviteToGroup(group, ownId, isCloudSuperAdmin());
  const head = document.createElement('div');
  head.className = 'group-head';
  const copy = document.createElement('div');
  copy.className = 'group-copy';
  const title = document.createElement('div');
  title.className = 'group-title';
  title.textContent = group.name;
  const meta = document.createElement('p');
  meta.className = 'group-meta';
  const owner =
    group.ownerNodeId && group.ownerNodeId !== ownId
      ? ` · dueño ${nodeLabel(group.ownerNodeId)}`
      : '';
  const memberText =
    group.nodeIds.length > 0
      ? `${group.nodeIds.length} nodo${group.nodeIds.length === 1 ? '' : 's'} · ${group.nodeIds.map((id) => nodeLabel(id)).join(' · ')}`
      : 'Sin nodos';
  meta.textContent = `${memberText}${owner}`;
  copy.append(title, meta);
  head.append(copy);
  if (state.nodeView === formatGroupView(group.id)) {
    const badge = document.createElement('span');
    badge.className = 'badge badge-info';
    badge.textContent = 'EN VISTA';
    head.append(badge);
  }
  const actions = document.createElement('div');
  actions.className = 'group-actions';
  const viewBtn = document.createElement('button');
  viewBtn.type = 'button';
  viewBtn.className = 'btn btn-small';
  viewBtn.textContent = 'Ver';
  viewBtn.disabled = group.nodeIds.length === 0;
  viewBtn.addEventListener('click', () => setNodeView(formatGroupView(group.id)));
  actions.append(viewBtn);
  if (invitable) {
    const inviteBtn = document.createElement('button');
    inviteBtn.type = 'button';
    inviteBtn.className = 'btn btn-small';
    inviteBtn.textContent = 'Invitar';
    inviteBtn.addEventListener('click', () => inviteNodeToGroup(group.id));
    actions.append(inviteBtn);
  }
  if (editable) {
    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'btn btn-small';
    editBtn.textContent = 'Editar';
    editBtn.addEventListener('click', () => startGroupEdit(group.id));
    actions.append(editBtn);
  }
  item.append(head, actions);
}

function renderGroupEditor(item, group, peers) {
  item.dataset.groupEditor = group.id;
  const dirty = isGroupDraftDirty(group, {
    name: state.groupDraftName,
    nodeIds: [...state.groupDraftNodeIds],
  });
  const nameLabel = document.createElement('label');
  nameLabel.className = 'field group-name-field';
  const nameText = document.createElement('span');
  nameText.textContent = 'Nombre';
  const nameInput = document.createElement('input');
  nameInput.type = 'text';
  nameInput.maxLength = 40;
  nameInput.autocomplete = 'off';
  nameInput.value = state.groupDraftName;
  nameInput.addEventListener('input', () => {
    state.groupDraftName = nameInput.value;
    updateGroupDirtyUi();
  });
  nameLabel.append(nameText, nameInput);

  const dirtyBadge = document.createElement('span');
  dirtyBadge.className = 'badge badge-warn group-dirty-badge';
  dirtyBadge.dataset.groupDirtyBadge = '';
  dirtyBadge.textContent = 'SIN GUARDAR';
  dirtyBadge.hidden = !dirty;
  const dirtyHint = document.createElement('p');
  dirtyHint.className = 'group-dirty-hint';
  dirtyHint.dataset.groupDirtyHint = '';
  dirtyHint.textContent = 'Guardá para aplicar los cambios a la vista compartida.';
  dirtyHint.hidden = !dirty;
  const dirtyRow = document.createElement('div');
  dirtyRow.className = 'group-dirty-row';
  dirtyRow.append(dirtyBadge, dirtyHint);

  const members = new Set(group.nodeIds);
  const inRange = new Set();
  for (const peer of peers) {
    const id = normalizeNodeId(peer.id);
    if (id) {
      members.add(id);
      inRange.add(id);
    }
  }
  for (const id of state.groupDraftNodeIds) {
    members.add(id);
  }
  const ids = [...members].filter(Boolean).sort((a, b) => a.localeCompare(b));

  const memberBox = document.createElement('div');
  memberBox.className = 'group-members-box';
  const memberHead = document.createElement('div');
  memberHead.className = 'group-members-head';
  const memberLabel = document.createElement('span');
  memberLabel.textContent = 'Nodos del grupo';
  const memberCount = document.createElement('span');
  memberCount.className = 'badge badge-muted';
  memberCount.textContent = String(state.groupDraftNodeIds.size);
  memberHead.append(memberLabel, memberCount);
  memberBox.append(memberHead);

  if (ids.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'muted small';
    empty.textContent = 'Sin nodos disponibles. Podés agregar uno por ID.';
    memberBox.append(empty);
  } else {
    for (const id of ids) {
      const option = document.createElement('label');
      option.className = 'group-member';
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.value = id;
      checkbox.checked = state.groupDraftNodeIds.has(id);
      checkbox.addEventListener('change', () => {
        if (checkbox.checked) {
          if (state.groupDraftNodeIds.size >= MAX_GROUP_MEMBERS) {
            checkbox.checked = false;
            toast(`Máximo ${MAX_GROUP_MEMBERS} nodos por grupo.`);
            return;
          }
          state.groupDraftNodeIds.add(id);
        } else {
          state.groupDraftNodeIds.delete(id);
        }
        memberCount.textContent = String(state.groupDraftNodeIds.size);
        updateGroupDirtyUi();
      });
      const copy = document.createElement('span');
      copy.className = 'group-member-copy';
      const title = document.createElement('strong');
      title.textContent = nodeLabel(id);
      const subtitle = document.createElement('small');
      const details = [inRange.has(id) ? 'en alcance' : 'guardado'];
      if (nodeNameFor(state.nodeNames, id)) {
        details.unshift(`LM-${id}`);
      }
      subtitle.textContent = details.join(' · ');
      copy.append(title, subtitle);
      option.append(checkbox, copy);
      memberBox.append(option);
    }
  }

  const manual = document.createElement('div');
  manual.className = 'group-manual';
  const idInput = document.createElement('input');
  idInput.type = 'text';
  idInput.maxLength = 16;
  idInput.autocomplete = 'off';
  idInput.placeholder = 'ID de nodo, ej. A608';
  const addBtn = document.createElement('button');
  addBtn.type = 'button';
  addBtn.className = 'btn btn-small';
  addBtn.textContent = 'Agregar';
  const addManual = () => {
    const id = normalizeNodeId(idInput.value);
    if (!id) {
      toast('Ingresá un ID de nodo válido.');
      return;
    }
    if (
      !state.groupDraftNodeIds.has(id) &&
      state.groupDraftNodeIds.size >= MAX_GROUP_MEMBERS
    ) {
      toast(`Máximo ${MAX_GROUP_MEMBERS} nodos por grupo.`);
      return;
    }
    state.groupDraftName = nameInput.value;
    state.groupDraftNodeIds.add(id);
    idInput.value = '';
    renderGroups(ble.snapshot(), { force: true });
    updateGroupDirtyUi();
    toast(`Nodo ${nodeLabel(id)} agregado. Guardá el grupo para aplicarlo.`);
  };
  addBtn.addEventListener('click', addManual);
  idInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      addManual();
    }
  });
  manual.append(idInput, addBtn);

  const actions = document.createElement('div');
  actions.className = 'group-actions';
  const saveBtn = document.createElement('button');
  saveBtn.type = 'button';
  saveBtn.className = 'btn btn-small btn-primary';
  saveBtn.dataset.groupSave = '';
  saveBtn.textContent = 'Guardar';
  saveBtn.disabled = !dirty;
  saveBtn.addEventListener('click', () => saveGroupEdit(group.id));
  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.className = 'btn btn-small';
  cancelBtn.textContent = 'Cancelar';
  cancelBtn.addEventListener('click', cancelGroupEdit);
  const deleteBtn = document.createElement('button');
  deleteBtn.type = 'button';
  deleteBtn.className = 'btn btn-small btn-danger';
  deleteBtn.textContent = 'Eliminar';
  deleteBtn.addEventListener('click', () => deleteGroupById(group.id));
  actions.append(saveBtn, cancelBtn, deleteBtn);

  item.append(nameLabel, dirtyRow, memberBox, manual, actions);
}

function startGroupEdit(id) {
  const group = findGroup(state.nodeGroups, id);
  if (!group) {
    return;
  }
  if (!canEditGroup(group, currentOwnNodeId(), isCloudSuperAdmin())) {
    toast('Solo el dueño del grupo puede editarlo.');
    return;
  }
  if (!confirmDiscardGroupDraft(`editar el grupo ${group.name}`)) {
    return;
  }
  state.groupEditingId = group.id;
  state.groupDraftName = group.name;
  state.groupDraftNodeIds = new Set(group.nodeIds);
  renderGroups(ble.snapshot(), { force: true });
}

function cancelGroupEdit() {
  if (!confirmDiscardGroupDraft('cancelar la edición')) {
    return;
  }
  state.groupEditingId = null;
  state.groupDraftName = '';
  state.groupDraftNodeIds = new Set();
  render();
}

function saveGroupEdit(id) {
  if (!getGroupEditorDirty()) {
    toast('No hay cambios para guardar.');
    return;
  }
  try {
    state.nodeGroups = updateGroup(state.nodeGroups, id, {
      name: state.groupDraftName,
      nodeIds: [...state.groupDraftNodeIds],
    });
    persistNodeGroups();
    const updated = findGroup(state.nodeGroups, id);
    if (updated) {
      state.groupQueue = queueGroupUpsert(state.groupQueue, updated);
      saveQueue(state.groupQueue);
      scheduleGroupSync();
    }
    state.groupEditingId = null;
    state.groupDraftName = '';
    state.groupDraftNodeIds = new Set();
    ensureNodeView();
    toast('Grupo guardado.');
    render();
  } catch (error) {
    toast(error?.message || 'No se pudo guardar el grupo.');
  }
}

function deleteGroupById(id) {
  const group = findGroup(state.nodeGroups, id);
  if (!group) {
    return;
  }
  if (!canEditGroup(group, currentOwnNodeId(), isCloudSuperAdmin())) {
    toast('Solo el dueño o super admin puede eliminar el grupo.');
    return;
  }
  if (!window.confirm(`¿Eliminar el grupo ${group.name}?`)) {
    return;
  }
  state.nodeGroups = removeGroup(state.nodeGroups, id);
  state.groupQueue = queueGroupDelete(state.groupQueue, id);
  saveQueue(state.groupQueue);
  persistNodeGroups();
  if (state.groupEditingId === id) {
    state.groupEditingId = null;
    state.groupDraftName = '';
    state.groupDraftNodeIds = new Set();
  }
  ensureNodeView();
  scheduleGroupSync();
  toast('Grupo eliminado.');
  render();
}

function createGroupFromInput() {
  const input = $('groupNameInput');
  if (!confirmDiscardGroupDraft('crear otro grupo')) {
    return;
  }
  try {
    const before = new Set(state.nodeGroups.map((group) => group.id));
    state.nodeGroups = createGroup(state.nodeGroups, input.value, [], {
      ownerNodeId: currentOwnNodeId(),
    });
    persistNodeGroups();
    const created = state.nodeGroups.find((group) => !before.has(group.id));
    input.value = '';
    if (created) {
      state.groupQueue = queueGroupUpsert(state.groupQueue, created);
      saveQueue(state.groupQueue);
      scheduleGroupSync();
      state.groupEditingId = created.id;
      state.groupDraftName = created.name;
      state.groupDraftNodeIds = new Set(created.nodeIds);
    }
    toast('Grupo creado. Agregá nodos.');
    render();
  } catch (error) {
    toast(error?.message || 'No se pudo crear el grupo.');
  }
}

function cloudConfigFromInputs() {
  const urlInput = $('cloudUrlInput');
  const fleetInput = $('cloudFleetCodeInput');
  const secretInput = $('cloudSecretInput');
  return {
    url: normalizeApiUrl(urlInput?.value || state.apiConfig.url),
    fleetCode: String(fleetInput?.value ?? state.apiConfig.fleetCode).trim(),
    enrollSecret: String(
      secretInput?.value ?? state.apiConfig.enrollSecret,
    ).trim(),
  };
}

function cloudConfigReady(config = state.apiConfig) {
  return Boolean(
    config.url &&
      config.fleetCode &&
      config.enrollSecret.length >= 6,
  );
}

function isCloudApprover() {
  return ['approver', 'super_admin'].includes(state.remoteNode?.role);
}

function isCloudSuperAdmin() {
  return state.remoteNode?.role === 'super_admin';
}

function renderCloud() {
  const urlInput = $('cloudUrlInput');
  const fleetInput = $('cloudFleetCodeInput');
  const secretInput = $('cloudSecretInput');
  const status = $('cloudStatus');
  const badge = $('cloudBadge');
  const hint = $('cloudHint');
  if (!status || !badge) {
    return;
  }
  if (urlInput && document.activeElement !== urlInput) {
    urlInput.value = state.apiConfig.url || '';
  }
  if (fleetInput && document.activeElement !== fleetInput) {
    fleetInput.value = state.apiConfig.fleetCode || '';
  }
  if (secretInput && document.activeElement !== secretInput) {
    secretInput.value = state.apiConfig.enrollSecret || '';
  }

  const nodeId = currentOwnNodeId();
  let label = 'Sin configurar';
  let kind = 'muted';
  if (!cloudConfigReady()) {
    label = 'Configuración incompleta';
  } else if (!nodeId) {
    label = 'Conectá un nodo por BLE';
    kind = 'warn';
  } else if (state.cloudBusy) {
    label = 'Conectando...';
    kind = 'info';
  } else if (!state.apiSession) {
    label = 'Listo para conectar';
    kind = 'info';
  } else if (state.syncInFlight || state.syncStatus === 'syncing') {
    label = 'Sincronizando...';
    kind = 'info';
  } else if (state.syncStatus === 'error') {
    label = 'Error de sincronización';
    kind = 'error';
  } else if (state.remoteNode?.status === 'pending') {
    label = 'Nodo pendiente de aprobación';
    kind = 'warn';
  } else if (state.remoteNode?.status === 'rejected') {
    label = 'Nodo rechazado';
    kind = 'error';
  } else if (state.remoteNode?.status === 'approved') {
    label = `Sincronizado · ${state.lastSyncAt ? formatTime(state.lastSyncAt) : 'ahora'}`;
    kind = 'ok';
  } else {
    label = `Conectado como LM-${state.apiSession.nodeId}`;
    kind = 'info';
  }
  status.textContent = label;
  badge.textContent = kind === 'ok' ? 'ON' : kind === 'error' ? '!' : kind === 'warn' ? 'PEND' : 'OFF';
  badge.className = `badge badge-${kind}`;

  if (hint) {
    if (!cloudConfigReady()) {
      hint.textContent = 'Completá URL, código de flota y secreto del nodo.';
    } else if (!nodeId) {
      hint.textContent = 'Conectá el nodo por BLE para enrolarlo y sincronizar grupos.';
    } else if (state.syncStatus === 'error' && state.syncError) {
      hint.textContent = state.syncError;
    } else if (state.remoteNode?.status === 'pending') {
      hint.textContent = 'Un aprobador debe habilitar este nodo desde Administración de nodos.';
    } else if (state.groupQueue.length > 0) {
      hint.textContent = `${state.groupQueue.length} cambio${state.groupQueue.length === 1 ? '' : 's'} pendiente${state.groupQueue.length === 1 ? '' : 's'} de sincronizar.`;
    } else {
      hint.textContent = 'La nube conserva los grupos aunque este nodo esté desconectado.';
    }
  }
}

const NODE_CLOUD_WIFI_LABELS = [
  'WiFi apagado',
  'WiFi conectando',
  'WiFi conectado',
  'WiFi con error',
];
const NODE_CLOUD_STATE_LABELS = [
  'nube desactivada',
  'conectando',
  'pendiente',
  'sincronizada',
  'error',
  'token inválido',
];
const NODE_CLOUD_NODE_STATUS_LABELS = [
  'desconocido',
  'pendiente',
  'aprobado',
  'rechazado',
];
const NODE_CLOUD_ROLE_LABELS = ['miembro', 'aprobador', 'super admin'];

function renderNodeCloud(snapshot = ble.snapshot()) {
  const status = $('nodeCloudStatus');
  const badge = $('nodeCloudBadge');
  const hint = $('nodeCloudHint');
  const configBtn = $('nodeCloudConfigBtn');
  const clearBtn = $('nodeCloudClearBtn');
  if (!status || !badge) {
    return;
  }

  const ssidInput = $('nodeWifiSsidInput');
  if (ssidInput && document.activeElement !== ssidInput) {
    ssidInput.value = state.nodeWifiSsid || '';
  }

  const cloud = snapshot.cloudStatus;
  let label = 'Sin estado del nodo';
  let kind = 'muted';
  if (!snapshot.supported) {
    label = 'BLE no disponible';
  } else if (!snapshot.connected) {
    label = 'Sin BLE';
  } else if (!snapshot.cloudStatusReady || !cloud) {
    label = 'Firmware sin estado de nube';
    kind = 'warn';
  } else if (cloud.cloudState === 3) {
    label = `${nodeLabel(cloud.nodeId)} · sincronizado · rev ${cloud.revision}`;
    kind = 'ok';
  } else if (cloud.cloudState === 2) {
    label = `${nodeLabel(cloud.nodeId)} · pendiente de aprobación`;
    kind = 'warn';
  } else if (cloud.cloudState === 5) {
    label = `${nodeLabel(cloud.nodeId)} · token vencido`;
    kind = 'error';
  } else if (cloud.cloudState === 4) {
    label = `${nodeLabel(cloud.nodeId)} · error de nube`;
    kind = 'error';
  } else if (cloud.cloudState === 1) {
    label = `${nodeLabel(cloud.nodeId)} · conectando`;
    kind = 'info';
  } else {
    label = `${nodeLabel(cloud.nodeId)} · sin configurar`;
  }
  status.textContent = label;
  setBadge(
    badge,
    kind === 'ok'
      ? 'ON'
      : kind === 'error'
        ? '!'
        : kind === 'warn'
          ? 'PEND'
          : kind === 'info'
            ? '...'
            : 'OFF',
    kind,
  );

  const canSend = Boolean(snapshot.connected && snapshot.cloudReady);
  if (configBtn) {
    configBtn.disabled = !canSend;
  }
  if (clearBtn) {
    clearBtn.disabled = !canSend;
  }

  if (!hint) {
    return;
  }
  if (!snapshot.supported) {
    hint.textContent = 'Este navegador no expone Bluetooth.';
    return;
  }
  if (!snapshot.connected) {
    hint.textContent =
      'Conectá el nodo por BLE. El nodo usa la URL, flota y secreto de la tarjeta anterior.';
    return;
  }
  if (!snapshot.cloudReady) {
    hint.textContent = 'Este firmware no permite configurar la nube por BLE.';
    return;
  }
  if (!cloud) {
    hint.textContent = 'Esperando el estado de nube del nodo...';
    return;
  }

  if (cloud.error) {
    hint.textContent = `Nodo: ${cloud.error}`;
    return;
  }
  const parts = [
    NODE_CLOUD_WIFI_LABELS[cloud.wifiState] || `WiFi ${cloud.wifiState}`,
    NODE_CLOUD_STATE_LABELS[cloud.cloudState] || `nube ${cloud.cloudState}`,
    `nodo ${NODE_CLOUD_NODE_STATUS_LABELS[cloud.nodeStatus] || cloud.nodeStatus}`,
    `rol ${NODE_CLOUD_ROLE_LABELS[cloud.nodeRole] || cloud.nodeRole}`,
    `${cloud.groups} grupo${cloud.groups === 1 ? '' : 's'}`,
    `${cloud.invitations} invitación${cloud.invitations === 1 ? '' : 'es'}`,
  ];
  if (cloud.lastSyncAgeS > 0) {
    parts.push(`última sync hace ${formatAge(cloud.lastSyncAgeS * 1000)}`);
  }
  hint.textContent = parts.join(' · ');
}

function nodeCloudPayload() {
  const ssid = String($('nodeWifiSsidInput')?.value || '').trim();
  const password = String($('nodeWifiPassInput')?.value || '');
  const apiConfig = cloudConfigFromInputs();
  const payload = {};
  if (ssid) {
    payload.wifiSsid = ssid;
    payload.wifiPass = password;
  }
  if (cloudConfigReady(apiConfig)) {
    payload.url = apiConfig.url;
    payload.fleetCode = apiConfig.fleetCode;
    payload.enrollSecret = apiConfig.enrollSecret;
  }
  return { payload, ssid, apiConfig };
}

async function configureNodeCloud() {
  if (!ble.connected || !ble.cloudReady) {
    toast('Conectá un nodo por BLE con soporte de nube.');
    return;
  }
  const { payload, ssid, apiConfig } = nodeCloudPayload();
  if (!payload.wifiSsid && !payload.url) {
    toast('Cargá el WiFi del nodo o completá URL, flota y secreto.');
    return;
  }
  const sent = await ble.writeCloudConfig(payload);
  if (!sent) {
    toast(ble.error || 'No se pudo configurar el nodo.');
    return;
  }
  if (payload.url && cloudConfigReady(apiConfig)) {
    state.apiConfig = apiConfig;
    saveApiConfig(apiConfig);
    api.setBaseUrl(apiConfig.url);
    renderCloud();
  }
  if (ssid) {
    state.nodeWifiSsid = ssid;
    savePreference(NODE_WIFI_SSID_KEY, ssid);
    const passInput = $('nodeWifiPassInput');
    if (passInput) {
      passInput.value = '';
    }
    toast('WiFi y nube enviados al nodo.');
  } else {
    toast('Configuración de nube enviada al nodo.');
  }
  renderNodeCloud(ble.snapshot());
}

async function clearNodeCloudConfig() {
  if (!ble.connected || !ble.cloudReady) {
    toast('Conectá un nodo por BLE con soporte de nube.');
    return;
  }
  if (
    !window.confirm(
      '¿Borrar WiFi, servidor, flota, secreto y token guardados en el nodo?',
    )
  ) {
    return;
  }
  if (await ble.writeCloudConfig({ clear: true })) {
    state.nodeWifiSsid = '';
    savePreference(NODE_WIFI_SSID_KEY, '');
    const passInput = $('nodeWifiPassInput');
    if (passInput) {
      passInput.value = '';
    }
    toast('Configuración borrada del nodo.');
    renderNodeCloud(ble.snapshot());
  } else {
    toast(ble.error || 'No se pudo borrar la configuración.');
  }
}

function uploadLocalGroups() {
  const ownId = currentOwnNodeId();
  let queue = state.groupQueue;
  for (const group of state.nodeGroups) {
    if (group.ownerNodeId && group.ownerNodeId !== ownId) {
      continue;
    }
    queue = queueGroupUpsert(queue, group);
  }
  state.groupQueue = queue;
  saveQueue(state.groupQueue);
}

async function connectCloud({ manual = false } = {}) {
  if (state.cloudBusy) {
    return false;
  }
  const config = cloudConfigFromInputs();
  if (!cloudConfigReady(config)) {
    if (manual) {
      toast('Completá URL, código de flota y secreto del nodo.');
    }
    return false;
  }
  saveApiConfig(config);
  state.apiConfig = config;
  api.setBaseUrl(config.url);
  const nodeId = currentOwnNodeId();
  if (!nodeId) {
    if (manual) {
      toast('Conectá el nodo por BLE antes de conectar la nube.');
    }
    return false;
  }
  state.cloudBusy = true;
  state.syncError = '';
  renderCloud();
  let newSession = false;
  try {
    if (!state.apiSession || state.apiSession.nodeId !== nodeId) {
      const result = await api.enroll({
        fleetCode: config.fleetCode,
        nodeId,
        enrollSecret: config.enrollSecret,
        clientId: `web-${nodeId}`,
        platform: 'pwa',
      });
      state.apiSession = {
        token: result.token,
        nodeId: result.node?.id || nodeId,
        fleetId: result.fleet?.id || '',
        revision: Number(result.fleet?.revision) || 0,
        savedAt: new Date().toISOString(),
      };
      state.syncRevision = state.apiSession.revision;
      state.remoteNode = result.node || null;
      newSession = true;
      saveApiSession(state.apiSession);
      api.setToken(state.apiSession.token);
      toast(
        result.node?.status === 'approved'
          ? 'Nube conectada.'
          : 'Nodo enrolado; falta aprobación.',
      );
    }
    state.cloudAutoNode = nodeId;
    state.syncStatus = 'idle';
    if (newSession) {
      uploadLocalGroups();
    }
    await syncGroups({ manual });
    scheduleUplink(1000);
    return true;
  } catch (error) {
    state.syncStatus = 'error';
    state.syncError = error?.message || 'No se pudo conectar.';
    state.cloudAutoNode = '';
    if (manual) {
      toast(state.syncError);
    }
    return false;
  } finally {
    state.cloudBusy = false;
    renderCloud();
  }
}

function maybeAutoConnectCloud() {
  const nodeId = currentOwnNodeId();
  if (!nodeId || state.cloudBusy || !cloudConfigReady()) {
    return;
  }
  if (state.apiSession?.nodeId === nodeId) {
    return;
  }
  if (state.cloudAutoNode === nodeId) {
    return;
  }
  state.cloudAutoNode = nodeId;
  void connectCloud({ manual: false });
}

function forgetCloudToken() {
  if (!state.apiSession) {
    toast('No hay token guardado.');
    return;
  }
  if (!window.confirm('¿Olvidar el token de este nodo? Los grupos locales se conservan.')) {
    return;
  }
  clearApiSession();
  state.apiSession = null;
  state.remoteNode = null;
  state.syncStatus = 'idle';
  state.syncError = '';
  state.cloudAutoNode = '';
  api.setToken('');
  savePreference(
    NODE_GROUPS_KEY,
    normalizeGroups(state.nodeGroups),
  );
  renderCloud();
  toast('Token olvidado. Volvé a conectar para enrolar el nodo.');
}

function scheduleGroupSync(delay = 900) {
  if (!state.apiSession || !state.apiConfig.url) {
    return;
  }
  if (state.syncTimer) {
    clearTimeout(state.syncTimer);
  }
  state.syncTimer = setTimeout(() => {
    state.syncTimer = null;
    void syncGroups({ manual: false });
  }, delay);
}

function scheduleUplink(delay = 15000) {
  if (!state.apiSession || !state.apiConfig.url) {
    return;
  }
  if (state.uplinkTimer) {
    return;
  }
  state.uplinkTimer = setTimeout(() => {
    state.uplinkTimer = null;
    void flushUplink();
  }, delay);
}

async function flushUplink() {
  if (state.uplinkInFlight) {
    return false;
  }
  if (!state.apiSession || !state.apiConfig.url) {
    return false;
  }
  if (uplink.pending === 0) {
    return false;
  }
  api.setBaseUrl(state.apiConfig.url);
  api.setToken(state.apiSession.token);
  state.uplinkInFlight = true;
  try {
    await uplink.flush(api);
    if (uplink.pending > 0) {
      scheduleUplink(2000);
    }
    return true;
  } catch (_) {
    return false;
  } finally {
    state.uplinkInFlight = false;
  }
}

async function syncGroups({ manual = false } = {}) {
  if (state.syncInFlight) {
    if (manual) {
      toast('Ya hay una sincronización en curso.');
    }
    return false;
  }
  if (!state.apiSession || !state.apiConfig.url) {
    if (manual) {
      toast('Configurá y conectá la nube primero.');
    }
    return false;
  }
  api.setBaseUrl(state.apiConfig.url);
  api.setToken(state.apiSession.token);
  state.syncInFlight = true;
  state.syncStatus = 'syncing';
  state.syncError = '';
  renderCloud();
  const queue = state.groupQueue;
  try {
    const result = await api.sync({
      sinceRevision: state.syncRevision,
      ops: queue,
    });
    state.syncRevision = Number(result.revision) || state.syncRevision;
    state.groupQueue = removeAppliedOps(queue, result);
    saveQueue(state.groupQueue);
    state.remoteNode = result.node || state.remoteNode;
    if (result.node?.status === 'approved') {
      const merged = mergeSnapshot(state.nodeGroups, result, state.groupQueue);
      state.nodeGroups = merged.groups;
      state.invitations = merged.invitations;
      state.pendingNodes = merged.pendingNodes;
      state.fleetNodes = merged.nodes;
      persistNodeGroups();
      ensureNodeView();
    } else {
      state.invitations = [];
      state.pendingNodes = [];
      state.fleetNodes = [];
    }
    state.apiSession = {
      ...state.apiSession,
      revision: state.syncRevision,
      savedAt: new Date().toISOString(),
    };
    saveApiSession(state.apiSession);
    state.syncStatus = 'ok';
    state.lastSyncAt = new Date().toISOString();
    if (result.errors?.length) {
      state.syncError = result.errors[0].message || '';
    }
    renderGroups(ble.snapshot(), { force: true });
    renderInvitations();
    renderAdminNodes();
    renderNodeViewControls();
    if (manual) {
      toast(
        state.remoteNode?.status === 'approved'
          ? 'Grupos sincronizados.'
          : 'Nodo pendiente de aprobación.',
      );
    }
    return true;
  } catch (error) {
    state.syncStatus = 'error';
    state.syncError = error?.message || 'No se pudo sincronizar.';
    if (error?.status === 401) {
      clearApiSession();
      state.apiSession = null;
      state.cloudAutoNode = '';
      api.setToken('');
    }
    if (manual || error?.status === 401) {
      toast(state.syncError);
    }
    return false;
  } finally {
    state.syncInFlight = false;
    renderCloud();
  }
}

function queueCloudOperation(update, message) {
  try {
    state.groupQueue = update(state.groupQueue);
    saveQueue(state.groupQueue);
    scheduleGroupSync();
    if (message) {
      toast(message);
    }
    renderCloud();
  } catch (error) {
    toast(error?.message || 'No se pudo guardar el cambio.');
  }
}

function renderInvitations() {
  const card = $('invitationsCard');
  const list = $('invitationsList');
  if (!card || !list) {
    return;
  }
  const invitations = Array.isArray(state.invitations) ? state.invitations : [];
  card.hidden = invitations.length === 0;
  setBadge(
    $('invitationsBadge'),
    String(invitations.length),
    invitations.length > 0 ? 'warn' : 'muted',
  );
  $('invitationsSummary').textContent =
    invitations.length > 0
      ? `${invitations.length} invitación${invitations.length === 1 ? '' : 'es'} pendiente${invitations.length === 1 ? '' : 's'}.`
      : 'Sin invitaciones pendientes.';
  clear(list);
  for (const invitation of invitations) {
    const row = document.createElement('div');
    row.className = 'group-item';
    const copy = document.createElement('div');
    copy.className = 'group-copy';
    const title = document.createElement('div');
    title.className = 'group-title';
    title.textContent = invitation.groupName;
    const meta = document.createElement('p');
    meta.className = 'group-meta';
    meta.textContent = `de ${nodeLabel(invitation.ownerNodeId)} · invitó ${nodeLabel(invitation.invitedBy)}`;
    copy.append(title, meta);
    const actions = document.createElement('div');
    actions.className = 'group-actions';
    const accept = document.createElement('button');
    accept.type = 'button';
    accept.className = 'btn btn-small btn-primary';
    accept.textContent = 'Aceptar';
    accept.addEventListener('click', () =>
      respondInvitation(invitation.groupId, MEMBER_ACCEPTED),
    );
    const reject = document.createElement('button');
    reject.type = 'button';
    reject.className = 'btn btn-small';
    reject.textContent = 'Rechazar';
    reject.addEventListener('click', () =>
      respondInvitation(invitation.groupId, MEMBER_REJECTED),
    );
    actions.append(accept, reject);
    row.append(copy, actions);
    list.append(row);
  }
}

function respondInvitation(groupId, status) {
  queueCloudOperation(
    (queue) => queueGroupRespond(queue, groupId, status),
    status === MEMBER_ACCEPTED ? 'Invitación aceptada.' : 'Invitación rechazada.',
  );
}

function renderAdminNodes() {
  const card = $('adminCard');
  const pendingList = $('pendingNodesList');
  const nodesList = $('adminNodesList');
  if (!card || !pendingList || !nodesList) {
    return;
  }
  const show = Boolean(state.apiSession) && isCloudApprover();
  card.hidden = !show;
  if (!show) {
    return;
  }
  const pending = Array.isArray(state.pendingNodes) ? state.pendingNodes : [];
  const ownId = currentOwnNodeId();
  setBadge(
    $('adminBadge'),
    String(pending.length),
    pending.length > 0 ? 'warn' : 'muted',
  );
  $('adminSummary').textContent =
    pending.length > 0
      ? `${pending.length} nodo${pending.length === 1 ? '' : 's'} esperando aprobación.`
      : 'Sin nodos pendientes.';
  clear(pendingList);
  for (const node of pending) {
    const row = document.createElement('div');
    row.className = 'group-item';
    const copy = document.createElement('div');
    copy.className = 'group-copy';
    const title = document.createElement('div');
    title.className = 'group-title';
    title.textContent = nodeLabelWithId(node.id);
    const meta = document.createElement('p');
    meta.className = 'group-meta';
    meta.textContent = `LM-${node.id} · ${node.role}`;
    copy.append(title, meta);
    const actions = document.createElement('div');
    actions.className = 'group-actions';
    const approve = document.createElement('button');
    approve.type = 'button';
    approve.className = 'btn btn-small btn-primary';
    approve.textContent = 'Aprobar';
    approve.addEventListener('click', () => adminNodeAction(node.id, 'approve'));
    const reject = document.createElement('button');
    reject.type = 'button';
    reject.className = 'btn btn-small';
    reject.textContent = 'Rechazar';
    reject.addEventListener('click', () => adminNodeAction(node.id, 'reject'));
    actions.append(approve, reject);
    row.append(copy, actions);
    pendingList.append(row);
  }
  clear(nodesList);
  if (!isCloudSuperAdmin()) {
    return;
  }
  const nodes = (state.fleetNodes || []).filter((node) => node.id !== ownId);
  for (const node of nodes) {
    const row = document.createElement('div');
    row.className = 'group-item';
    const copy = document.createElement('div');
    copy.className = 'group-copy';
    const title = document.createElement('div');
    title.className = 'group-title';
    title.textContent = nodeLabelWithId(node.id);
    const meta = document.createElement('p');
    meta.className = 'group-meta';
    meta.textContent = `${node.status} · ${node.role}`;
    copy.append(title, meta);
    const actions = document.createElement('div');
    actions.className = 'group-actions';
    if (node.status === 'approved' && node.role !== 'super_admin') {
      const roleBtn = document.createElement('button');
      roleBtn.type = 'button';
      roleBtn.className = 'btn btn-small';
      roleBtn.textContent = node.role === 'approver' ? 'Quitar aprobador' : 'Hacer aprobador';
      roleBtn.addEventListener('click', () =>
        adminNodeAction(
          node.id,
          'role',
          node.role === 'approver' ? 'member' : 'approver',
        ),
      );
      const superBtn = document.createElement('button');
      superBtn.type = 'button';
      superBtn.className = 'btn btn-small btn-danger';
      superBtn.textContent = 'Super admin';
      superBtn.addEventListener('click', () => {
        if (
          window.confirm(
            `¿Transferir super admin a ${nodeLabelWithId(node.id)}?`,
          )
        ) {
          adminNodeAction(node.id, 'role', 'super_admin');
        }
      });
      actions.append(roleBtn, superBtn);
    }
    if (actions.childElementCount > 0) {
      row.append(copy, actions);
      nodesList.append(row);
    }
  }
}

async function adminNodeAction(nodeId, action, role = '') {
  if (!state.apiSession) {
    toast('Conectá la nube primero.');
    return;
  }
  api.setBaseUrl(state.apiConfig.url);
  api.setToken(state.apiSession.token);
  try {
    if (action === 'approve') {
      await api.approveNode(nodeId);
    } else if (action === 'reject') {
      await api.rejectNode(nodeId);
    } else if (action === 'role') {
      await api.setNodeRole(nodeId, role);
    }
    await syncGroups({ manual: true });
  } catch (error) {
    toast(error?.message || 'No se pudo completar la acción.');
  }
}

function inviteNodeToGroup(groupId) {
  const group = findGroup(state.nodeGroups, groupId);
  if (!group) {
    return;
  }
  const ownId = currentOwnNodeId();
  if (!canInviteToGroup(group, ownId, isCloudSuperAdmin())) {
    toast('No tenés permiso para invitar a este grupo.');
    return;
  }
  const nodeId = normalizeNodeId(
    window.prompt('ID del nodo a invitar (ej. A608):') || '',
  );
  if (!nodeId) {
    return;
  }
  if (group.nodeIds.includes(nodeId)) {
    toast('Ese nodo ya está en el grupo.');
    return;
  }
  if (group.nodeIds.length >= MAX_GROUP_MEMBERS) {
    toast(`Máximo ${MAX_GROUP_MEMBERS} nodos por grupo.`);
    return;
  }
  queueCloudOperation(
    (queue) => queueGroupInvite(queue, groupId, nodeId),
    `Invitación enviada a ${nodeLabel(nodeId)}.`,
  );
}

function sosTargetPosition(entry) {
  const ack = getTrackEntry(`${entry.message.msgId}:${entry.from}`, 'ACK');
  if (ack) {
    return {
      lat: ack.lat,
      lon: ack.lon,
      accuracy: ack.accuracy,
      altitude: ack.altitude,
      confirmed: true,
      ack,
    };
  }
  return {
    lat: entry.lat,
    lon: entry.lon,
    accuracy: entry.accuracy,
    altitude: entry.altitude,
    confirmed: false,
    ack: null,
  };
}

function findNavTarget(snapshot) {
  if (!state.navTarget) {
    return null;
  }
  if (state.navTarget.startsWith('sos:')) {
    const entry = getSosEntries().find((item) => item.key === state.navTarget);
    if (!entry || entry.canceled) {
      return null;
    }
    const position = sosTargetPosition(entry);
    const age = Date.parse(position.ack?.sentAt || entry.sentAt);
    return {
      id: entry.key,
      from: entry.from,
      isSos: true,
      confirmed: position.confirmed,
      hasFix: true,
      lat: position.lat,
      lon: position.lon,
      text: entry.text,
      fixAgeMs: Number.isFinite(age) ? Date.now() - age : null,
    };
  }
  if (state.navTarget.startsWith('track:')) {
    const entry = findTrackTargetEntry(state.navTarget);
    if (!entry) {
      return null;
    }
    const age = Date.parse(entry.sentAt);
    return {
      id: state.navTarget,
      from: entry.peerId,
      isTrack: true,
      hasFix: true,
      lat: entry.lat,
      lon: entry.lon,
      text: `TRACK ${entry.reqId}`,
      fixAgeMs: Number.isFinite(age) ? Date.now() - age : null,
    };
  }
  if (state.navTarget.startsWith('mob:')) {
    const waypoint = state.mobWaypoint?.id === state.navTarget ? state.mobWaypoint : null;
    if (!waypoint) {
      return null;
    }
    const age = Date.parse(waypoint.createdAt);
    return {
      id: waypoint.id,
      from: 'MOB',
      isWaypoint: true,
      hasFix: true,
      lat: waypoint.lat,
      lon: waypoint.lon,
      text: 'MOB · posición fijada',
      fixAgeMs: Number.isFinite(age) ? Date.now() - age : null,
    };
  }
  if (state.navTarget.startsWith('filetrack:')) {
    return getFileTrackNavTarget();
  }
  return (snapshot.peers || []).find((peer) => peer.id === state.navTarget) || null;
}

function navOptionLabel(id, peers, origin) {
  if (id.startsWith('sos:')) {
    const entry = getSosEntries().find((item) => item.key === id);
    if (!entry) {
      return 'SOS · sin datos';
    }
    return `SOS ${nodeLabel(entry.from)} · ${formatCoords(entry)}${entry.canceled ? ' · cancelado' : ''}`;
  }
  if (id.startsWith('track:')) {
    const entry = findTrackTargetEntry(id);
    return entry
      ? `TRACK ${nodeLabel(entry.peerId)} · ${formatCoords(entry)}`
      : 'TRACK · sin datos';
  }
  if (id.startsWith('mob:')) {
    const waypoint = state.mobWaypoint?.id === id ? state.mobWaypoint : null;
    return waypoint ? `MOB · ${formatCoords(waypoint)}` : 'MOB · sin datos';
  }
  if (id.startsWith('filetrack:')) {
    const t = state.activeTrack?.id === id.slice(10) ? state.activeTrack : null;
    return t ? `Track · ${t.name}` : 'Track · sin datos';
  }
  const peer = peers.find((item) => item.id === id);
  return peer ? peerOptionLabel(peer, origin) : `${nodeLabel(id)} · sin datos`;
}

function formatCoords(point) {
  if (!point || !Number.isFinite(point.lat) || !Number.isFinite(point.lon)) {
    return '—';
  }
  return `${point.lat.toFixed(5)}, ${point.lon.toFixed(5)}`;
}

function formatFixAge(value) {
  const ms = Number(value);
  if (!Number.isFinite(ms)) {
    return '—';
  }
  const seconds = Math.max(0, Math.round(ms / 1000));
  return seconds === 0 ? 'ahora' : `hace ${seconds} s`;
}

function peerOptionLabel(peer, origin) {
  const parts = [nodeLabel(peer.id), sourceName(peer.gpsSource)];
  const vessel = vesselNameFor(state.nodeNames, peer.id);
  if (vessel) {
    parts.push(vessel);
  }
  const route = routeInfo(origin, peer, null);
  if (route.distanceText) {
    parts.push(route.distanceText, route.headingText);
  }
  parts.push(formatFixAge(peer.fixAgeMs));
  return parts.join(' · ');
}

function navRoute(label, origin, target, heading, primary) {
  const route = routeInfo(origin, target, heading);
  const item = document.createElement('div');
  item.className = `nav-route${primary ? ' nav-route-primary' : ''}`;
  const title = document.createElement('strong');
  title.textContent = label;
  const value = document.createElement('span');
  if (!route.distanceText) {
    value.textContent = 'Sin posición';
  } else {
    const parts = [route.distanceText, route.headingText];
    if (Number.isFinite(route.relative)) {
      parts.push(route.relativeText);
    }
    value.textContent = parts.join(' · ');
  }
  item.append(title, value);
  return item;
}

function renderNavigation(snapshot) {
  const peers = (snapshot.peers || []).filter((peer) => peer && peer.id);
  const sosEntries = getSosEntries();
  const select = $('navTargetSelect');
  if (state.navTarget?.startsWith('sos:')) {
    const entry = sosEntries.find((item) => item.key === state.navTarget);
    if (!entry || entry.canceled) {
      state.navTarget = '';
      savePreference('lm_nav_target_v1', '');
    }
  }
  if (
    state.navTarget?.startsWith('mob:') &&
    state.mobWaypoint?.id !== state.navTarget
  ) {
    state.navTarget = '';
    savePreference('lm_nav_target_v1', '');
  }
  const ids = peers.map((peer) => peer.id);
  if (state.mobWaypoint?.id && !ids.includes(state.mobWaypoint.id)) {
    ids.push(state.mobWaypoint.id);
  }
  for (const entry of sosEntries) {
    if (!ids.includes(entry.key)) {
      ids.push(entry.key);
    }
  }
  if (state.activeTrack?.id) {
    const ftId = `filetrack:${state.activeTrack.id}`;
    if (!ids.includes(ftId)) ids.push(ftId);
  }
  if (state.navTarget && !ids.includes(state.navTarget)) {
    ids.unshift(state.navTarget);
  }
  const signature = `none|${ids.join('|')}`;
  if (signature !== state.navSignature) {
    state.navSignature = signature;
    clear(select);
    const none = document.createElement('option');
    none.value = '';
    none.textContent = 'Sin objetivo';
    select.append(none);
    for (const id of ids) {
      const option = document.createElement('option');
      option.value = id;
      select.append(option);
    }
  }
  if (state.navTarget === null && peers.length > 0) {
    const activeView = parseView(state.nodeView);
    const candidates =
      activeView.kind === 'target'
        ? peers
        : filterPeersByView(peers, state.nodeView, state.nodeGroups, null);
    if (candidates.length > 0) {
      state.navTarget = candidates[0].id;
      savePreference('lm_nav_target_v1', state.navTarget);
    }
  }
  renderNearby(snapshot);
  for (const option of Array.from(select.options)) {
    option.textContent = option.value
      ? navOptionLabel(option.value, peers, state.lastFix)
      : 'Sin objetivo';
    if (option.value.startsWith('sos:')) {
      const entry = sosEntries.find((item) => item.key === option.value);
      option.disabled = Boolean(entry?.canceled);
    } else {
      option.disabled = false;
    }
  }
  select.value = state.navTarget ?? '';
  select.disabled = ids.length === 0;

  const target = findNavTarget(snapshot);
  const node = snapshot.status;
  const nodePosition =
    node?.hasFix && Number.isFinite(node.lat) && Number.isFinite(node.lon) ? node : null;
  const targetPosition =
    target?.hasFix && Number.isFinite(target.lat) && Number.isFinite(target.lon) ? target : null;
  const route = routeInfo(state.lastFix, targetPosition, state.heading);
  const empty = $('navEmpty');
  const info = $('navInfo');
  clear(info);

  if (!target) {
    setBadge($('navBadge'), 'SIN OBJETIVO', 'muted');
    const hasTargets = ids.length > 0;
    $('navHint').textContent = hasTargets
      ? 'Sin objetivo seleccionado.'
      : 'Sin peers en la red.';
    empty.hidden = false;
    empty.textContent = hasTargets
      ? 'Elegí un objetivo para navegar.'
      : 'Conectá el nodo para ver objetivos disponibles.';
    $('navCompass').classList.add('compass-empty');
    $('navNeedle').style.transform = 'translate(-50%, -100%) rotate(0deg)';
    return;
  }

  empty.hidden = true;
  const label = target.isSos
    ? `SOS ${nodeLabel(target.from)}`
    : target.isTrack
      ? `TRACK ${nodeLabel(target.from)}`
      : target.isWaypoint
        ? 'MOB'
        : target.isFileTrack
          ? `Track ${target.from}`
          : nodeLabel(target.id);
  $('navHint').textContent = !targetPosition
    ? `${label} · sin fix`
    : target.isSos
      ? `${label} · ${formatCoords(targetPosition)}${target.confirmed ? ' · confirmado' : ''}`
      : target.isTrack || target.isWaypoint || target.isFileTrack
        ? `${label} · ${formatCoords(targetPosition)}`
        : `${label} · ${sourceName(target.gpsSource)}`;
  if (!targetPosition) {
    setBadge($('navBadge'), 'SIN FIX', 'warn');
  } else if (!route.distanceText) {
    setBadge($('navBadge'), 'SIN GPS', 'warn');
  } else {
    setBadge($('navBadge'), 'LISTO', 'ok');
  }
  const extraItems = [];
  if (target.isSos) extraItems.push(infoItem('Confirmación', target.confirmed ? 'Recibida' : 'Pendiente'));
  if (target.isWaypoint) extraItems.push(infoItem('Punto', 'Fijado manualmente'));
  if (target.isFileTrack) {
    const p = target.trackProgress;
    if (p) {
      extraItems.push(infoItem('Progreso', `${p.index + 1}/${p.totalPoints} · ${formatMeters(p.doneDistance)} / ${formatMeters(p.totalDistance)}`));
      extraItems.push(infoItem('Restante', formatMeters(p.remainingDistance)));
    }
    if (Number.isFinite(target.trackOffRoute)) {
      extraItems.push(infoItem('Desvío', formatMeters(target.trackOffRoute)));
    }
    if (target.trackCompleted) extraItems.push(infoItem('Estado', 'Track completado'));
  }
  info.append(
    navRoute(`Tu celular → ${label}`, state.lastFix, targetPosition, state.heading, true),
    navRoute(
      node ? `Nodo ${nodeLabel(node.nodeId)} → ${label}` : `Nodo → ${label}`,
      nodePosition,
      targetPosition,
      null,
      false,
    ),
    infoItem('Tu celular', formatCoords(state.lastFix)),
    infoItem('Objetivo', formatCoords(targetPosition)),
    infoItem('Edad fix objetivo', formatFixAge(target.fixAgeMs)),
    ...extraItems,
  );
  if (!state.lastFix) {
    empty.hidden = false;
    empty.textContent = 'Iniciá el GPS del teléfono para calcular el rumbo exacto al objetivo.';
  } else if (!targetPosition) {
    empty.hidden = false;
    empty.textContent = 'El objetivo no tiene fix de posición.';
  }
  const angle = Number.isFinite(state.heading) ? route.relative : route.bearing;
  $('navCompass').classList.toggle('compass-empty', !Number.isFinite(angle));
  $('navNeedle').style.transform = `translate(-50%, -100%) rotate(${Number.isFinite(angle) ? angle : 0}deg)`;
}

function clearPeerLines() {
  for (const line of state.peerLines.values()) {
    line.remove();
  }
  state.peerLines.clear();
}

function renderPeerLines(map, snapshot) {
  const origin = getRouteOrigin(snapshot);
  const peers = filterPeersByView(
    snapshot.peers || [],
    state.nodeView,
    state.nodeGroups,
    state.navTarget,
  );
  if (!origin || peers.length === 0) {
    clearPeerLines();
    return;
  }
  const seen = new Set();
  for (const peer of peers) {
    if (
      !peer?.id ||
      !peer.hasFix ||
      !Number.isFinite(peer.lat) ||
      !Number.isFinite(peer.lon) ||
      peer.id === snapshot.status?.nodeId ||
      peer.id === state.navTarget
    ) {
      continue;
    }
    const key = `peer:${peer.id}`;
    const route = routeInfo(origin, peer, state.heading);
    const latlngs = [
      [origin.lat, origin.lon],
      [peer.lat, peer.lon],
    ];
    let line = state.peerLines.get(key);
    if (!line) {
      line = L.polyline(latlngs, {
        className: 'peer-nav-line',
        color: '#5aa9ff',
        weight: 1.5,
        opacity: 0.42,
        dashArray: '3 7',
      }).addTo(map);
      state.peerLines.set(key, line);
    } else {
      line.setLatLngs(latlngs);
      if (!map.hasLayer(line)) {
        line.addTo(map);
      }
    }
    line.bindTooltip(`${route.distanceText} · ${route.headingText}`, { sticky: true });
    seen.add(key);
  }
  for (const [key, line] of state.peerLines) {
    if (!seen.has(key)) {
      line.remove();
      state.peerLines.delete(key);
    }
  }
}

function renderMap(snapshot) {
  const points = [];
  const ids = new Set();
  const status = snapshot.status;
  const target = findNavTarget(snapshot);
  const addPoint = (point) => {
    if (!point || ids.has(point.id)) {
      return;
    }
    ids.add(point.id);
    points.push(point);
  };
  const addPeerPoint = (peer) => {
    if (
      !peer?.hasFix ||
      !Number.isFinite(peer.lat) ||
      !Number.isFinite(peer.lon) ||
      peer.id === status?.nodeId
    ) {
      return;
    }
    addPoint({
      id: `peer:${peer.id}`,
      kind: 'peer',
      lat: peer.lat,
      lon: peer.lon,
      label: peerOptionLabel(peer, state.lastFix),
    });
  };
  const addSosPoint = (sos) => {
    if (!sos?.isSos || !Number.isFinite(sos.lat) || !Number.isFinite(sos.lon)) {
      return;
    }
    addPoint({
      id: sos.id,
      kind: 'sos',
      lat: sos.lat,
      lon: sos.lon,
      label: `SOS ${nodeLabel(sos.from)} · ${formatCoords(sos)}`,
    });
  };
  const addTrackPoint = (track) => {
    if (!track?.isTrack || !Number.isFinite(track.lat) || !Number.isFinite(track.lon)) {
      return;
    }
    addPoint({
      id: track.id,
      kind: 'track',
      lat: track.lat,
      lon: track.lon,
      label: `TRACK ${nodeLabel(track.from)} · ${formatCoords(track)}`,
    });
  };

  const addWaypointPoint = (waypoint) => {
    if (!waypoint?.isWaypoint || !Number.isFinite(waypoint.lat) || !Number.isFinite(waypoint.lon)) {
      return;
    }
    addPoint({
      id: waypoint.id,
      kind: 'mob',
      lat: waypoint.lat,
      lon: waypoint.lon,
      label: `MOB · ${formatCoords(waypoint)}`,
    });
  };

  if (state.lastFix) {
    addPoint({
      id: 'own',
      kind: 'own',
      lat: state.lastFix.lat,
      lon: state.lastFix.lon,
      label: 'Tu teléfono',
    });
  }
  if (
    status?.hasFix &&
    status.gpsSource !== 2 &&
    Number.isFinite(status.lat) &&
    Number.isFinite(status.lon)
  ) {
    addPoint({
      id: `node:${status.nodeId || 'lm'}`,
      kind: 'node',
      lat: status.lat,
      lon: status.lon,
      label: `Nodo ${nodeLabelWithId(status.nodeId)} · ${sourceName(status.gpsSource)}`,
    });
  }
  if (target?.isSos) {
    addSosPoint(target);
  } else if (target?.isTrack) {
    addTrackPoint(target);
  } else if (target?.isWaypoint) {
    addWaypointPoint(target);
  } else {
    addPeerPoint(target);
  }
  const viewPeers = filterPeersByView(
    snapshot.peers || [],
    state.nodeView,
    state.nodeGroups,
    state.navTarget,
  );
  for (const peer of viewPeers) {
    addPeerPoint(peer);
  }

  state.mapPoints = points;
  const mapNode = $('map');
  const empty = $('mapEmpty');
  const hint = $('mapHint');
  const clearObjects = () => {
    for (const marker of state.mapMarkers.values()) {
      marker.remove();
    }
    state.mapMarkers.clear();
    clearPeerLines();
    if (state.navLine) {
      state.navLine.remove();
      state.navLine = null;
    }
  };
  const map = ensureMap();
  if (!map) {
    clearObjects();
    clearTrackLayers();
    mapNode.hidden = true;
    empty.hidden = false;
    empty.textContent = 'No se pudo cargar el mapa. Revisá la conexión y recargá.';
    hint.textContent = 'El mapa no está disponible.';
    return;
  }

  mapNode.hidden = false;
  empty.hidden = true;
  renderTrackLayers(map);
  renderPeerLines(map, snapshot);
  if (points.length === 0) {
    clearObjects();
    if (state.activeTrack) {
      hint.textContent = `Track ${state.activeTrack.name} · GPS ${state.geoActive ? 'esperando posición' : 'inactivo'}`;
    } else {
      refreshNoFixHint();
    }
    map.invalidateSize();
    centerMap(false);
    return;
  }

  const hintParts = [`${points.length} posición${points.length === 1 ? '' : 'es'} en el mapa`];
  const targetPosition =
    target?.hasFix && Number.isFinite(target.lat) && Number.isFinite(target.lon) ? target : null;
  if (targetPosition) {
    hintParts.push(
      target.isSos
        ? `objetivo SOS ${nodeLabel(target.from)}${target.confirmed ? ' confirmado' : ''}`
        : target.isTrack
          ? `objetivo TRACK ${nodeLabel(target.from)}`
          : target.isWaypoint
            ? 'objetivo MOB fijado'
            : target.isFileTrack
              ? `objetivo track ${target.from}`
              : `objetivo ${nodeLabel(target.id)}`,
    );
  }
  const activeView = parseView(state.nodeView);
  if (activeView.kind === 'all') {
    hintParts.push('todos los nodos con rumbos');
  } else if (activeView.kind === 'group') {
    const group = findGroup(state.nodeGroups, activeView.groupId);
    hintParts.push(
      `grupo ${group?.name || 'sin nombre'} · ${viewPeers.length} nodo${viewPeers.length === 1 ? '' : 's'}`,
    );
    if (
      group &&
      target?.id &&
      !target.isSos &&
      !target.isTrack &&
      !target.isWaypoint &&
      !target.isFileTrack &&
      !group.nodeIds.includes(normalizeNodeId(target.id))
    ) {
      hintParts.push('objetivo fuera del grupo');
    }
  } else {
    hintParts.push('vista objetivo');
  }
  hint.textContent = hintParts.join(' · ');

  const seen = new Set();
  for (const point of points) {
    if (seen.has(point.id)) {
      continue;
    }
    seen.add(point.id);
    let marker = state.mapMarkers.get(point.id);
    if (!marker) {
      marker = L.marker([point.lat, point.lon], {
        icon: markerIcon(point.kind),
      }).addTo(map);
      const tooltip = document.createElement('span');
      tooltip.textContent = point.label;
      marker.bindTooltip(tooltip, { direction: 'top', offset: [0, -8] });
      state.mapMarkers.set(point.id, marker);
    } else {
      marker.setLatLng([point.lat, point.lon]);
      if (typeof marker.setTooltipContent === 'function') {
        marker.setTooltipContent(point.label);
      } else {
        marker.bindTooltip(point.label, { direction: 'top', offset: [0, -8] });
      }
    }
  }
  for (const [id, marker] of state.mapMarkers) {
    if (!seen.has(id)) {
      marker.remove();
      state.mapMarkers.delete(id);
    }
  }

  if (state.lastFix && targetPosition) {
    const route = routeInfo(state.lastFix, targetPosition, state.heading);
    const latlngs = [
      [state.lastFix.lat, state.lastFix.lon],
      [targetPosition.lat, targetPosition.lon],
    ];
    if (!state.navLine) {
      state.navLine = L.polyline(latlngs, {
        className: 'nav-line',
        color: target?.isSos ? '#ff6b6b' : target?.isWaypoint ? '#3ddc97' : '#5aa9ff',
        weight: 3,
        opacity: 0.9,
        dashArray: '7 7',
      }).addTo(map);
    } else {
      state.navLine.setLatLngs(latlngs);
    }
    state.navLine.bindTooltip(`${route.distanceText} · ${route.headingText}`, { sticky: true });
  } else if (state.navLine) {
    state.navLine.remove();
    state.navLine = null;
  }

  map.invalidateSize();
  if (!state.mapHasCentered) {
    centerMap(false);
    state.mapHasCentered = true;
  }
}

function loadMapCenter() {
  const saved = loadPreference(MAP_CENTER_KEY, null);
  if (
    !saved ||
    !Number.isFinite(Number(saved.lat)) ||
    !Number.isFinite(Number(saved.lon)) ||
    !Number.isFinite(Number(saved.zoom))
  ) {
    return null;
  }
  return { lat: Number(saved.lat), lon: Number(saved.lon), zoom: Number(saved.zoom) };
}

function saveMapCenter(map) {
  const center = map.getCenter();
  savePreference(MAP_CENTER_KEY, {
    lat: center.lat,
    lon: center.lng,
    zoom: map.getZoom(),
  });
}

function defaultMapView() {
  if (
    state.lastFix &&
    Number.isFinite(state.lastFix.lat) &&
    Number.isFinite(state.lastFix.lon)
  ) {
    return { center: [state.lastFix.lat, state.lastFix.lon], zoom: 15 };
  }
  const saved = loadMapCenter();
  if (saved) {
    return { center: [saved.lat, saved.lon], zoom: saved.zoom };
  }
  const zone = findZone(state.offlineCatalog, state.activeOfflineZone);
  const bounds = zoneBounds(zone);
  if (bounds) {
    return {
      center: [
        (bounds[0][0] + bounds[1][0]) / 2,
        (bounds[0][1] + bounds[1][1]) / 2,
      ],
      zoom: zone.zoom || DEFAULT_MAP_ZOOM,
    };
  }
  return { center: DEFAULT_MAP_CENTER, zoom: DEFAULT_MAP_ZOOM };
}

function mapNoFixHint() {
  if (!state.geoActive) {
    return 'Sin GPS · mostrando mapa general. Tocá Centrar para activarlo.';
  }
  if (state.gpsError) {
    return `GPS: ${state.gpsError} · mostrando mapa general.`;
  }
  return 'GPS activo · esperando primera posición. Mostrando mapa general.';
}

function refreshNoFixHint() {
  if (state.mapPoints.length > 0) {
    return;
  }
  const hint = $('mapHint');
  const zone = findZone(state.offlineCatalog, state.activeOfflineZone);
  if (hint && !(state.offlineMode && zone)) {
    hint.textContent = mapNoFixHint();
  }
}

function requestMapCenter() {
  centerMap(true);
  if (state.mapPoints.length > 0) {
    return;
  }
  if (!navigator.geolocation) {
    toast('Este navegador no soporta geolocalización');
    return;
  }
  if (!state.geoActive) {
    startGps();
  }
  try {
    navigator.geolocation.getCurrentPosition(
      (position) => {
        onPosition(position);
        centerMap(true);
      },
      (error) => {
        onGeoError(error);
        toast(state.gpsError || 'No se pudo obtener la ubicación');
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 },
    );
  } catch (error) {
    state.gpsError = `GPS: ${error.message || error}`;
    renderGps();
    toast(state.gpsError);
  }
}

function onNetworkStatusChange() {
  if (navigator.onLine && state.onlineLayer && !state.offlineMode) {
    state.mapTileErrors = 0;
    state.mapTileState = 'loading';
    state.onlineLayer.redraw();
  }
  if (navigator.onLine && state.apiSession) {
    scheduleGroupSync(600);
  }
  updateMapAttributionText();
}

function ensureMap() {
  if (state.map) {
    return state.map;
  }
  if (!window.L) {
    return null;
  }
  const map = L.map('map', {
    zoomControl: true,
    attributionControl: false,
    worldCopyJump: true,
  });
  map.on('click', handleMapSurfaceClick);
  map.on('moveend', () => saveMapCenter(map));
  state.onlineLayer = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; OpenStreetMap contributors',
  });
  state.onlineLayer.on('loading', () => {
    state.mapTileErrors = 0;
    state.mapTileState = 'loading';
    updateMapAttributionText();
  });
  state.onlineLayer.on('tileload', () => {
    if (state.mapTileErrors === 0) {
      state.mapTileState = 'ok';
      state.mapTileErrorNotified = false;
      updateMapAttributionText();
    }
  });
  state.onlineLayer.on('tileerror', () => {
    state.mapTileErrors += 1;
    state.mapTileState = 'error';
    updateMapAttributionText();
    if (!state.mapTileErrorNotified) {
      state.mapTileErrorNotified = true;
      toast(
        state.offlineRecords.size > 0
          ? 'No se pudieron cargar los mapas online. Podés activar un mapa offline.'
          : 'No se pudieron cargar los mapas online. Revisá la conexión.',
      );
    }
  });
  state.onlineLayer.on('load', () => {
    state.mapTileState = state.mapTileErrors > 0 ? 'error' : 'ok';
    if (state.mapTileState === 'ok') {
      state.mapTileErrorNotified = false;
    }
    updateMapAttributionText();
  });
  const initial = defaultMapView();
  map.setView(initial.center, initial.zoom);
  state.mapDefaultCentered = true;
  state.map = map;
  applyBasemap();
  if (state.pendingOfflineFit) {
    state.pendingOfflineFit = false;
    fitOfflineZone();
  }
  return map;
}

function centerMap(force = false) {
  const map = ensureMap();
  if (!map) {
    return;
  }
  const points = state.mapPoints;
  const trackLatLngs = (state.activeTrack?.points || []).map((point) => [point.lat, point.lon]);
  if (points.length === 0) {
    if (trackLatLngs.length > 0) {
      if (!force && state.mapHasCentered) {
        return;
      }
      if (trackLatLngs.length === 1) {
        map.setView(trackLatLngs[0], 15);
      } else {
        map.fitBounds(L.latLngBounds(trackLatLngs), { padding: [30, 30], maxZoom: 16 });
      }
      state.mapHasCentered = true;
      return;
    }
    if (!force && state.mapDefaultCentered) {
      return;
    }
    const view = defaultMapView();
    map.setView(view.center, view.zoom);
    state.mapDefaultCentered = true;
    return;
  }
  if (!force && state.mapHasCentered) {
    return;
  }
  const fitPoints = points.map((point) => [point.lat, point.lon]);
  if (state.activeTrack?.id) {
    fitPoints.push(...trackLatLngs);
  }
  if (fitPoints.length === 1) {
    map.setView(fitPoints[0], 15);
    return;
  }
  const bounds = L.latLngBounds(fitPoints);
  map.fitBounds(bounds, { padding: [30, 30], maxZoom: 16 });
}

function markerIcon(kind) {
  return L.divIcon({
    className: 'map-marker',
    html: `<span class="map-pin map-pin-${kind}"></span>`,
    iconSize: [18, 18],
    iconAnchor: [9, 9],
  });
}

function renderEvent(snapshot) {
  $('eventText').textContent = snapshot.lastEvent || 'Listo';
}

function renderChatMeta() {
  const peers = ble.peers.map((peer) => peer.id);
  $('chatMeta').textContent = `${chat.count} mensaje${chat.count === 1 ? '' : 's'}`;
  $('clearChatBtn').disabled = chat.count === 0;
  $('broadcastToggle').checked = state.broadcast;
  $('targetRow').hidden = state.broadcast;
  $('targetHint').hidden = state.broadcast || peers.length > 0;

  const signature = peers.map((id) => `${id}:${nodeLabelWithId(id)}`).join('|');
  if (signature !== state.peerSignature) {
    state.peerSignature = signature;
    const select = $('targetSelect');
    clear(select);
    for (const id of peers) {
      const option = document.createElement('option');
      option.value = id;
      option.textContent = nodeLabelWithId(id);
      select.append(option);
    }
  }
  if (!state.broadcast && !peers.includes(state.target)) {
    state.target = peers[0] ?? null;
  }
  const select = $('targetSelect');
  select.value = state.target ?? '';
  select.disabled = peers.length === 0;

  const input = $('messageInput');
  const bytes = utf8Length(input.value);
  const over = bytes > 180;
  $('byteCounter').textContent = `${bytes} / 180 bytes`;
  $('byteCounter').classList.toggle('error', over);
  $('queueHint').hidden = ble.connected;
  $('sendBtn').disabled =
    !state.nodeIdentity ||
    state.sending ||
    bytes === 0 ||
    over ||
    (!state.broadcast && !state.target);
  $('sendBtn').textContent = state.sending
    ? 'Enviando...'
    : ble.connected
      ? 'Enviar'
      : 'Encolar';
}

function renderTabs() {
  $('monitorTab').classList.toggle('active', state.tab === 'monitor');
  $('mapTab')?.classList.toggle('active', state.tab === 'map');
  $('rumboTab')?.classList.toggle('active', state.tab === 'rumbo');
  $('chatTab')?.classList.toggle('active', state.tab === 'chat');
  const mobActive = Boolean(
    state.mobWaypoint && state.navTarget === state.mobWaypoint.id,
  );
  $('mobBtn')?.classList.toggle('nav-btn-mob-active', mobActive);
  $('mobBtn')?.setAttribute('aria-pressed', String(mobActive));
  const sosAlert = currentSosAlert();
  $('chatTab')?.classList.toggle('nav-btn-chat-alert', Boolean(sosAlert));
  const badge = $('chatBadge');
  if (badge) {
    badge.hidden = state.unread === 0;
    badge.textContent = state.unread > 99 ? '99+' : String(state.unread);
    badge.classList.toggle('nav-badge-danger', Boolean(sosAlert));
  }
}

function renderMessages() {
  const list = $('chatList');
  const shouldScroll = chat.count > state.renderedChatCount;
  state.renderedChatCount = chat.count;
  clear(list);
  if (chat.count === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = ble.connected
      ? 'Todavía no hay mensajes.\nEscribe el primero en el compositor.'
      : 'Podés escribir ahora: el mensaje se guarda y se envía al reconectar el nodo original.';
    list.append(empty);
    return;
  }
  const sosEntries = getSosEntries();
  const sosByKey = new Map(sosEntries.map((entry) => [entry.key, entry]));
  const ordered = [
    ...sosEntries.map((entry) => entry.message),
    ...chat.messages.filter((message) => !sosByKey.has(sosMessageKey(message))),
  ];
  for (const message of ordered) {
    const sos = sosByKey.get(sosMessageKey(message));
    const track = parseTrackText(message.text);
    const sosCancel = parseSosCancelText(message.text);
    const trackKey = track ? trackMessageKey(message, track) : null;
    const item = document.createElement('div');
    item.className = `msg ${message.outgoing ? 'msg-outgoing' : 'msg-incoming'}`;
    if (track) {
      item.classList.add('msg-track');
    }
    if (sosCancel) {
      item.classList.add('msg-sos-cancel');
    }
    if (sos) {
      item.classList.add('msg-sos');
      if (sos.canceled) {
        item.classList.add('msg-sos-cancel');
      }
      item.tabIndex = 0;
      item.setAttribute('role', 'button');
      const open = () => {
        markSosSeen(sos);
        openSosModal(sos);
      };
      item.addEventListener('click', open);
      item.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          open();
        }
      });
    }
    const meta = document.createElement('div');
    meta.className = 'msg-meta';
    const who = document.createElement('span');
    who.textContent = message.outgoing
      ? `Para ${message.broadcast ? 'todos' : nodeLabel(message.to)}`
      : `De ${message.from ? nodeLabel(message.from) : 'peer'}`;
    const time = document.createElement('span');
    time.textContent = formatTime(message.sentAt);
    meta.append(who, time);
    const text = document.createElement('div');
    text.className = 'msg-text';
    text.textContent = message.text;
    const pins = [];
    if (sos) {
      const pin = document.createElement('div');
      pin.className = 'msg-pin';
      pin.textContent = sos.canceled
        ? 'SOS · cancelado'
        : 'SOS · tocá para ver opciones';
      pins.push(pin);
    }
    if (track) {
      const ack = getTrackEntry(trackKey, 'ACK');
      const pin = document.createElement('div');
      pin.className = 'msg-pin track-pin';
      if (track.kind === 'REQ') {
        pin.textContent = message.outgoing
          ? ack
            ? `TRACKREQ ${track.reqId} · confirmado por ${ack.peerId}`
            : `TRACKREQ ${track.reqId} · esperando respuesta`
          : `TRACKREQ ${track.reqId} · ${formatMeters(track.distance)} · ${formatHeading(track.bearing)}`;
      } else {
        pin.textContent = `TRACKACK ${track.reqId} · ${formatMeters(track.distance)} · ${formatHeading(track.bearing)}`;
      }
      pins.push(pin);
    }
    item.append(meta, ...pins, text);
    if (track && !message.outgoing) {
      const button = document.createElement('button');
      button.className = 'btn btn-small btn-track';
      button.type = 'button';
      button.textContent = track.kind === 'REQ' ? 'Trackear' : 'Ver en mapa';
      button.addEventListener('click', () => trackReverse({
        key: trackKey,
        msgId: message.msgId,
        id: `track:${trackKey}:${message.msgId}`,
        peerId: message.from,
        lat: track.lat,
        lon: track.lon,
        accuracy: track.accuracy,
        altitude: track.altitude,
      }));
      item.append(button);
    }
    if (message.outgoing) {
      const status = document.createElement('div');
      status.className = 'msg-status';
      if (message.status === LM_CHAT_STATUS.delivered) {
        status.classList.add('delivered');
        status.textContent = 'Entregado';
      } else if (message.status === LM_CHAT_STATUS.failed) {
        status.classList.add('failed');
        status.textContent = 'Falló';
      } else if (message.status === LM_CHAT_STATUS.pending) {
        status.classList.add('pending');
        status.textContent = `Pendiente · nodo ${message.from ? nodeLabel(message.from) : 'LM'}`;
      } else {
        status.textContent = message.broadcast ? 'Enviado (broadcast)' : 'Enviado';
      }
      item.append(status);
    }
    list.append(item);
  }
  if (state.scrollChatTop) {
    requestAnimationFrame(() => {
      list.scrollTop = 0;
      state.scrollChatTop = false;
    });
  } else if (shouldScroll) {
    requestAnimationFrame(() => {
      list.lastElementChild?.scrollIntoView({ block: 'end', behavior: 'smooth' });
    });
  }
}

function clearMapControlsTimer() {
  if (state.mapControlsTimer) {
    clearTimeout(state.mapControlsTimer);
    state.mapControlsTimer = null;
  }
}

function updateMapControlsUi() {
  const controlsVisible = !state.mapExpanded || state.mapControlsVisible;
  document.body.classList.toggle('map-expanded', state.mapExpanded);
  document.body.classList.toggle('map-controls-hidden', !controlsVisible);
  const head = document.querySelector('#mapCard .card-head');
  if (head) {
    head.inert = !controlsVisible;
    head.setAttribute('aria-hidden', String(!controlsVisible));
  }
  const button = $('mapExpandBtn');
  if (button) {
    button.textContent = state.mapExpanded ? 'Comprimir' : 'Expandir';
    button.setAttribute('aria-expanded', String(state.mapExpanded));
    button.setAttribute('aria-label', state.mapExpanded ? 'Comprimir mapa' : 'Expandir mapa');
    button.inert = !controlsVisible;
    button.setAttribute('aria-hidden', String(!controlsVisible));
  }
}

function hideMapControls() {
  if (!state.mapExpanded) {
    return;
  }
  state.mapControlsVisible = false;
  clearMapControlsTimer();
  updateMapControlsUi();
}

function scheduleMapControlsHide() {
  clearMapControlsTimer();
  if (!state.mapExpanded || !state.mapControlsVisible) {
    return;
  }
  state.mapControlsTimer = setTimeout(hideMapControls, 4000);
}

function showMapControls() {
  if (!state.mapExpanded) {
    return;
  }
  state.mapControlsVisible = true;
  updateMapControlsUi();
  scheduleMapControlsHide();
}

function handleMapSurfaceClick() {
  if (!state.mapExpanded) {
    return;
  }
  if (state.mapControlsVisible) {
    hideMapControls();
  } else {
    showMapControls();
  }
}

function setMapExpanded(expanded) {
  state.mapExpanded = expanded;
  state.mapControlsVisible = !expanded;
  clearMapControlsTimer();
  updateMapControlsUi();
  requestAnimationFrame(() => state.map?.invalidateSize());
}

function toggleMapExpanded() {
  setMapExpanded(!state.mapExpanded);
}

function setTab(tab, updateHash = false) {
  state.tab = tab;
  if (state.offlinePanelOpen) {
    closeOfflinePanel();
  }
  if (tab !== 'map' && state.mapExpanded) {
    setMapExpanded(false);
  }
  document.body.classList.toggle('map-fullscreen', tab === 'map');
  if (tab === 'chat') {
    state.unread = 0;
  }
  if (updateHash) {
    const hash = tab === 'monitor' ? 'config' : tab;
    if (location.hash !== `#${hash}`) {
      history.replaceState(null, '', `#${hash}`);
    }
  }
  const mapView = $('mapView');
  const navView = $('navView');
  $('monitorView').hidden = tab !== 'monitor';
  if (mapView) {
    mapView.hidden = tab !== 'map';
  }
  if (navView) {
    navView.hidden = tab !== 'rumbo';
  }
  $('chatView').hidden = tab !== 'chat';
  renderTabs();
  if (tab === 'chat') {
    renderMessages();
    requestAnimationFrame(() => {
      $('chatList').lastElementChild?.scrollIntoView({ block: 'end' });
    });
  } else {
    requestAnimationFrame(() => {
      state.map?.invalidateSize();
      if (tab === 'map') {
        if (state.offlineMode && state.activeOfflineZone) {
          fitOfflineZone();
        } else if (state.mapPoints.length > 0) {
          centerMap(true);
        } else {
          centerMap(false);
        }
      }
    });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
}

function renderOfflineStatus() {
  const toggle = $('offlineToggle');
  if (toggle) {
    toggle.checked = state.offlineMode;
  }
  const records = [...state.offlineRecords.values()];
  const bytes = records.reduce((total, record) => total + (Number(record.meta?.size) || 0), 0);
  const zone = findZone(state.offlineCatalog, state.activeOfflineZone);
  const active = state.offlineMode && zone ? ` · Activo: ${zone.name}` : '';
  const statusText = `${records.length} mapa${records.length === 1 ? '' : 's'} descargado${records.length === 1 ? '' : 's'} · ${formatBytes(bytes)}${active}`;
  const status = $('offlineStatus');
  if (status) {
    status.textContent = statusText;
  }
  const cardStatus = $('offlineCardStatus');
  if (cardStatus) {
    cardStatus.textContent = statusText;
  }
  const hint = $('mapHint');
  if (hint && state.offlineMode && zone) {
    hint.textContent = `Mapa offline: ${zone.name}`;
  } else {
    refreshNoFixHint();
  }
  updateMapAttributionText();
}

function openOfflinePanel() {
  const panel = $('offlinePanel');
  if (!panel) {
    return;
  }
  state.offlinePanelOpen = true;
  panel.hidden = false;
  renderOfflineStatus();
  renderOfflineCatalog();
}

function closeOfflinePanel() {
  const panel = $('offlinePanel');
  if (!panel) {
    return;
  }
  state.offlinePanelOpen = false;
  panel.hidden = true;
}

function offlineButton(label, handler, disabled = false) {
  const button = document.createElement('button');
  button.className = 'icon-btn';
  button.type = 'button';
  button.textContent = label;
  button.disabled = disabled;
  button.addEventListener('click', handler);
  return button;
}

function renderOfflineCatalog() {
  const container = $('offlineCountries');
  if (!container) {
    return;
  }
  clear(container);
  if (!state.offlineCatalog || !Array.isArray(state.offlineCatalog.countries)) {
    const empty = document.createElement('p');
    empty.className = 'offline-empty';
    empty.textContent = 'Catálogo no disponible.';
    container.append(empty);
    return;
  }
  const filter = normalizeText($('offlineSearch')?.value || '');
  let shown = 0;
  for (const country of state.offlineCatalog.countries) {
    const zones = Array.isArray(country.zones) ? country.zones : [];
    const countryMatch = normalizeText(country.nameEs || country.name).includes(filter);
    if (filter && !countryMatch && !zones.some((zone) => normalizeText(zone.name).includes(filter))) {
      continue;
    }
    shown += 1;
    const zoneFilter = countryMatch ? '' : filter;
    const details = document.createElement('details');
    details.className = 'offline-country';
    if (filter) {
      details.open = true;
    }
    const summary = document.createElement('summary');
    const title = document.createElement('span');
    title.textContent = country.nameEs || country.name;
    const count = document.createElement('span');
    count.className = 'offline-country-count';
    const available = zones.filter((zone) => zone.available).length;
    const downloaded = zones.filter((zone) => state.offlineRecords.has(zone.id)).length;
    count.textContent = downloaded
      ? `${downloaded}/${available || zones.length} descarg.`
      : available
        ? `${available} disp.`
        : `${zones.length} zonas`;
    summary.append(title, count);
    const list = document.createElement('div');
    list.className = 'offline-zones';
    details.append(summary, list);
    details.addEventListener('toggle', () => {
      if (details.open) {
        renderOfflineZones(list, country, zoneFilter);
      }
    });
    if (filter) {
      renderOfflineZones(list, country, zoneFilter);
    }
    container.append(details);
  }
  if (shown === 0) {
    const empty = document.createElement('p');
    empty.className = 'offline-empty';
    empty.textContent = 'Sin resultados.';
    container.append(empty);
  }
}

function renderOfflineZones(container, country, filter = '') {
  clear(container);
  let shown = 0;
  for (const zone of country.zones || []) {
    if (filter && !normalizeText(zone.name).includes(filter)) {
      continue;
    }
    shown += 1;
    const row = document.createElement('div');
    row.className = 'offline-zone';
    const info = document.createElement('div');
    info.className = 'offline-zone-info';
    const name = document.createElement('strong');
    name.textContent = zone.name;
    const meta = document.createElement('small');
    const record = state.offlineRecords.get(zone.id);
    const downloading = state.offlineDownload?.zoneId === zone.id;
    if (downloading) {
      meta.textContent = 'Descargando...';
    } else if (record) {
      meta.textContent = `Descargado · ${formatBytes(record.meta?.size || zone.size || 0)}`;
    } else if (zone.available) {
      meta.textContent = `${formatBytes(zone.size || 0)} · hasta z${zone.maxZoom ?? zone.zoom ?? '?'}`;
    } else {
      meta.textContent = 'No disponible todavía';
    }
    info.append(name, meta);
    if (downloading) {
      const progress = document.createElement('div');
      progress.className = 'offline-progress';
      progress.dataset.progress = zone.id;
      const bar = document.createElement('span');
      progress.append(bar);
      meta.dataset.progressLabel = zone.id;
      info.append(progress);
    }
    const actions = document.createElement('div');
    actions.className = 'offline-zone-actions';
    if (zone.available) {
      if (downloading) {
        actions.append(
          offlineButton('Cancelar', () => state.offlineDownload?.controller.abort()),
        );
      } else if (record) {
        const active = state.activeOfflineZone === zone.id && state.offlineMode;
        actions.append(
          offlineButton(active ? 'Activo' : 'Usar', () => activateOfflineZone(zone.id), active),
          offlineButton('Borrar', () => deleteOfflineZone(zone)),
        );
      } else {
        actions.append(offlineButton('Descargar', () => downloadOfflineZone(zone)));
      }
    } else {
      const badge = document.createElement('span');
      badge.className = 'badge badge-muted';
      badge.textContent = 'Pronto';
      actions.append(badge);
    }
    row.append(info, actions);
    container.append(row);
  }
  if (shown === 0) {
    const empty = document.createElement('p');
    empty.className = 'offline-empty';
    empty.textContent = 'Sin zonas para este filtro.';
    container.append(empty);
  }
}

function findFirstDownloadedZone() {
  return availableZones(state.offlineCatalog).find((zone) => state.offlineRecords.has(zone.id))?.id || null;
}

async function initOfflineMaps() {
  try {
    state.offlineCatalog = await loadCatalog();
  } catch (_) {
    state.offlineCatalog = { countries: [] };
    if (state.offlineMode) {
      state.offlineMode = false;
      savePreference(OFFLINE_MODE_KEY, false);
    }
    renderOfflineStatus();
    renderOfflineCatalog();
    return;
  }
  try {
    const records = await listRegions();
    state.offlineRecords = new Map(records.map((record) => [record.id, record]));
  } catch (_) {
    toast('No se pudieron leer los mapas descargados');
  }
  let active = state.activeOfflineZone;
  if (!active || !state.offlineRecords.has(active)) {
    active = findFirstDownloadedZone();
  }
  state.activeOfflineZone = active;
  savePreference(ACTIVE_REGION_KEY, active);
  if (state.offlineMode && active) {
    await activateOfflineZone(active, { fit: false });
  } else if (state.offlineMode && !active) {
    state.offlineMode = false;
    savePreference(OFFLINE_MODE_KEY, false);
  }
  renderOfflineStatus();
  renderOfflineCatalog();
}

async function activateOfflineZone(zoneId, { setMode = true, fit = true } = {}) {
  const stored = state.offlineRecords.get(zoneId) || await getRegion(zoneId);
  if (!stored?.blob) {
    toast('Ese mapa no está descargado');
    return;
  }
  state.offlineUrl = `./offline/${encodeURIComponent(zoneId)}.pmtiles`;
  state.offlineRecords.set(zoneId, {
    id: zoneId,
    meta: stored.meta || state.offlineRecords.get(zoneId)?.meta || {},
  });
  state.activeOfflineZone = zoneId;
  savePreference(ACTIVE_REGION_KEY, zoneId);
  if (setMode) {
    state.offlineMode = true;
    savePreference(OFFLINE_MODE_KEY, true);
  }
  if (state.map) {
    applyBasemap();
    if (fit) {
      fitOfflineZone();
    }
  } else if (fit) {
    state.pendingOfflineFit = true;
  }
  renderOfflineStatus();
  renderOfflineCatalog();
}

function updateMapAttributionText() {
  const node = $('mapAttributionText');
  if (!node) {
    return;
  }
  const zone = findZone(state.offlineCatalog, state.activeOfflineZone);
  if (state.offlineMode && zone) {
    node.textContent = `${zone.attribution || '© OpenStreetMap contributors · Protomaps'} · Sin conexión requerida`;
    return;
  }
  if (navigator.onLine === false) {
    node.textContent = '© OpenStreetMap contributors · Sin conexión a Internet';
    return;
  }
  if (state.mapTileState === 'error') {
    node.textContent = '© OpenStreetMap contributors · No se pudieron cargar los mapas online';
    return;
  }
  if (state.mapTileState === 'loading') {
    node.textContent = '© OpenStreetMap contributors · Cargando mapa…';
    return;
  }
  node.textContent = '© OpenStreetMap contributors · Mapa online';
}

function updateMapAttribution() {
  updateMapAttributionText();
  const map = state.map;
  if (!map?.attributionControl) {
    return;
  }
  if (state.offlineAttribution) {
    map.attributionControl.removeAttribution(state.offlineAttribution);
    state.offlineAttribution = null;
  }
  if (state.offlineMode && state.offlineUrl && window.protomapsL?.leafletLayer) {
    state.offlineAttribution = '&copy; OpenStreetMap contributors · Protomaps';
    map.attributionControl.addAttribution(state.offlineAttribution);
  }
}

function applyBasemap() {
  const map = state.map;
  if (!map) {
    return;
  }
  if (state.offlineLayer) {
    map.removeLayer(state.offlineLayer);
    state.offlineLayer = null;
  }
  if (state.onlineLayer) {
    map.removeLayer(state.onlineLayer);
  }
  if (state.offlineMode && state.offlineUrl && window.protomapsL?.leafletLayer) {
    state.offlineLayer = window.protomapsL.leafletLayer({
      url: state.offlineUrl,
      flavor: 'light',
      lang: 'es',
    });
    state.offlineLayer.addTo(map);
  } else if (state.onlineLayer) {
    state.onlineLayer.addTo(map);
  }
  updateMapAttribution();
  map.invalidateSize();
}

function fitOfflineZone() {
  const zone = findZone(state.offlineCatalog, state.activeOfflineZone);
  const bounds = zoneBounds(zone);
  if (!state.map || !bounds) {
    return;
  }
  state.map.fitBounds(bounds, {
    padding: [12, 12],
    maxZoom: zone.maxZoom || zone.zoom || 14,
  });
}

async function onOfflineToggle(event) {
  const enabled = event.target.checked;
  if (!enabled) {
    state.offlineMode = false;
    savePreference(OFFLINE_MODE_KEY, false);
    applyBasemap();
    renderOfflineStatus();
    renderOfflineCatalog();
    return;
  }
  let zoneId = state.activeOfflineZone;
  if (!zoneId || !state.offlineRecords.has(zoneId)) {
    zoneId = findFirstDownloadedZone();
  }
  if (!zoneId) {
    event.target.checked = false;
    toast('Descargá un mapa antes de activar el modo offline');
    return;
  }
  await activateOfflineZone(zoneId);
}

function updateOfflineProgress(zoneId, loaded, total) {
  const container = $('offlineCountries');
  if (!container) {
    return;
  }
  const percent = total > 0 ? Math.min(100, Math.max(0, Math.round((loaded / total) * 100))) : 0;
  for (const node of container.querySelectorAll('[data-progress]')) {
    if (node.dataset.progress !== zoneId) {
      continue;
    }
    const bar = node.firstElementChild;
    if (bar) {
      bar.style.width = `${percent}%`;
    }
    node.title = `${formatBytes(loaded)} / ${formatBytes(total)}`;
  }
  for (const node of container.querySelectorAll('[data-progress-label]')) {
    if (node.dataset.progressLabel === zoneId) {
      node.textContent = `Descargando... ${formatBytes(loaded)} / ${formatBytes(total)}`;
    }
  }
}

async function downloadOfflineZone(zone) {
  if (state.offlineDownload) {
    toast('Ya hay una descarga en curso');
    return;
  }
  const controller = new AbortController();
  state.offlineDownload = { zoneId: zone.id, controller };
  renderOfflineCatalog();
  try {
    await downloadRegion(zone, {
      signal: controller.signal,
      onProgress: (loaded, total) => updateOfflineProgress(zone.id, loaded, total),
    });
    state.offlineRecords.set(zone.id, {
      id: zone.id,
      meta: { ...zone, downloadedAt: new Date().toISOString() },
    });
    toast('Mapa offline descargado');
    await activateOfflineZone(zone.id);
  } catch (error) {
    if (error?.name !== 'AbortError') {
      toast(error?.message || 'No se pudo descargar el mapa');
    }
  } finally {
    state.offlineDownload = null;
    renderOfflineStatus();
    renderOfflineCatalog();
  }
}

async function deleteOfflineZone(zone) {
  if (!window.confirm(`¿Borrar ${zone.name} del teléfono?`)) {
    return;
  }
  try {
    await deleteRegion(zone.id);
  } catch (_) {
    toast('No se pudo borrar el mapa');
    return;
  }
  state.offlineRecords.delete(zone.id);
  if (state.activeOfflineZone === zone.id) {
    state.offlineUrl = null;
    const next = findFirstDownloadedZone();
    if (next) {
      await activateOfflineZone(next);
    } else {
      state.activeOfflineZone = null;
      state.offlineMode = false;
      savePreference(ACTIVE_REGION_KEY, null);
      savePreference(OFFLINE_MODE_KEY, false);
      applyBasemap();
    }
  }
  toast('Mapa borrado');
  renderOfflineStatus();
  renderOfflineCatalog();
}

function toggleGps() {
  if (state.geoActive) {
    stopGps();
  } else {
    startGps();
  }
}

async function toggleCompass() {
  if (state.compassActive && !state.compassPending) {
    stopCompass();
    return;
  }
  await startCompass();
}

async function startCompass() {
  if (typeof window.DeviceOrientationEvent === 'undefined') {
    toast('Este navegador no soporta brújula');
    return;
  }
  if (typeof window.DeviceOrientationEvent.requestPermission === 'function') {
    try {
      const permission = await window.DeviceOrientationEvent.requestPermission();
      if (permission !== 'granted') {
        toast('Permiso de brújula denegado');
        return;
      }
    } catch (_) {
      toast('No se pudo activar la brújula');
      return;
    }
  }
  clearCompassPending();
  state.compassActive = true;
  state.headingSource = null;
  attachCompassListeners();
  savePreference('lm_compass_active_v1', true);
  renderGps();
}

function attachCompassListeners() {
  if (state.compassListening) {
    return;
  }
  state.compassListening = true;
  window.addEventListener('deviceorientationabsolute', onOrientation, true);
  window.addEventListener('deviceorientation', onOrientation, true);
}

function clearCompassPending() {
  state.compassPending = false;
  if (state.compassRestoreTimer) {
    clearTimeout(state.compassRestoreTimer);
    state.compassRestoreTimer = null;
  }
}

function restoreCompassSession() {
  if (!loadPreference('lm_compass_active_v1', false)) {
    return;
  }
  if (typeof window.DeviceOrientationEvent === 'undefined') {
    savePreference('lm_compass_active_v1', false);
    return;
  }
  clearCompassPending();
  state.compassActive = true;
  state.compassPending = true;
  state.headingSource = null;
  attachCompassListeners();
  renderGps();
  state.compassRestoreTimer = setTimeout(() => {
    if (!state.compassPending) {
      return;
    }
    renderGps();
    toast('Brújula pendiente: tocá Activar brújula para autorizarla');
  }, 1500);
}

function stopCompass() {
  clearCompassPending();
  state.compassActive = false;
  state.compassListening = false;
  window.removeEventListener('deviceorientationabsolute', onOrientation, true);
  window.removeEventListener('deviceorientation', onOrientation, true);
  state.heading = null;
  state.headingSource = null;
  savePreference('lm_compass_active_v1', false);
  const snapshot = ble.snapshot();
  renderGps();
  renderPeers(snapshot);
  renderNavigation(snapshot);
}

function onOrientation(event) {
  let heading = null;
  if (Number.isFinite(event.webkitCompassHeading)) {
    heading = event.webkitCompassHeading;
  } else if (event.absolute && Number.isFinite(event.alpha)) {
    heading = 360 - event.alpha;
  }
  if (!Number.isFinite(heading)) {
    return;
  }
  state.heading = normalizeHeading(heading);
  state.headingSource = 'compass';
  clearCompassPending();
  const now = Date.now();
  if (now - state.lastHeadingRender < 120) {
    return;
  }
  state.lastHeadingRender = now;
  const snapshot = ble.snapshot();
  renderGps();
  renderPeers(snapshot);
  renderNavigation(snapshot);
}

function startGps() {
  if (!navigator.geolocation) {
    state.gpsError = 'Este navegador no soporta geolocalización';
    state.geoActive = false;
    savePreference('lm_gps_active_v1', false);
    renderGps();
    return;
  }
  if (state.geoWatchId != null) {
    return;
  }
  state.gpsError = null;
  state.geoActive = true;
  savePreference('lm_gps_active_v1', true);
  renderGps();
  try {
    state.geoWatchId = navigator.geolocation.watchPosition(
      onPosition,
      onGeoError,
      { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 },
    );
  } catch (error) {
    state.geoActive = false;
    savePreference('lm_gps_active_v1', false);
    state.gpsError = `GPS: ${error.message || error}`;
    renderGps();
  }
}

function restoreGpsSession() {
  if (loadPreference('lm_gps_active_v1', false)) {
    startGps();
  }
}

function stopGps() {
  if (state.geoWatchId != null) {
    navigator.geolocation.clearWatch(state.geoWatchId);
    state.geoWatchId = null;
  }
  state.geoActive = false;
  savePreference('lm_gps_active_v1', false);
  renderGps();
}

function onPosition(position) {
  const coords = position.coords;
  const timestamp = Number(position.timestamp) || Date.now();
  state.lastFix = {
    lat: coords.latitude,
    lon: coords.longitude,
    accuracy: Number(coords.accuracy) || 0,
    altitude: Number.isFinite(coords.altitude) ? coords.altitude : 0,
    timestamp,
  };
  if (
    !state.compassActive &&
    Number.isFinite(coords.heading) &&
    coords.heading >= 0
  ) {
    state.heading = normalizeHeading(coords.heading);
    state.headingSource = 'gps';
  }
  advanceTrackProgress();

  if (
    ble.connected &&
    !state.gpsWriteInFlight &&
    Date.now() - state.lastGpsWriteAt >= 1800
  ) {
    state.lastGpsWriteAt = Date.now();
    state.gpsWriteInFlight = true;
    const packet = {
      seq: state.seq,
      lat: state.lastFix.lat,
      lon: state.lastFix.lon,
      accuracy: state.lastFix.accuracy,
      altitudeM: Math.round(state.lastFix.altitude),
      fixAgeMs: Math.min(65535, Math.max(0, Date.now() - timestamp)),
      satellites: 0,
      valid: true,
    };
    state.seq += 1;
    ble
      .writeGps(encodeGpsPacket(packet))
      .then((sent) => {
        if (sent) {
          state.gpsSentCount += 1;
          state.lastGpsSent = Date.now();
        }
      })
      .finally(() => {
        state.gpsWriteInFlight = false;
        renderGps();
      });
  }
  const snapshot = ble.snapshot();
  renderGps();
  renderTrackPanel();
  renderPeers(snapshot);
  renderNavigation(snapshot);
  renderMap(snapshot);
}

function onGeoError(error) {
  const messages = {
    1: 'Permiso de ubicación denegado',
    2: 'Ubicación no disponible',
    3: 'Tiempo de espera del GPS agotado',
  };
  state.gpsError = messages[error.code] || `GPS: ${error.message || 'error'}`;
  if (error.code === 1) {
    if (state.geoWatchId != null) {
      navigator.geolocation.clearWatch(state.geoWatchId);
      state.geoWatchId = null;
    }
    state.geoActive = false;
    savePreference('lm_gps_active_v1', false);
  }
  renderGps();
}

async function queueText(text, options) {
  if (state.sending || state.flushing) {
    return false;
  }
  const bytes = utf8Length(text);
  if (bytes === 0) {
    return false;
  }
  if (bytes > 180) {
    toast('El mensaje supera 180 bytes UTF-8');
    return false;
  }
  const identity = ble.status
    ? { id: ble.status.nodeId, bootId: ble.status.bootId }
    : state.nodeIdentity;
  if (!identity) {
    toast('Conectá una vez al nodo para poder enviar');
    return false;
  }
  const { broadcast, target, successMessage, offlineMessage } = options;
  const packet = {
    msgId: randomMsgId(),
    sentAt: nowSeconds(),
    from: identity.id,
    to: target,
    fromBootId: identity.bootId,
    ttl: 0,
    flags: broadcast ? LM_TEXT_FLAG_BROADCAST : 0,
    text,
    broadcast,
  };
  chat.addOutgoing(packet, LM_CHAT_STATUS.pending);
  if (state.apiSession && uplink.addMessage(packet)) {
    uplink.save();
    scheduleUplink(8000);
  }
  if (!ble.connected || !ble.status) {
    toast(offlineMessage || 'Mensaje guardado; se enviará al reconectar el nodo original');
    return packet;
  }
  state.sending = true;
  renderChatMeta();
  try {
    const sent = await ble.sendText(encodeTextPacket(packet));
    if (sent) {
      chat.setStatus(packet.msgId, LM_CHAT_STATUS.sent);
      toast(successMessage || (broadcast ? 'Broadcast enviado' : `Enviado a ${target}`));
    } else {
      toast('Mensaje guardado para reintentar');
    }
  } finally {
    state.sending = false;
    renderChatMeta();
  }
  return packet;
}

async function sendText() {
  const input = $('messageInput');
  const text = input.value.trim();
  if (!text) {
    return;
  }
  if (utf8Length(text) > 180) {
    toast('El mensaje supera 180 bytes UTF-8');
    return;
  }
  const broadcast = state.broadcast;
  const target = broadcast ? '*' : state.target;
  if (!broadcast && !target) {
    toast('No hay peers para enviar 1:1');
    return;
  }
  if (
    !broadcast &&
    ble.connected &&
    !ble.peers.some((peer) => peer.id === target)
  ) {
    toast('El peer ya no está en la red');
    return;
  }
  const queued = await queueText(text, { broadcast, target });
  if (queued) {
    input.value = '';
    state.draft = '';
  }
}

function getSosFix() {
  const fix = state.lastFix;
  if (fix && Date.now() - fix.timestamp <= 60000) {
    return Promise.resolve(fix);
  }
  if (!navigator.geolocation) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      (position) =>
        resolve({
          lat: position.coords.latitude,
          lon: position.coords.longitude,
          accuracy: Number(position.coords.accuracy) || 0,
          altitude: Number.isFinite(position.coords.altitude)
            ? position.coords.altitude
            : 0,
          timestamp: Number(position.timestamp) || Date.now(),
        }),
      () => resolve(null),
      { enableHighAccuracy: true, maximumAge: 0, timeout: 12000 },
    );
  });
}

function formatSosText(fix) {
  const lat = fix.lat.toFixed(5);
  const lon = fix.lon.toFixed(5);
  const accuracy = Math.round(fix.accuracy || 0);
  const altitude = Math.round(fix.altitude || 0);
  return `SOS · ${lat},${lon} · ±${accuracy} m · alt ${altitude} m · ${formatClock(fix.timestamp)}`;
}

function openDialog(id) {
  const dialog = $(id);
  if (dialog && !dialog.open && typeof dialog.showModal === 'function') {
    dialog.showModal();
  }
}

function closeDialog(id) {
  const dialog = $(id);
  if (dialog?.open) {
    dialog.close();
  }
}

function setSosActive(active, msgId = null) {
  state.sosActive = Boolean(active);
  state.sosActiveMsgId = state.sosActive && msgId != null ? Number(msgId) >>> 0 : null;
  savePreference(OWN_SOS_KEY, state.sosActiveMsgId);
  const button = $('sosBtn');
  button?.classList.toggle('nav-btn-sos-active', state.sosActive);
  button?.setAttribute('aria-label', state.sosActive ? 'Cancelar SOS' : 'Enviar SOS');
}

function restoreOwnSosSession() {
  const stored = Number(loadPreference(OWN_SOS_KEY, null));
  if (!Number.isFinite(stored) || stored <= 0) {
    return;
  }
  const message = chat.messages.find(
    (item) => item.outgoing && item.msgId === stored,
  );
  if (!message) {
    savePreference(OWN_SOS_KEY, null);
    return;
  }
  setSosActive(true, stored);
}

function clearSosCountdown() {
  if (state.sosCountdownTimer) {
    clearInterval(state.sosCountdownTimer);
    state.sosCountdownTimer = null;
  }
  closeDialog('sosCountdownModal');
}

async function cancelSos() {
  const msgId = state.sosActiveMsgId;
  clearSosCountdown();
  closeDialog('sosCancelModal');
  setSosActive(false);
  if (msgId == null) {
    toast('SOS cancelado');
    return;
  }
  const alreadyCancelled = state.sosCancelled.has(msgId);
  state.sosCancelled.add(msgId);
  persistSosCancelled();
  if (alreadyCancelled) {
    toast('SOS cancelado');
    return;
  }
  const packet = await queueText(formatSosCancelText(msgId), {
    broadcast: true,
    target: '*',
    successMessage: 'SOS cancelado y aviso enviado',
    offlineMessage: 'SOS cancelado; el aviso se enviará al reconectar',
  });
  if (!packet) {
    toast('SOS cancelado');
  }
}

function onSosButtonClick() {
  if (state.sosSending || state.sending || state.flushing) {
    return;
  }
  if (state.sosActive) {
    openDialog('sosCancelModal');
    return;
  }
  startSosCountdown();
}

function startSosCountdown() {
  let remaining = 3;
  const value = $('sosCountdownValue');
  if (value) {
    value.textContent = String(remaining);
  }
  setSosActive(true);
  openDialog('sosCountdownModal');
  state.sosCountdownTimer = setInterval(() => {
    remaining -= 1;
    if (remaining > 0) {
      if (value) {
        value.textContent = String(remaining);
      }
      return;
    }
    clearInterval(state.sosCountdownTimer);
    state.sosCountdownTimer = null;
    closeDialog('sosCountdownModal');
    void sendSos();
  }, 1000);
}

async function sendSos() {
  if (state.sosSending || state.sending || state.flushing) {
    setSosActive(false);
    return;
  }
  const button = $('sosBtn');
  const label = button?.querySelector('.nav-label');
  let sosPacket = null;
  state.sosSending = true;
  if (button) {
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
  }
  if (label) {
    label.textContent = '...';
  }
  try {
    const fix = await getSosFix();
    if (!fix) {
      toast('No se pudo obtener tu ubicación para el SOS');
      return;
    }
    sosPacket = await queueText(formatSosText(fix), {
      broadcast: true,
      target: '*',
      successMessage: 'SOS broadcast enviado',
      offlineMessage: 'SOS guardado; se enviará al reconectar',
    });
  } finally {
    state.sosSending = false;
    if (button) {
      button.disabled = false;
      button.removeAttribute('aria-busy');
    }
    if (label) {
      label.textContent = 'SOS';
    }
    setSosActive(Boolean(sosPacket), sosPacket?.msgId ?? null);
  }
}

function renderSosModal(entry) {
  $('sosModalMeta').textContent = `De ${nodeLabel(entry.from)} · ${formatTime(entry.sentAt)}`;
  $('sosModalText').textContent = entry.text;
  const parts = [formatCoords(entry)];
  if (Number.isFinite(entry.accuracy)) {
    parts.push(`±${Math.round(entry.accuracy)} m`);
  }
  if (Number.isFinite(entry.altitude)) {
    parts.push(`alt ${Math.round(entry.altitude)} m`);
  }
  $('sosModalCoords').textContent = parts.join(' · ');
  const title = $('sosModalTitle');
  if (title) {
    title.textContent = entry.canceled ? 'SOS cancelado' : 'SOS recibido';
  }
  const key = `${entry.message.msgId}:${entry.from}`;
  const ack = getTrackEntry(key, 'ACK');
  const req = getTrackEntry(key, 'REQ');
  const status = $('sosTrackStatus');
  if (status) {
    status.textContent = entry.canceled
      ? 'Este SOS fue cancelado por el emisor.'
      : ack
        ? `Confirmado por ${ack.peerId}: ${formatMeters(ack.distance)} · rumbo ${formatHeading(ack.bearing)}`
        : req
          ? 'Trackeo enviado; esperando confirmación del emisor.'
          : 'Tocá Trackear para pedir la posición actual del emisor.';
  }
  const trackButton = $('sosTrackBtn');
  if (trackButton) {
    trackButton.disabled = entry.canceled;
  }
}

function openSosModal(entry) {
  const modal = $('sosModal');
  if (!modal || !entry) {
    return;
  }
  state.activeSosEntry = entry;
  renderSosModal(entry);
  if (typeof modal.showModal === 'function') {
    modal.showModal();
  } else {
    modal.setAttribute('open', '');
  }
}

function handleSosCancelMessage(message, parsed) {
  const entry = getSosEntries().find(
    (item) => item.message.msgId === parsed.msgId && item.from === message.from,
  );
  if (!entry) {
    return;
  }
  state.sosCancelled.add(parsed.msgId);
  persistSosCancelled();
  if (state.navTarget === entry.key) {
    state.navTarget = '';
    state.navSignature = '';
    savePreference('lm_nav_target_v1', '');
  }
  if (state.activeSosEntry?.key === entry.key) {
    state.activeSosEntry = entry;
    renderSosModal(entry);
  }
  const snapshot = ble.snapshot();
  renderNavigation(snapshot);
  renderMap(snapshot);
  renderTabs();
  toast(`SOS cancelado por ${message.from ? nodeLabel(message.from) : 'peer'}`);
}

async function respondToTrackRequest(message, parsed) {
  if (state.sosCancelled.has(Number(parsed.reqId) >>> 0)) {
    return;
  }
  const key = `${parsed.reqId}:${message.to}`;
  if (state.trackReplied.has(key)) {
    return;
  }
  const fix = getFreshTrackFix() || getOwnSosFix(parsed.reqId);
  if (!fix) {
    toast('No se pudo confirmar el trackeo: sin posición disponible');
    return;
  }
  state.trackReplied.add(key);
  persistTrackReplied();
  const route = routeInfo(fix, parsed, null);
  if (!Number.isFinite(route.distance)) {
    return;
  }
  await queueText(formatTrackText('ACK', parsed.reqId, fix, route), {
    broadcast: false,
    target: message.from,
    successMessage: `Confirmación de trackeo enviada a ${nodeLabel(message.from)}`,
    offlineMessage: 'Confirmación guardada; se enviará al reconectar',
  });
}

async function sendTrackRequest(entry) {
  if (entry.canceled) {
    toast('Ese SOS fue cancelado');
    return;
  }
  const key = `${entry.message.msgId}:${entry.from}`;
  const recent = getTrackEntries().find(
    (item) =>
      item.key === key &&
      item.kind === 'REQ' &&
      item.outgoing &&
      Date.now() - Date.parse(item.sentAt) < 60000,
  );
  if (recent) {
    toast('Trackeo ya enviado recientemente');
    return;
  }
  const fix = getFreshTrackFix();
  if (!fix) {
    toast('No se pudo obtener tu ubicación para el trackeo');
    return;
  }
  const target = sosTargetPosition(entry);
  const route = routeInfo(fix, target, null);
  if (!Number.isFinite(route.distance)) {
    toast('No se pudo calcular el rumbo al SOS');
    return;
  }
  await queueText(formatTrackText('REQ', entry.message.msgId, fix, route), {
    broadcast: false,
    target: entry.from,
    successMessage: 'Trackeo enviado; esperando confirmación',
    offlineMessage: 'Trackeo guardado; se enviará al reconectar',
  });
}

function focusNavTarget(id) {
  state.navTarget = id;
  state.navSignature = '';
  savePreference('lm_nav_target_v1', state.navTarget);
  const modal = $('sosModal');
  if (modal?.open) {
    modal.close();
  }
  setTab('rumbo', true);
  render();
  requestAnimationFrame(() => {
    const snapshot = ble.snapshot();
    renderNavigation(snapshot);
    renderMap(snapshot);
    $('navCard')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
}

function applyNavTarget(value) {
  state.navTarget = value;
  state.navSignature = '';
  if (value.startsWith('filetrack:')) {
    state.trackFollowEnabled = true;
    savePreference(TRACK_FOLLOW_KEY, true);
  } else if (state.trackFollowEnabled) {
    state.trackFollowEnabled = false;
    savePreference(TRACK_FOLLOW_KEY, false);
  }
  savePreference('lm_nav_target_v1', value);
  const snapshot = ble.snapshot();
  renderTrackPanel();
  renderNavigation(snapshot);
  renderMap(snapshot);
  renderTabs();
}

function isTrackingTarget(value) {
  return Boolean(
    value &&
      (value.startsWith('sos:') ||
        value.startsWith('track:') ||
        value.startsWith('mob:') ||
        value.startsWith('filetrack:')),
  );
}

function onNavTargetChange(event) {
  const select = event.target;
  const value = select.value;
  const current = state.navTarget;
  if (!value && isTrackingTarget(current)) {
    select.value = current;
    openTrackStopModal(current);
    return;
  }
  applyNavTarget(value);
  if (value.startsWith('sos:')) {
    const entry = getSosEntries().find((item) => item.key === value);
    if (entry && !entry.canceled) {
      sendTrackRequest(entry);
    }
  }
}

function openTrackStopModal(target) {
  state.pendingClearNavTarget = target;
  const isMob = target.startsWith('mob:');
  const isSos = target.startsWith('sos:');
  const isFileTrack = target.startsWith('filetrack:');
  let from = 'el peer';
  if (isSos) {
    from = getSosEntries().find((item) => item.key === target)?.from || from;
  } else if (target.startsWith('track:')) {
    from = findTrackTargetEntry(target)?.peerId || from;
  } else if (isFileTrack) {
    from = state.activeTrack?.name || 'el track';
  }
  $('trackStopTitle').textContent = isMob
    ? 'Dejar de trackear MOB'
    : isSos
      ? 'Dejar de trackear SOS'
      : isFileTrack
        ? 'Dejar de seguir track'
        : 'Dejar de trackear';
  $('trackStopText').textContent = isMob
    ? '¿Desea dejar de trackear el MOB?'
    : isSos
      ? `Dejará de trackear el SOS de ${nodeLabel(from)}. El SOS seguirá en el listado y el historial.`
      : isFileTrack
        ? `Dejará de seguir el track "${from}". El track seguirá cargado.`
        : `Dejará de trackear el seguimiento de ${nodeLabel(from)}.`;
  openDialog('trackStopModal');
}

function confirmStopTracking() {
  const target = state.pendingClearNavTarget;
  state.pendingClearNavTarget = null;
  closeDialog('trackStopModal');
  if (target?.startsWith('filetrack:')) {
    state.trackFollowEnabled = false;
    savePreference(TRACK_FOLLOW_KEY, false);
  }
  applyNavTarget('');
  toast(
    target?.startsWith('mob:')
      ? 'MOB sin seguimiento'
      : target?.startsWith('sos:')
        ? 'SOS sin seguimiento'
        : target?.startsWith('filetrack:')
          ? 'Track sin seguimiento'
          : 'Seguimiento detenido',
  );
}

function cancelStopTracking() {
  state.pendingClearNavTarget = null;
  closeDialog('trackStopModal');
  renderNavigation(ble.snapshot());
}

function onTrackStopModalClose() {
  if (!state.pendingClearNavTarget) {
    return;
  }
  state.pendingClearNavTarget = null;
  renderNavigation(ble.snapshot());
}

function trackActiveSos() {
  const entry = state.activeSosEntry;
  if (!entry) {
    return;
  }
  if (entry.canceled) {
    toast('Ese SOS fue cancelado');
    return;
  }
  sendTrackRequest(entry);
  focusNavTarget(entry.key);
}

function trackReverse(entry) {
  if (!entry) {
    return;
  }
  focusNavTarget(
    entry.msgId != null ? `track:${entry.key}:${entry.msgId}` : `track:${entry.key}`,
  );
}

function markMobWaypoint() {
  const mobActive = Boolean(
    state.mobWaypoint && state.navTarget === state.mobWaypoint.id,
  );
  if (mobActive) {
    openDialog('mobCancelModal');
    return;
  }
  const fix =
    state.lastFix &&
    Number.isFinite(state.lastFix.lat) &&
    Number.isFinite(state.lastFix.lon) &&
    Date.now() - state.lastFix.timestamp <= 60000
      ? state.lastFix
      : null;
  if (!fix) {
    toast('Iniciá el GPS y esperá un fix para fijar MOB');
    if (!state.geoActive) {
      startGps();
    }
    return;
  }
  const waypoint = {
    id: `mob:${Date.now()}`,
    lat: fix.lat,
    lon: fix.lon,
    accuracy: Number(fix.accuracy) || 0,
    altitude: Number(fix.altitude) || 0,
    createdAt: new Date().toISOString(),
  };
  state.mobWaypoint = waypoint;
  persistMobWaypoint();
  focusNavTarget(waypoint.id);
  toast(`MOB fijado en ${formatCoords(waypoint)}`);
}

function deactivateMob() {
  closeDialog('mobCancelModal');
  state.navTarget = '';
  state.navSignature = '';
  savePreference('lm_nav_target_v1', '');
  const snapshot = ble.snapshot();
  renderNavigation(snapshot);
  renderMap(snapshot);
  renderTabs();
  toast('MOB desactivado');
}

async function installApp() {
  const prompt = state.installPrompt;
  if (!prompt) {
    return;
  }
  state.installPrompt = null;
  prompt.prompt();
  try {
    await prompt.userChoice;
  } catch (_) {}
  renderSupport(ble.snapshot());
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || location.protocol === 'file:') {
    return;
  }
  navigator.serviceWorker
    .register('./service-worker.js?v=36', { updateViaCache: 'none' })
    .catch(() => {});
}

function infoItem(label, value) {
  const item = document.createElement('div');
  item.className = 'info-item';
  const labelNode = document.createElement('span');
  labelNode.className = 'info-label';
  labelNode.textContent = label;
  const valueNode = document.createElement('span');
  valueNode.className = 'info-value';
  valueNode.textContent = value;
  item.append(labelNode, valueNode);
  return item;
}

function setBadge(element, text, kind) {
  element.textContent = text;
  element.className = `badge badge-${kind}`;
}

function clear(node) {
  while (node.firstChild) {
    node.removeChild(node.firstChild);
  }
}

function formatTime(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return '—';
  }
  return date.toLocaleTimeString('es', {
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatClock(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return '—';
  }
  return date.toLocaleTimeString('es', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function formatUptime(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = total % 60;
  if (hours > 0) {
    return `${hours}h ${minutes}m`;
  }
  if (minutes > 0) {
    return `${minutes}m ${rest}s`;
  }
  return `${rest}s`;
}

function packetFromMessage(message) {
  const timestamp = new Date(message.sentAt).getTime();
  return {
    msgId: message.msgId,
    sentAt: Math.floor(timestamp / 1000) || nowSeconds(),
    from: message.from,
    to: message.to,
    fromBootId: message.fromBootId,
    ttl: 0,
    flags: message.broadcast ? LM_TEXT_FLAG_BROADCAST : 0,
    text: message.text,
    broadcast: message.broadcast,
  };
}

function formatAge(ms) {
  if (!Number.isFinite(ms)) {
    return '—';
  }
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds >= 60) {
    return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  }
  return `${seconds}s`;
}

function formatMs(value) {
  const ms = Math.max(0, Number(value) || 0);
  if (ms >= 1000) {
    return `${(ms / 1000).toFixed(1)} s`;
  }
  return `${Math.round(ms)} ms`;
}

function loadPreference(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) {
      return fallback;
    }
    return JSON.parse(raw) ?? fallback;
  } catch (_) {
    return fallback;
  }
}

function savePreference(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (_) {}
}

function isStandalone() {
  return (
    window.matchMedia?.('(display-mode: standalone)')?.matches ||
    navigator.standalone === true
  );
}

function toast(message) {
  const node = $('toast');
  node.textContent = message;
  node.hidden = false;
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => {
    node.hidden = true;
  }, 3200);
}

init();
