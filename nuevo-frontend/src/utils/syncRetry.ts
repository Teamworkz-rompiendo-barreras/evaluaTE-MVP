/**
 * EV-35/EV-36: reintentos acotados de la sincronización de sesión
 * con estado terminal garantizado por construcción.
 *
 * EV-35 (E2E 2026-12-21, cuenta C): el reintento dependía de que
 * syncPending cambiara de valor y se programaba una sola vez; un
 * segundo pase transitorio sin verificar colgaba la sesión en
 * «Comprobando tu sesión…» para siempre. La corrección contó 15
 * intentos de un temporizador de 4 s.
 *
 * EV-36 (E2E 2026-12-21, cuenta A): contar ticks no garantiza el
 * terminal. En una pestaña en segundo plano Chrome limita los
 * temporizadores a ~1 por minuto (intensive throttling, incluido
 * el abort de las peticiones), así que 15 ticks se estiran a
 * ~15 minutos y una recarga reinicia la cuenta. Además, el
 * contador se reiniciaba con cualquier parpadeo de syncPending:
 * una load() tardía volvía a poner pendiente una sesión ya
 * verificada y la racha empezaba de cero. Y la puerta podía
 * bloquear con syncPending=false (identidad sin verificar o
 * cuenta sin cargar) con la maquinaria de reintentos apagada.
 *
 * La política EV-36 gobierna la racha de «sesión sin resolver»
 * (sesión de cuenta sin identidad verificada con su cuenta
 * cargada), no syncPending:
 *
 * - Plazo de reloj: la racha recuerda cuándo la sesión quedó sin
 *   resolver. Al cumplirse SYNC_DEADLINE_MS o SYNC_MAX_PASSES
 *   pases completados sin verificar, la sesión pasa a terminal
 *   (error honesto con reintento manual). Date.now() no sufre
 *   throttling: el plazo se comprueba al completar cada pase, en
 *   cada tick y al volver la pestaña a visible, así que el
 *   terminal llega como tarde plazo + un pase, aunque los ticks
 *   lleguen cada minuto.
 * - Intentos por pases completados: cada pase de sincronización
 *   que termina sin verificar suma uno. La racha solo se
 *   reinicia con verificación probada, reintento manual o cambio
 *   de cuenta; un parpadeo de syncPending nunca la reinicia.
 *
 * Ninguna pantalla muestra datos sin verificar en ningún caso.
 */

export const SYNC_RETRY_DELAY_MS = 4000;
export const SYNC_MAX_PASSES = 15;
export const SYNC_DEADLINE_MS = 40000;

/** Racha de sesión sin resolver de una cuenta. */
export interface SyncStreak {
  /** sub de la cuenta de la racha; null sin sesión de cuenta. */
  sub: string | null;
  /** Instante (Date.now) en que la sesión quedó sin resolver. */
  unresolvedSince: number | null;
  /** Pases de sincronización completados sin verificar. */
  passes: number;
  /** Racha agotada: estado terminal con reintento manual. */
  failed: boolean;
}

export function emptyStreak(): SyncStreak {
  return { sub: null, unresolvedSince: null, passes: 0, failed: false };
}

/**
 * EV-37 (segunda cuenta colgada, E2E 2026-12-22): la puerta de
 * ProtectedRoute bloquea con identidad sin verificar o cuenta sin
 * cargar, y también con authLoading o syncPending en true aunque
 * la identidad esté verificada y la cuenta coincida.
 * Esos estados quedaban fuera de la maquinaria de
 * reintentos/terminal: spinner sin salida por construcción. La
 * maquinaria se gobierna ahora por «puerta bloqueada», la unión
 * exacta de las condiciones que pintan «Comprobando tu
 * sesión…»: todo estado que bloquea entra en la racha y llega
 * al terminal por plazo de reloj.
 */
export function isGateBlocked(input: {
  isAccountSession: boolean;
  loading: boolean;
  syncPending: boolean;
  identityVerified: boolean;
  accountMatches: boolean;
}): boolean {
  if (!input.isAccountSession) return false;
  return input.loading || input.syncPending ||
    !(input.identityVerified && input.accountMatches);
}

/**
 * EV-37: el plazo de la racha sobrevive a la recarga. Recargar
 * durante la espera reiniciaba la cuenta desde cero (E2E:
 * recarga + 2 min sin terminal), así que el inicio de la racha
 * se persiste por cuenta (sessionStorage en AuthContext) y se
 * restaura al volver. Un inicio demasiado antiguo no se
 * restaura: una sesión nueva al día siguiente empieza su propio
 * plazo en vez de heredar un terminal caducado.
 */
export const SYNC_STREAK_MAX_AGE_MS = 10 * 60 * 1000;

export interface PersistedStreak {
  sub: string;
  unresolvedSince: number;
}

export function serializeStreak(streak: SyncStreak): string | null {
  if (!streak.sub || streak.unresolvedSince === null) return null;
  const persisted: PersistedStreak = { sub: streak.sub, unresolvedSince: streak.unresolvedSince };
  return JSON.stringify(persisted);
}

export function parsePersistedStreak(raw: string | null): PersistedStreak | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<PersistedStreak>;
    if (typeof parsed.sub !== 'string' || !parsed.sub) return null;
    if (typeof parsed.unresolvedSince !== 'number' || !Number.isFinite(parsed.unresolvedSince)) return null;
    return { sub: parsed.sub, unresolvedSince: parsed.unresolvedSince };
  } catch {
    return null;
  }
}

/**
 * Racha restaurada tras recargar: conserva el inicio original si
 * es de esta cuenta y reciente; el plazo se juzga desde ese
 * inicio, así que una espera que ya superó el plazo llega al
 * terminal en la primera comprobación en vez de empezar de cero.
 */
export function restoreStreak(
  persisted: PersistedStreak | null,
  sub: string,
  now: number,
): SyncStreak {
  if (
    persisted && persisted.sub === sub &&
    now - persisted.unresolvedSince >= 0 &&
    now - persisted.unresolvedSince <= SYNC_STREAK_MAX_AGE_MS
  ) {
    const streak: SyncStreak = {
      sub, unresolvedSince: persisted.unresolvedSince, passes: 0, failed: false,
    };
    return checkStreakDeadline(streak, now);
  }
  return markUnresolved(emptyStreak(), sub, now);
}

/** La racha de otra cuenta no se hereda: cambiar de cuenta la reinicia. */
export function streakForSub(streak: SyncStreak, sub: string | null): SyncStreak {
  if (streak.sub === sub) return streak;
  return { sub, unresolvedSince: null, passes: 0, failed: false };
}

/** Marca el inicio de la racha si aún no estaba marcada para esta cuenta. */
export function markUnresolved(streak: SyncStreak, sub: string, now: number): SyncStreak {
  const current = streakForSub(streak, sub);
  if (current.unresolvedSince !== null) return current;
  return { ...current, unresolvedSince: now };
}

/** ¿La racha cumplió el plazo de reloj o el máximo de pases? */
export function isStreakExhausted(streak: SyncStreak, now: number): boolean {
  if (streak.passes >= SYNC_MAX_PASSES) return true;
  return streak.unresolvedSince !== null && now - streak.unresolvedSince >= SYNC_DEADLINE_MS;
}

/**
 * Registra un pase de sincronización completado sin verificar.
 * El pase suma aunque syncPending parpadeara entre pases: la
 * racha solo la reinician la verificación, el reintento manual
 * o el cambio de cuenta.
 */
export function recordUnresolvedPass(streak: SyncStreak, sub: string, now: number): SyncStreak {
  const current = markUnresolved(streak, sub, now);
  const next: SyncStreak = { ...current, passes: current.passes + 1 };
  return { ...next, failed: next.failed || isStreakExhausted(next, now) };
}

/** Comprueba el plazo sin registrar pase (ticks, vuelta a visible). */
export function checkStreakDeadline(streak: SyncStreak, now: number): SyncStreak {
  if (streak.failed || streak.unresolvedSince === null) return streak;
  return isStreakExhausted(streak, now) ? { ...streak, failed: true } : streak;
}

/** Verificación probada: la racha se cierra. */
export function recordVerified(_streak: SyncStreak, sub: string): SyncStreak {
  return { sub, unresolvedSince: null, passes: 0, failed: false };
}

/** Reintento manual tras el terminal: racha nueva para la misma cuenta. */
export function resetStreakForRetry(sub: string, now: number): SyncStreak {
  return { sub, unresolvedSince: now, passes: 0, failed: false };
}

/** ¿Debe programarse otro reintento automático? */
export function shouldScheduleSyncRetry(streak: SyncStreak, unresolved: boolean): boolean {
  return unresolved && !streak.failed;
}

/**
 * Espera antes de reintentar un guardado que falló: 5 s, 10 s, 20 s,
 * 40 s y, desde ahí, un minuto. Crece para no insistir contra un
 * servidor caído y nunca deja de intentarlo mientras la página siga
 * abierta. Al recuperar la conexión o volver a la pestaña se
 * reintenta al momento, sin esperar.
 */
export const UPLOAD_RETRY_BASE_MS = 5000;
export const UPLOAD_RETRY_MAX_MS = 60000;

export function uploadRetryDelay(failures: number): number {
  const attempt = Math.max(1, Math.floor(failures));
  return Math.min(UPLOAD_RETRY_MAX_MS, UPLOAD_RETRY_BASE_MS * 2 ** Math.min(attempt - 1, 10));
}
