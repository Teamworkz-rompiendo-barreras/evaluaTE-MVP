/**
 * EV-39: cuenta conocida de la sesión sin depender de /me.
 *
 * E2E 2026-12-22 (recuperación de C, doble canal): la entrada y
 * el paso 1 funcionaron, pero al pasar a preferencias la sesión
 * quedó en «Comprobando tu sesión…» hasta el terminal, y ni
 * «Reintentar» ni recargar lo resolvían. La reproducción local
 * con la app real mostró el mecanismo: si /api/auth/me falla
 * (503 de una instancia serverless saturada tras la ráfaga del
 * paso 1: registro + PUT inmediato + /me de load() + /me de
 * syncNow() + GET de progreso + PUT de verificación), el
 * progreso puede guardarse y verificarse en el coordinador,
 * pero la puerta de ProtectedRoute exige además la cuenta
 * cargada coincidiendo con el token. Sin cuenta, la puerta no
 * abre nunca aunque el servidor guarde el estado propio, y al
 * recargar se repite: la cuenta solo vivía en memoria.
 *
 * La cuenta ya viene confirmada por el servidor en el canje
 * del código y en la respuesta del registro (paso 1): no hace
 * falta pedir /me otra vez en esa ráfaga, y puede persistirse
 * junto al token para que una recarga no dependa de /me. Solo
 * se usa si su id es exactamente el sub del token; los canales
 * persistidos podrían quedar obsoletos si cambian en otra
 * sesión, y en ese caso el snapshot propio se clasifica ajeno
 * y se entra en recuperación (nunca se hidrata estado de otra
 * cuenta: el contacto ajeno no coincide con los canales
 * propios, ni siquiera obsoletos, porque un canal no puede
 * pertenecer a dos cuentas).
 */

export interface KnownAccount {
  id: string;
  email: string | null;
  whatsapp: string | null;
  firstName: string | null;
  lastName: string | null;
  /** Cuenta antigua solo-WhatsApp: debe añadir su correo. */
  needsEmailMigration?: boolean;
  hasRecoveryCode?: boolean;
}

export const ACCOUNT_STORAGE_KEY = 'evaluate-account';

export function serializeKnownAccount(account: KnownAccount): string {
  return JSON.stringify({
    id: account.id,
    email: account.email ?? null,
    whatsapp: account.whatsapp ?? null,
    firstName: account.firstName ?? null,
    lastName: account.lastName ?? null,
    // Sin estos dos avisos, al recargar se perdía «añade tu correo»
    // y volvía a ofrecerse un código de recuperación ya creado.
    ...(typeof account.needsEmailMigration === 'boolean' ? { needsEmailMigration: account.needsEmailMigration } : {}),
    ...(typeof account.hasRecoveryCode === 'boolean' ? { hasRecoveryCode: account.hasRecoveryCode } : {}),
  });
}

export function parseKnownAccount(raw: string | null | undefined): KnownAccount | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (typeof parsed['id'] !== 'string' || !parsed['id'].startsWith('acc_')) return null;
    const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
    return {
      id: parsed['id'],
      email: str(parsed['email']),
      whatsapp: str(parsed['whatsapp']),
      firstName: str(parsed['firstName']),
      lastName: str(parsed['lastName']),
      ...(typeof parsed['needsEmailMigration'] === 'boolean' ? { needsEmailMigration: parsed['needsEmailMigration'] } : {}),
      ...(typeof parsed['hasRecoveryCode'] === 'boolean' ? { hasRecoveryCode: parsed['hasRecoveryCode'] } : {}),
    };
  } catch {
    return null;
  }
}

/**
 * La cuenta conocida solo sirve para el token de su misma
 * cuenta: una cuenta persistida de otra persona en este
 * dispositivo nunca aporta canales ni abre la puerta.
 */
export function knownAccountForToken(
  account: KnownAccount | null | undefined,
  sub: string | null | undefined,
): KnownAccount | null {
  if (!account || !sub || account.id !== sub) return null;
  return account;
}
