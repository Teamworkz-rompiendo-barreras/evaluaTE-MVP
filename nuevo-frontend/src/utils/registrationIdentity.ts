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
