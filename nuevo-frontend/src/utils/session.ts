/**
 * EV-01: aislamiento de datos por sesión de registro.
 *
 * Cada registro crea una sesión (sessionId + token del backend). El
 * progreso, el CV y el informe pertenecen a esa sesión: un registro
 * nuevo con otro canal de contacto empieza siempre de cero, y el botón
 * «Borrar mis datos de este dispositivo» elimina todo rastro local.
 */

export const SESSION_ACTIVE_KEY = 'evaluate-session-active';
export const TOKEN_KEY = 'evaluate-access-token';
export const USER_ID_KEY = 'evaluate-user-id';

export function contactKeyFor(email: string, whatsapp: string): string {
  const e = email.trim().toLowerCase();
  if (e) return `email:${e}`;
  return `whatsapp:${whatsapp.replace(/[\s-]/g, '')}`;
}

export function newSessionId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `ses-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  }
}

export function markSessionActive(): void {
  try { sessionStorage.setItem(SESSION_ACTIVE_KEY, '1'); } catch { /* ignore */ }
}

export function isSessionActive(): boolean {
  try { return sessionStorage.getItem(SESSION_ACTIVE_KEY) === '1'; } catch { return false; }
}

export function getStoredToken(): string | null {
  try { return sessionStorage.getItem(TOKEN_KEY); } catch { return null; }
}

export function storeToken(token: string, userId: string): void {
  try {
    sessionStorage.setItem(TOKEN_KEY, token);
    sessionStorage.setItem(USER_ID_KEY, userId);
  } catch { /* ignore */ }
}

/** Borra los datos de la evaluación guardados en este dispositivo. */
export function clearDeviceEvaluationData(): void {
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key) continue;
      // Se conservan las preferencias de accesibilidad y la elección de
      // cookies: no son datos de la evaluación.
      if (key.startsWith('persist:') || key.startsWith('evaluate-')) keysToRemove.push(key);
    }
    keysToRemove.forEach((k) => localStorage.removeItem(k));
  } catch { /* ignore */ }
  try {
    sessionStorage.removeItem(SESSION_ACTIVE_KEY);
    sessionStorage.removeItem(TOKEN_KEY);
    sessionStorage.removeItem(USER_ID_KEY);
    sessionStorage.removeItem('whatsapp-verification-code');
    sessionStorage.removeItem('whatsapp-verification-sent');
  } catch { /* ignore */ }
}
