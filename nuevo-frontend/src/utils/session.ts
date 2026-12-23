/**
 * EV-01: aislamiento de datos por sesión de registro.
 *
 * Cada registro crea una sesión (sessionId + token del backend). El
 * progreso, el CV y el informe pertenecen a esa sesión: un registro
 * nuevo con otro canal de contacto empieza siempre de cero, y el botón
 * «Borrar mis datos de este dispositivo» elimina todo rastro local.
 */

export const TOKEN_KEY = 'evaluate-access-token';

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

export const AUTH_CHANGED_EVENT = 'evaluate-auth-changed';

export function getStoredToken(): string | null {
  try {
    // EV-15: la sesión de cuenta dura 7 días y debe sobrevivir al
    // cierre del navegador; se guarda en localStorage (y se borra con
    // «Borrar mis datos de este dispositivo» o al cerrar sesión).
    return localStorage.getItem(TOKEN_KEY) || sessionStorage.getItem(TOKEN_KEY);
  } catch { return null; }
}

export function storeToken(token: string): void {
  try {
    localStorage.setItem(TOKEN_KEY, token);
    sessionStorage.setItem(TOKEN_KEY, token);
  } catch { /* ignore */ }
  try { window.dispatchEvent(new Event(AUTH_CHANGED_EVENT)); } catch { /* ignore */ }
}

export function clearToken(): void {
  try {
    localStorage.removeItem(TOKEN_KEY);
    sessionStorage.removeItem(TOKEN_KEY);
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

/**
 * ¿El estado local guardado es, probado, el de esta cuenta? Exige el
 * sessionId exacto de la cuenta y, si ya hay datos de alguien (nombre
 * o contacto), que su contacto coincida con algún canal de la cuenta
 * sin contradecir ninguno. El
 * sessionId solo no basta: un estado con el sello de la cuenta y los
 * datos de otra persona no es suyo. Lo comparten la puerta de las
 * rutas y la pantalla de resultados.
 */
export function isLocalStateOfAccount(
  personal: {
    sessionId?: string | null;
    firstName?: string | null;
    lastName?: string | null;
    email?: string | null;
    whatsapp?: string | null;
  },
  account: { id: string; email?: string | null; whatsapp?: string | null } | null | undefined,
): boolean {
  if (!account || !personal.sessionId || personal.sessionId !== account.id) return false;
  const local = { email: personal.email ?? '', whatsapp: personal.whatsapp ?? '' };
  const hasName = Boolean(personal.firstName?.trim() || personal.lastName?.trim());
  if (!hasName && !local.email.trim() && !local.whatsapp.trim()) return true;
  const own = { email: account.email ?? '', whatsapp: account.whatsapp ?? '' };
  return contactsMatch(local, own) && !contactsContradict(local, own);
}

// Claves de versiones anteriores que ya no se escriben. Se siguen
// borrando para no dejar restos en dispositivos que las guardaron.
const LEGACY_SESSION_KEYS = [
  'evaluate-session-active',
  'evaluate-user-id',
  'whatsapp-verification-code',
  'whatsapp-verification-sent',
  'whatsapp-verification-confirmed',
];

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
    sessionStorage.removeItem(TOKEN_KEY);
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const key = sessionStorage.key(i);
      if (key && key.startsWith('evaluate-')) sessionStorage.removeItem(key);
    }
    LEGACY_SESSION_KEYS.forEach((k) => sessionStorage.removeItem(k));
  } catch { /* ignore */ }
}
