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

/** EV-34: dígitos canónicos de un WhatsApp (+34…, 34… y 0034… son el mismo número). */
export function whatsappDigits(value: string): string {
  const digits = (value ?? '').replace(/\D/g, '');
  return digits.startsWith('00') ? digits.slice(2) : digits;
}

/** EV-34: ¿dos escritos del número son el mismo WhatsApp? */
export function whatsappNumbersMatch(a: string, b: string): boolean {
  const da = whatsappDigits(a);
  return Boolean(da) && da === whatsappDigits(b);
}

/**
 * EV-34: la respuesta de /api/auth/whatsapp-verification solo
 * confirma si el número que devuelve el servidor es el de la
 * cuenta de la sesión que se está mostrando. Antes se leía solo
 * `verified` y se marcaba confirmado el número recibido por
 * props: con estado local ajeno, la pantalla anunciaba
 * «WhatsApp confirmado» con el número de otra cuenta.
 */
export function serverVerificationMatches(
  payload: { verified?: boolean; whatsapp?: string | null },
  expectedWhatsapp: string,
): boolean {
  return Boolean(
    payload.verified &&
    payload.whatsapp &&
    whatsappNumbersMatch(payload.whatsapp, expectedWhatsapp),
  );
}

// EV-34: las marcas de la pestaña se ligan a la cuenta y al
// número. Ligadas solo al número, otra cuenta con el mismo
// número en la misma pestaña heredaba código y confirmado; y
// una marca antigua sin cuenta ya no prueba nada (el servidor
// se consulta al montar y la renueva ligada).
interface WhatsAppMark {
  whatsapp: string;
  accountId?: string;
}

function readMark(raw: string | null | undefined): WhatsAppMark | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<WhatsAppMark>;
    if (typeof parsed.whatsapp === 'string') return { whatsapp: parsed.whatsapp, accountId: parsed.accountId };
  } catch { /* marca antigua en texto plano */ }
  return { whatsapp: raw };
}

function markMatches(mark: WhatsAppMark | null, normalized: string, accountId?: string): boolean {
  if (!mark || !whatsappNumbersMatch(mark.whatsapp, normalized)) return false;
  if (accountId) return mark.accountId === accountId;
  return true;
}

export function readStoredWhatsAppCode(
  normalized: string,
  storage: KeyValueStorage | null = tabStorage(),
  accountId?: string,
): string | null {
  try {
    const raw = storage?.getItem(WHATSAPP_CODE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { code?: string; whatsapp?: string; accountId?: string };
    // EV-23/EV-34: el código pertenece a una cuenta y un número
    // concretos; si cambian, no se reutiliza.
    if (!parsed.code || !parsed.whatsapp || !whatsappNumbersMatch(parsed.whatsapp, normalized)) return null;
    if (accountId && parsed.accountId !== accountId) return null;
    return parsed.code;
  } catch {
    return null;
  }
}

export function storeWhatsAppCode(
  code: string,
  normalized: string,
  storage: KeyValueStorage | null = tabStorage(),
  accountId?: string,
): void {
  try {
    storage?.setItem(WHATSAPP_CODE_KEY, JSON.stringify({ code, whatsapp: normalized, accountId }));
  } catch { /* ignore */ }
}

export function markWhatsAppSent(
  normalized: string,
  storage: KeyValueStorage | null = tabStorage(),
  accountId?: string,
): void {
  try { storage?.setItem(WHATSAPP_SENT_KEY, JSON.stringify({ whatsapp: normalized, accountId })); } catch { /* ignore */ }
}

export function wasWhatsAppSent(
  normalized: string,
  storage: KeyValueStorage | null = tabStorage(),
  accountId?: string,
): boolean {
  try {
    return markMatches(readMark(storage?.getItem(WHATSAPP_SENT_KEY)), normalized, accountId);
  } catch {
    return false;
  }
}

/** EV-31/EV-34: marca de confirmado de esta pestaña, ligada a la cuenta y al número. */
export function markWhatsAppConfirmed(
  normalized: string,
  storage: KeyValueStorage | null = tabStorage(),
  accountId?: string,
): void {
  try { storage?.setItem(WHATSAPP_CONFIRMED_KEY, JSON.stringify({ whatsapp: normalized, accountId })); } catch { /* ignore */ }
}

export function wasWhatsAppConfirmed(
  normalized: string,
  storage: KeyValueStorage | null = tabStorage(),
  accountId?: string,
): boolean {
  try {
    return markMatches(readMark(storage?.getItem(WHATSAPP_CONFIRMED_KEY)), normalized, accountId);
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
