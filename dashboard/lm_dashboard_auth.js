import {
  clearSession,
  loadSession,
  normalizeSession,
  saveSession,
} from './lm_dashboard_api.js';

export function persistLogin(api, loginResult) {
  const session = normalizeSession({
    token: loginResult?.token,
    expiresAt: loginResult?.expiresAt,
    savedAt: new Date().toISOString(),
  });
  if (!session) {
    throw new Error('El servidor no devolvió una sesión válida.');
  }
  api.setToken(session.token);
  saveSession(session);
  return session;
}

export async function restoreSession(api) {
  const session = loadSession();
  if (!session) {
    return null;
  }
  api.setToken(session.token);
  try {
    const profile = await api.me();
    saveSession({ ...session, savedAt: new Date().toISOString() });
    return { session, profile };
  } catch (error) {
    if (error?.status === 401) {
      api.setToken('');
      clearSession();
      return null;
    }
    throw error;
  }
}

export async function endSession(api) {
  try {
    if (api?.token) {
      await api.logout();
    }
  } catch (_) {
  } finally {
    api?.setToken('');
    clearSession();
  }
}
