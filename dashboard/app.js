import {
  DashboardApi,
  loadDashboardConfig,
  saveDashboardConfig,
} from './lm_dashboard_api.js';
import { endSession, persistLogin, restoreSession } from './lm_dashboard_auth.js';
import { DashboardMap } from './lm_dashboard_map.js';
import { mergeMonitor, relativeTime, statusLabel } from './lm_dashboard_store.js';

const POLL_INTERVAL_MS = 5000;
const MAX_RENDERED_MESSAGES = 50;

const state = {
  api: null,
  profile: null,
  fleetId: 'all',
  view: null,
  timer: null,
  loading: false,
  map: null,
};

const dom = {
  loginView: document.getElementById('login-view'),
  loginForm: document.getElementById('login-form'),
  serverUrl: document.getElementById('server-url'),
  username: document.getElementById('username'),
  password: document.getElementById('password'),
  loginError: document.getElementById('login-error'),
  loginSubmit: document.getElementById('login-submit'),
  appView: document.getElementById('app-view'),
  userLabel: document.getElementById('user-label'),
  logoutButton: document.getElementById('logout-button'),
  errorBanner: document.getElementById('error-banner'),
  fleetSelect: document.getElementById('fleet-select'),
  refreshButton: document.getElementById('refresh-button'),
  statusText: document.getElementById('status-text'),
  lastUpdated: document.getElementById('last-updated'),
  summary: document.getElementById('summary'),
  nodeTableBody: document.getElementById('node-table-body'),
  messageList: document.getElementById('message-list'),
};

function showLogin(message = '') {
  dom.appView.hidden = true;
  dom.loginView.hidden = false;
  dom.loginError.textContent = message;
  dom.password.value = '';
  dom.username.focus();
}

function showApp() {
  dom.loginView.hidden = true;
  dom.appView.hidden = false;
  state.map?.invalidate();
}

function setLoginError(message) {
  dom.loginError.textContent = message;
}

function setBanner(message) {
  dom.errorBanner.textContent = message;
  dom.errorBanner.hidden = !message;
}

function setBusy(busy) {
  state.loading = busy;
  dom.loginSubmit.disabled = busy;
  dom.refreshButton.disabled = busy;
}

function stopPolling() {
  if (state.timer) {
    clearTimeout(state.timer);
    state.timer = null;
  }
}

function scheduleNext() {
  stopPolling();
  state.timer = setTimeout(() => {
    state.timer = null;
    void refresh();
  }, POLL_INTERVAL_MS);
}

function userFleets(profile) {
  return Array.isArray(profile?.fleets) ? profile.fleets : [];
}

function populateFleets(profile) {
  const fleets = userFleets(profile);
  const previous = state.fleetId;
  dom.fleetSelect.textContent = '';
  const allOption = document.createElement('option');
  allOption.value = 'all';
  allOption.textContent = 'Todas las flotas';
  dom.fleetSelect.append(allOption);
  for (const fleet of fleets) {
    const option = document.createElement('option');
    option.value = fleet.id;
    option.textContent = fleet.name || fleet.id;
    dom.fleetSelect.append(option);
  }
  const valid =
    previous === 'all' || fleets.some((fleet) => fleet.id === previous);
  state.fleetId = valid ? previous : 'all';
  dom.fleetSelect.value = state.fleetId;
}

function stat(label, value) {
  const wrapper = document.createElement('div');
  wrapper.className = 'stat';
  const strong = document.createElement('strong');
  strong.textContent = String(value);
  const caption = document.createElement('span');
  caption.textContent = label;
  wrapper.append(strong, caption);
  return wrapper;
}

function renderSummary(view) {
  const summary = view?.summary;
  dom.summary.textContent = '';
  if (!summary) {
    return;
  }
  dom.summary.append(
    stat('Flotas', summary.fleets),
    stat('Nodos', summary.nodes),
    stat('En vivo', summary.live),
    stat('Sin datos', summary.stale),
    stat('Sin GPS', summary.nofix),
    stat('Mensajes', summary.messages),
  );
}

function statusBadge(status) {
  const badge = document.createElement('span');
  badge.className = `badge ${status || 'nofix'}`;
  badge.textContent = statusLabel(status) || '—';
  return badge;
}

function positionKey(fleetId, nodeId) {
  return `${fleetId}:${nodeId}`;
}

function buildRows(view) {
  const positions = new Map();
  for (const position of view.positions) {
    positions.set(positionKey(position.fleetId, position.id), position);
  }
  const seen = new Set();
  const rows = [];
  for (const node of view.nodes) {
    const key = positionKey(node.fleetId, node.id);
    seen.add(key);
    rows.push({ node, position: positions.get(key) || null });
  }
  for (const position of view.positions) {
    const key = positionKey(position.fleetId, position.id);
    if (!seen.has(key)) {
      rows.push({ node: null, position });
    }
  }
  return rows;
}

function renderNodes(view) {
  dom.nodeTableBody.textContent = '';
  const rows = buildRows(view);
  if (rows.length === 0) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 6;
    td.className = 'empty';
    td.textContent = 'Sin nodos para monitorear.';
    tr.append(td);
    dom.nodeTableBody.append(tr);
    return;
  }
  for (const { node, position } of rows) {
    const tr = document.createElement('tr');
    const label =
      position?.label || node?.id || position?.id || '—';
    const fleetName =
      position?.fleetName || node?.fleetName || '—';
    const status = position?.status || node?.status || '';
    const gps = position
      ? position.hasFix
        ? position.hasCoords
          ? `${position.lat.toFixed(5)}, ${position.lon.toFixed(5)}`
          : 'Fix inválido'
        : 'Sin fix'
      : '—';
    const updated =
      position?.updatedLabel || node?.lastSeenLabel || '—';
    const rssi =
      position?.rssi === null || position?.rssi === undefined
        ? '—'
        : `${position.rssi} dBm`;

    const cells = [label, fleetName, statusBadge(status), gps, updated, rssi];
    for (const value of cells) {
      const td = document.createElement('td');
      if (value instanceof Node) {
        td.append(value);
      } else {
        td.textContent = value;
      }
      tr.append(td);
    }
    dom.nodeTableBody.append(tr);
  }
}

function renderMessages(view) {
  dom.messageList.textContent = '';
  const messages = view.messages.slice(0, MAX_RENDERED_MESSAGES);
  if (messages.length === 0) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = 'Sin mensajes recientes.';
    dom.messageList.append(li);
    return;
  }
  for (const message of messages) {
    const li = document.createElement('li');
    const meta = document.createElement('div');
    meta.className = 'meta';
    const route = document.createElement('span');
    route.textContent = `${message.fleetName}: ${message.from} → ${message.to}`;
    const when = document.createElement('span');
    when.textContent = message.receivedLabel || '';
    meta.append(route, when);

    const text = document.createElement('div');
    text.className = 'text';
    text.textContent = message.text;

    li.append(meta, text);
    dom.messageList.append(li);
  }
}

function renderView({ focus = false } = {}) {
  const view = state.view;
  if (!view) {
    return;
  }
  renderSummary(view);
  renderNodes(view);
  renderMessages(view);
  dom.statusText.textContent = `${view.summary.live} en vivo · ${view.summary.stale} sin datos · ${view.summary.nofix} sin GPS`;
  dom.lastUpdated.textContent = view.summary.generatedAt
    ? `Servidor ${relativeTime(view.summary.generatedAt)}`
    : '';
  state.map?.render(view.positions, { focus });
}

async function handleUnauthorized() {
  stopPolling();
  state.profile = null;
  state.view = null;
  await endSession(state.api);
  showLogin('La sesión expiró. Ingresá de nuevo.');
}

async function refresh({ focus = false } = {}) {
  if (!state.api || state.loading) {
    return;
  }
  setBusy(true);
  setBanner('');
  try {
    const snapshot = await state.api.monitor({ fleetId: state.fleetId });
    state.view = mergeMonitor(snapshot);
    renderView({ focus });
  } catch (error) {
    if (error?.status === 401) {
      await handleUnauthorized();
      return;
    }
    setBanner(error?.message || 'No se pudo actualizar el panel.');
  } finally {
    setBusy(false);
    if (state.api?.token && !dom.appView.hidden) {
      scheduleNext();
    }
  }
}

async function startSession(profile) {
  state.profile = profile;
  populateFleets(profile);
  const user = profile?.user;
  dom.userLabel.textContent = user
    ? `${user.username} · ${user.role}`
    : '';
  showApp();
  await refresh({ focus: true });
}

function onLoginSubmit(event) {
  event.preventDefault();
  void (async () => {
    const baseUrl = dom.serverUrl.value;
    const username = dom.username.value.trim();
    const password = dom.password.value;
    setLoginError('');
    setBanner('');
    setBusy(true);
    try {
      saveDashboardConfig({ baseUrl });
      state.api.setBaseUrl(baseUrl);
      const result = await state.api.login(username, password);
      persistLogin(state.api, result);
      dom.password.value = '';
      await startSession(result);
    } catch (error) {
      setLoginError(error?.message || 'No se pudo iniciar sesión.');
    } finally {
      setBusy(false);
    }
  })();
}

function onLogout() {
  void (async () => {
    stopPolling();
    setBusy(true);
    await endSession(state.api);
    state.profile = null;
    state.view = null;
    setBusy(false);
    showLogin('');
  })();
}

function onFleetChange() {
  state.fleetId = dom.fleetSelect.value || 'all';
  void refresh({ focus: true });
}

function onRefresh() {
  void refresh({ focus: true });
}

async function init() {
  const config = loadDashboardConfig();
  dom.serverUrl.value = config.baseUrl;
  state.api = new DashboardApi({ baseUrl: config.baseUrl });
  state.map = new DashboardMap('map');

  dom.loginForm.addEventListener('submit', onLoginSubmit);
  dom.logoutButton.addEventListener('click', onLogout);
  dom.fleetSelect.addEventListener('change', onFleetChange);
  dom.refreshButton.addEventListener('click', onRefresh);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && state.profile) {
      void refresh();
    }
  });

  try {
    const restored = await restoreSession(state.api);
    if (restored) {
      await startSession(restored.profile);
      return;
    }
    showLogin('');
  } catch (error) {
    showLogin(error?.message || 'No se pudo restaurar la sesión.');
  }
}

void init();
