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

/**
 * EV-30: canales de contacto de una cuenta según /api/auth/me.
 *
 * Una cuenta puede tener correo Y WhatsApp, pero contactKeyFor
 * resume el contacto en una sola clave (prefiere el correo). Las
 * guardas de aislamiento comparaban esa clave única: una persona
 * con cuenta dual que enviaba el paso 1 solo con su WhatsApp
 * generaba la clave whatsapp:… y su propio estado se trataba
 * como ajeno (descartado antes de sincronizar y bloqueado en la
 * subida), atrapando la recuperación EV-28 en bucle. La
 * coherencia debe compararse canal a canal.
 */
export interface AccountContacts {
  email: string;
  whatsapp: string;
}

export function normalizeContacts(email: string, whatsapp: string): AccountContacts {
  // EV-32: el WhatsApp se compara por dígitos canónicos. El mismo
  // número puede venir como +34600000003, 34600000003 o
  // 0034600000003 según el canal que lo guardó; tratarlos como
  // números distintos marcaba el estado propio como contradictorio
  // y lo descartaba en bucle tras el borrado.
  let digits = (whatsapp ?? '').replace(/\D/g, '');
  if (digits.startsWith('00')) digits = digits.slice(2);
  return {
    email: (email ?? '').trim().toLowerCase(),
    whatsapp: digits,
  };
}

/**
 * ¿Algún canal presente contradice el mismo canal de la cuenta?
 * Un canal que la cuenta aún no tiene no contradice: el registro
 * permite añadir el canal que falta a la propia cuenta.
 */
export function contactsContradict(local: AccountContacts, account: AccountContacts): boolean {
  const l = normalizeContacts(local.email, local.whatsapp);
  const a = normalizeContacts(account.email, account.whatsapp);
  if (l.email && a.email && l.email !== a.email) return true;
  if (l.whatsapp && a.whatsapp && l.whatsapp !== a.whatsapp) return true;
  return false;
}

/** ¿Algún canal presente coincide con el mismo canal de la cuenta? */
export function contactsMatch(local: AccountContacts, account: AccountContacts): boolean {
  const l = normalizeContacts(local.email, local.whatsapp);
  const a = normalizeContacts(account.email, account.whatsapp);
  return Boolean(
    (l.email && a.email && l.email === a.email) ||
    (l.whatsapp && a.whatsapp && l.whatsapp === a.whatsapp),
  );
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

export const AUTH_CHANGED_EVENT = 'evaluate-auth-changed';

export function getStoredToken(): string | null {
  try {
    // EV-15: la sesión de cuenta dura 7 días y debe sobrevivir al
    // cierre del navegador; se guarda en localStorage (y se borra con
    // «Borrar mis datos de este dispositivo» o al cerrar sesión).
    return localStorage.getItem(TOKEN_KEY) || sessionStorage.getItem(TOKEN_KEY);
  } catch { return null; }
}

export function storeToken(token: string, userId: string): void {
  try {
    localStorage.setItem(TOKEN_KEY, token);
    localStorage.setItem(USER_ID_KEY, userId);
    sessionStorage.setItem(TOKEN_KEY, token);
    sessionStorage.setItem(USER_ID_KEY, userId);
  } catch { /* ignore */ }
  try { window.dispatchEvent(new Event(AUTH_CHANGED_EVENT)); } catch { /* ignore */ }
}

export function clearToken(): void {
  try {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_ID_KEY);
    sessionStorage.removeItem(TOKEN_KEY);
    sessionStorage.removeItem(USER_ID_KEY);
  } catch { /* ignore */ }
  try { window.dispatchEvent(new Event(AUTH_CHANGED_EVENT)); } catch { /* ignore */ }
}

export interface TokenInfo {
  sub: string;
  isAccount: boolean;
  expired: boolean;
}

/** Lee el payload del JWT sin verificar firma (solo para la UI). */
export function getTokenInfo(token: string | null): TokenInfo | null {
  if (!token) return null;
  try {
    const part = token.split('.')[1];
    if (!part) return null;
    const payload = JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/')));
    const sub = String(payload.sub ?? '');
    const exp = typeof payload.exp === 'number' ? payload.exp * 1000 : 0;
    return { sub, isAccount: sub.startsWith('acc_'), expired: exp > 0 && exp < Date.now() };
  } catch {
    return null;
  }
}

/** EV-23: olvida el código de confirmación de WhatsApp de esta pestaña. */
export function clearWhatsAppVerification(): void {
  try {
    sessionStorage.removeItem('whatsapp-verification-code');
    sessionStorage.removeItem('whatsapp-verification-sent');
    // EV-31: la marca de confirmado también se limpia al cerrar
    // sesión; otra cuenta en esta pestaña no la hereda.
    sessionStorage.removeItem('whatsapp-verification-confirmed');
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
    sessionStorage.removeItem('whatsapp-verification-confirmed');
  } catch { /* ignore */ }
}
