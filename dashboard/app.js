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
  adminFleets: [],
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
  passwordButton: document.getElementById('password-button'),
  adminButton: document.getElementById('admin-button'),
  logoutButton: document.getElementById('logout-button'),
  errorBanner: document.getElementById('error-banner'),
  passwordPanel: document.getElementById('password-panel'),
  passwordForm: document.getElementById('password-form'),
  passwordError: document.getElementById('password-error'),
  currentPassword: document.getElementById('current-password'),
  newPassword: document.getElementById('new-password'),
  confirmPassword: document.getElementById('confirm-password'),
  adminPanel: document.getElementById('admin-panel'),
  adminError: document.getElementById('admin-error'),
  fleetForm: document.getElementById('fleet-form'),
  fleetId: document.getElementById('fleet-id'),
  fleetName: document.getElementById('fleet-name'),
  fleetCode: document.getElementById('fleet-code'),
  adminFleets: document.getElementById('admin-fleets'),
  userForm: document.getElementById('user-form'),
  userName: document.getElementById('user-name'),
  userPassword: document.getElementById('user-password'),
  userRole: document.getElementById('user-role'),
  userFleets: document.getElementById('user-fleets'),
  adminUsers: document.getElementById('admin-users'),
  fleetSelect: document.getElementById('fleet-select'),
  refreshButton: document.getElementById('refresh-button'),
  statusText: document.getElementById('status-text'),
  lastUpdated: document.getElementById('last-updated'),
  summary: document.getElementById('summary'),
  nodeTableBody: document.getElementById('node-table-body'),
  messageList: document.getElementById('message-list'),
};

function showLogin(message = '') {
  closePanels();
  dom.appView.hidden = true;
  dom.loginView.hidden = false;
  dom.loginError.textContent = message;
  dom.password.value = '';
  dom.adminButton.hidden = true;
  setBanner('');
  dom.username.focus();
}

function showApp() {
  closePanels();
  dom.loginView.hidden = true;
  dom.appView.hidden = false;
  state.map?.invalidate();
}

function setLoginError(message) {
  dom.loginError.textContent = message;
}

function setBanner(message, kind = 'error') {
  dom.errorBanner.textContent = message;
  dom.errorBanner.hidden = !message;
  dom.errorBanner.dataset.kind = kind;
}

function notice(message) {
  setBanner(message, 'info');
}

function closePanels() {
  dom.passwordPanel.hidden = true;
  dom.adminPanel.hidden = true;
  dom.passwordError.textContent = '';
  dom.adminError.textContent = '';
}

function openPanel(name) {
  closePanels();
  if (name === 'password') {
    dom.passwordForm.reset();
    dom.passwordPanel.hidden = false;
    dom.currentPassword.focus();
    return;
  }
  if (name === 'admin') {
    dom.adminPanel.hidden = false;
    void loadAdmin();
  }
}

function setPasswordError(message) {
  dom.passwordError.textContent = message;
}

function setAdminError(message) {
  dom.adminError.textContent = message;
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

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) {
    node.className = className;
  }
  if (text !== undefined && text !== null) {
    node.textContent = String(text);
  }
  return node;
}

function renderAdminFleets(fleets) {
  dom.adminFleets.textContent = '';
  if (fleets.length === 0) {
    dom.adminFleets.append(element('li', 'empty', 'Sin flotas.'));
    return;
  }
  for (const fleet of fleets) {
    const li = element('li');
    const meta = element('div', 'meta');
    meta.append(
      element(
        'strong',
        '',
        fleet.name ? `${fleet.id} · ${fleet.name}` : fleet.id,
      ),
      element('span', '', `revisión ${fleet.revision ?? 0}`),
    );
    li.append(meta);
    dom.adminFleets.append(li);
  }
}

async function runAdminAction(action, { reload = true } = {}) {
  setAdminError('');
  try {
    await action();
    if (reload) {
      await loadAdmin();
    }
    notice('Cambio aplicado.');
    return true;
  } catch (error) {
    setAdminError(error?.message || 'No se pudo aplicar el cambio.');
    return false;
  }
}

function renderAdminUsers(users) {
  dom.adminUsers.textContent = '';
  if (users.length === 0) {
    dom.adminUsers.append(element('li', 'empty', 'Sin usuarios.'));
    return;
  }
  const selfId = state.profile?.user?.id;
  for (const user of users) {
    const li = element('li');
    const meta = element('div', 'meta');
    meta.append(
      element('strong', '', user.username),
      element(
        'span',
        '',
        `${user.role} · flotas: ${(user.fleets || []).join(', ') || '-'}${
          user.disabledAt ? ' · deshabilitado' : ''
        }`,
      ),
    );

    const actions = element('div', 'actions');
    const fleetSelect = element('select');
    for (const fleet of state.adminFleets) {
      const option = element('option', '', fleet.name || fleet.id);
      option.value = fleet.id;
      fleetSelect.append(option);
    }
    const assign = element('button', 'ghost', 'Asignar');
    assign.type = 'button';
    assign.disabled = state.adminFleets.length === 0;
    assign.addEventListener('click', () => {
      const fleetId = fleetSelect.value;
      if (!fleetId) {
        return;
      }
      void runAdminAction(() =>
        state.api.adminAssignUserFleet(user.id, fleetId),
      );
    });

    const reset = element('button', 'ghost', 'Nueva clave');
    reset.type = 'button';
    reset.addEventListener('click', () => {
      const password = window.prompt(`Nueva clave para ${user.username}:`, '');
      if (!password) {
        return;
      }
      void (async () => {
        const ok = await runAdminAction(
          () => state.api.adminResetUserPassword(user.id, password),
          { reload: user.id !== selfId },
        );
        if (ok && user.id === selfId) {
          await handleUnauthorized();
        }
      })();
    });

    const toggle = element(
      'button',
      'ghost',
      user.disabledAt ? 'Habilitar' : 'Deshabilitar',
    );
    toggle.type = 'button';
    toggle.addEventListener('click', () => {
      void (async () => {
        const ok = await runAdminAction(
          () => state.api.adminSetUserDisabled(user.id, !user.disabledAt),
          { reload: user.id !== selfId },
        );
        if (ok && user.id === selfId && !user.disabledAt) {
          await handleUnauthorized();
        }
      })();
    });

    const revoke = element('button', 'ghost', 'Revocar sesiones');
    revoke.type = 'button';
    revoke.addEventListener('click', () => {
      void (async () => {
        const ok = await runAdminAction(
          () => state.api.adminRevokeUserSessions(user.id),
          { reload: user.id !== selfId },
        );
        if (ok && user.id === selfId) {
          await handleUnauthorized();
        }
      })();
    });

    actions.append(fleetSelect, assign, reset, toggle, revoke);
    li.append(meta, actions);
    dom.adminUsers.append(li);
  }
}

async function loadAdmin() {
  if (state.profile?.user?.role !== 'platform') {
    return;
  }
  setAdminError('');
  try {
    const [fleets, users] = await Promise.all([
      state.api.adminListFleets(),
      state.api.adminListUsers(),
    ]);
    state.adminFleets = Array.isArray(fleets?.fleets) ? fleets.fleets : [];
    renderAdminFleets(state.adminFleets);
    renderAdminUsers(Array.isArray(users?.users) ? users.users : []);
  } catch (error) {
    setAdminError(error?.message || 'No se pudo cargar la administración.');
  }
}

async function onPasswordSubmit(event) {
  event.preventDefault();
  setPasswordError('');
  const currentPassword = dom.currentPassword.value;
  const newPassword = dom.newPassword.value;
  if (newPassword !== dom.confirmPassword.value) {
    setPasswordError('Las nuevas claves no coinciden.');
    return;
  }
  if (newPassword.length < 8) {
    setPasswordError('La nueva clave debe tener al menos 8 caracteres.');
    return;
  }
  try {
    await state.api.changePassword(currentPassword, newPassword);
    closePanels();
    notice('Clave actualizada. Las otras sesiones fueron cerradas.');
  } catch (error) {
    setPasswordError(error?.message || 'No se pudo cambiar la clave.');
  }
}

async function onFleetFormSubmit(event) {
  event.preventDefault();
  const payload = {
    id: dom.fleetId.value.trim(),
    name: dom.fleetName.value.trim(),
    code: dom.fleetCode.value,
  };
  await runAdminAction(async () => {
    await state.api.adminCreateFleet(payload);
    dom.fleetForm.reset();
  });
}

async function onUserFormSubmit(event) {
  event.preventDefault();
  const fleetIds = dom.userFleets.value
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  const payload = {
    username: dom.userName.value.trim(),
    password: dom.userPassword.value,
    role: dom.userRole.value,
    fleetIds,
  };
  await runAdminAction(async () => {
    await state.api.adminCreateUser(payload);
    dom.userForm.reset();
  });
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
  state.adminFleets = [];
  populateFleets(profile);
  const user = profile?.user;
  dom.userLabel.textContent = user
    ? `${user.username} · ${user.role}`
    : '';
  dom.adminButton.hidden = user?.role !== 'platform';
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
  dom.passwordButton.addEventListener('click', () => openPanel('password'));
  dom.adminButton.addEventListener('click', () => openPanel('admin'));
  dom.passwordForm.addEventListener('submit', onPasswordSubmit);
  dom.fleetForm.addEventListener('submit', onFleetFormSubmit);
  dom.userForm.addEventListener('submit', onUserFormSubmit);
  for (const button of document.querySelectorAll('[data-close]')) {
    button.addEventListener('click', closePanels);
  }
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
