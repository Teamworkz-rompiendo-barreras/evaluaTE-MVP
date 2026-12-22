/**
 * EV-25: decisiones de identidad al enviar el paso 1 del registro.
 *
 * EV-23 reinicia el estado local cuando la cuenta devuelta por el
 * servidor no es la de la sesión guardada, para que una persona
 * nunca herede la evaluación de otra. Pero ese reinicio no debe
 * aplicarse al reenvío con sesión propia: si el servidor confirma
 * que la cuenta es la del token almacenado, es la misma persona
 * reanudando su registro, aunque el sessionId local venga de un
 * snapshot legacy o contaminado que no coincide con su id.
 */

export interface RegisterContactResultLike {
  user_id?: string | null;
  access_token?: string | null;
}

/** El servidor emitió sesión para la misma cuenta del token guardado. */
export function isOwnSessionResubmit(
  storedTokenSub: string | null | undefined,
  result: RegisterContactResultLike,
): boolean {
  return Boolean(
    result.access_token &&
    result.user_id &&
    storedTokenSub &&
    storedTokenSub === result.user_id,
  );
}

/**
 * EV-34: ¿el estado local puede conservarse al reenviar el
 * paso 1? Solo si el servidor confirma la sesión propia Y el
 * contacto guardado en los campos coincide con el enviado sin
 * contradecirlo. El reenvío con sesión propia conservaba
 * cualquier estado local, incluido un snapshot sellado con el
 * sessionId de la cuenta pero con campos, preferencias y
 * actividades de otra persona: al guardar el contacto propio
 * encima, ese estado ajeno subía cementado como propio.
 */
export function shouldKeepLocalStateOnResubmit(input: {
  ownSession: boolean;
  currentEmail?: string;
  currentWhatsapp?: string;
  email: string;
  whatsapp: string;
}): boolean {
  if (!input.ownSession) return false;
  const normalizeEmail = (value: string) => value.trim().toLowerCase();
  const digits = (value: string) => {
    const d = value.replace(/\D/g, '');
    return d.startsWith('00') ? d.slice(2) : d;
  };
  const currentEmail = normalizeEmail(input.currentEmail ?? '');
  const currentWhatsapp = digits(input.currentWhatsapp ?? '');
  const email = normalizeEmail(input.email);
  const whatsapp = digits(input.whatsapp);
  if (currentEmail && email && currentEmail !== email) return false;
  if (currentWhatsapp && whatsapp && currentWhatsapp !== whatsapp) return false;
  return Boolean(
    (currentEmail && email && currentEmail === email) ||
    (currentWhatsapp && whatsapp && currentWhatsapp === whatsapp),
  );
}

/**
 * EV-35: qué hacer con el formulario del paso 1 cuando cambia la
 * identidad probada.
 *
 * El efecto de prerrelleno vaciaba el formulario en cuanto la
 * identidad probada se perdía (validOwner pasaba a null), aunque
 * la persona estuviera escribiendo: en la E2E 2026-12-21, C
 * repitió el paso 1 y encontró los campos vacíos otra vez. Lo
 * que la persona escribió no es estado de ninguna cuenta: solo
 * se vacía si el formulario no está tocado, y solo se sustituye
 * por los datos de otra cuenta cuando la identidad probada pasa
 * a ser otra cuenta distinta (ahí los valores en pantalla sí
 * podrían ser de la cuenta anterior).
 */
export type ContactFormResetAction = 'keep' | 'reset-prefill' | 'reset-empty';

export function contactFormResetAction(input: {
  prevOwner: string | null;
  nextOwner: string | null;
  isDirty: boolean;
}): ContactFormResetAction {
  const { prevOwner, nextOwner, isDirty } = input;
  if (prevOwner === nextOwner) return 'keep';
  // Otra cuenta distinta probada: los valores en pantalla pueden
  // ser de la cuenta anterior; se sustituyen por los de la nueva.
  if (prevOwner !== null && nextOwner !== null) return 'reset-prefill';
  // Identidad ganada o perdida: con el formulario tocado se
  // conserva lo escrito; sin tocar, se prerrellena o se vacía.
  if (isDirty) return 'keep';
  return nextOwner !== null ? 'reset-prefill' : 'reset-empty';
}

export interface IdentityResetInput {
  currentSessionId?: string;
  currentContactKey?: string;
  newUserId: string;
  contactKey: string;
  ownSession: boolean;
  hasLegacyDataWithoutSession: boolean;
}

/**
 * ¿Debe el estado local empezar de cero para la cuenta devuelta?
 * Nunca en un reenvío con sesión propia; sí cuando es otra persona,
 * otra identidad o datos legacy sin sesión que los respalde.
 */
export function shouldResetForNewIdentity(input: IdentityResetInput): boolean {
  if (input.ownSession) return false;
  const isDifferentPerson = Boolean(input.currentContactKey) && input.currentContactKey !== input.contactKey;
  const identityChanged = Boolean(input.currentSessionId) && input.currentSessionId !== input.newUserId;
  return isDifferentPerson || identityChanged || input.hasLegacyDataWithoutSession;
}

/**
 * EV-29: ¿debe mostrarse el aviso de «sesión anterior» con sus
 * botones «Empezar de nuevo» / «Continuar mi evaluación»?
 *
 * Nunca con una sesión de cuenta válida: esa persona ya se
 * identificó, y «Empezar de nuevo» descartaba su sesión sin
 * avisar (borraba el token dejando el estado de autenticación
 * obsoleto) y la devolvía a «este contacto ya tiene una
 * evaluación». Con sesión de cuenta, el estado local ajeno se
 * descarta al sincronizar y la pantalla espera a la
 * sincronización; el aviso solo tiene sentido sin sesión de
 * cuenta, cuando los datos guardados pueden ser de otra persona
 * que usó este dispositivo.
 */
export function shouldShowPreviousSessionBanner(input: {
  hasAccountToken: boolean;
  hasPreviousSessionData: boolean;
  dismissed: boolean;
  recoveryNeeded: boolean;
}): boolean {
  if (input.hasAccountToken) return false;
  if (input.recoveryNeeded) return false;
  return input.hasPreviousSessionData && !input.dismissed;
}

/**
 * Feedback real (2026-12-22): la ventana «Empezar de nuevo /
 * Continuar mi evaluación» apareció y desapareció sola, saltando
 * al formulario sin dejar elegir. Causa: la condición del aviso se
 * deriva en vivo de estado que la sincronización de sesión muta
 * tras el primer pintado (descarta o hidrata el estado local,
 * verifica la identidad, activa recuperación o aparece un token
 * de cuenta): al completar la sync, `shouldShowPreviousSessionBanner`
 * pasa a false y la elección se desmonta sin que la persona haya
 * elegido.
 *
 * Corrección: una vez mostrada, la elección queda fijada (latch)
 * hasta que la persona elige una de las dos opciones. Ninguna
 * sincronización ni navegación automática la pisa.
 */
export function latchPreviousSessionBanner(
  previouslyShown: boolean,
  shouldShowNow: boolean,
  dismissed: boolean,
): boolean {
  if (dismissed) return false;
  return previouslyShown || shouldShowNow;
}
