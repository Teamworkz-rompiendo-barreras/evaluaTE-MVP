/**
 * EV-31: estado de la confirmación de WhatsApp en la pestaña.
 *
 * La comprobación exitosa renovaba la sesión, la resincronización
 * desmontaba el componente y al remontar arrancaba en «pendiente»
 * sin volver a comprobar: el «WhatsApp confirmado» desaparecía de
 * la pantalla aunque el servidor sí hubiera verificado. La marca
 * de confirmado se guarda en la pestaña (por número) antes de
 * cualquier renovación de sesión, y la fase inicial la respeta.
 * La fuente de verdad sigue siendo el servidor (marca persistente
 * en la cuenta, GET /api/auth/whatsapp-verification): la marca de
 * pestaña solo evita que un remontaje oculte lo ya confirmado.
 */

export const WHATSAPP_CODE_KEY = 'whatsapp-verification-code';
export const WHATSAPP_SENT_KEY = 'whatsapp-verification-sent';
export const WHATSAPP_CONFIRMED_KEY = 'whatsapp-verification-confirmed';

export type WhatsAppPhase =
  | 'loading'
  | 'ready'
  | 'checking'
  | 'pending'
  | 'confirmed'
  | 'unavailable';

interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function tabStorage(): KeyValueStorage | null {
  try {
    return sessionStorage;
  } catch {
    return null;
  }
}

export function readStoredWhatsAppCode(
  normalized: string,
  storage: KeyValueStorage | null = tabStorage(),
): string | null {
  try {
    const raw = storage?.getItem(WHATSAPP_CODE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { code?: string; whatsapp?: string };
    // EV-23: el código pertenece a un número concreto; si el número
    // cambia, no se reutiliza.
    return parsed.code && parsed.whatsapp === normalized ? parsed.code : null;
  } catch {
    return null;
  }
}

export function storeWhatsAppCode(
  code: string,
  normalized: string,
  storage: KeyValueStorage | null = tabStorage(),
): void {
  try {
    storage?.setItem(WHATSAPP_CODE_KEY, JSON.stringify({ code, whatsapp: normalized }));
  } catch { /* ignore */ }
}

export function markWhatsAppSent(
  normalized: string,
  storage: KeyValueStorage | null = tabStorage(),
): void {
  try { storage?.setItem(WHATSAPP_SENT_KEY, normalized); } catch { /* ignore */ }
}

export function wasWhatsAppSent(
  normalized: string,
  storage: KeyValueStorage | null = tabStorage(),
): boolean {
  try {
    return storage?.getItem(WHATSAPP_SENT_KEY) === normalized;
  } catch {
    return false;
  }
}

/** EV-31: marca de confirmado de esta pestaña, ligada al número. */
export function markWhatsAppConfirmed(
  normalized: string,
  storage: KeyValueStorage | null = tabStorage(),
): void {
  try { storage?.setItem(WHATSAPP_CONFIRMED_KEY, normalized); } catch { /* ignore */ }
}

export function wasWhatsAppConfirmed(
  normalized: string,
  storage: KeyValueStorage | null = tabStorage(),
): boolean {
  try {
    return storage?.getItem(WHATSAPP_CONFIRMED_KEY) === normalized;
  } catch {
    return false;
  }
}

/**
 * Fase inicial al montar (también tras un remontaje por
 * resincronización): lo confirmado manda sobre lo pendiente.
 */
export function resolveInitialWhatsAppPhase(marks: {
  confirmed: boolean;
  sent: boolean;
  hasStoredCode: boolean;
}): WhatsAppPhase {
  if (marks.confirmed) return 'confirmed';
  if (marks.sent) return 'pending';
  return marks.hasStoredCode ? 'ready' : 'loading';
}
