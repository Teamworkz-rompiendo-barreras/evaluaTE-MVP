/**
 * EV-35: reintentos acotados de la sincronización de sesión.
 *
 * En la E2E 2026-12-21 (vista previa EV-34), la sesión de C se
 * quedó en «Comprobando tu sesión…» para siempre: el efecto de
 * reintento de AuthContext dependía de [syncPending, token,
 * load], y cuando un pase de sincronización terminaba sin
 * verificar, syncPending ya valía true y no cambiaba: el efecto
 * no se re-ejecutaba, el temporizador no se reprogramaba y el
 * contador de reintentos (10) era inalcanzable. Un solo pase
 * transitorio sin verificar (GET sin resolver por función en
 * frío, /me fallido tras recargar, PUT de sustitución
 * rechazado) bastaba para colgar la sesión sin salida ni error.
 *
 * La política es ahora explícita y acotada: mientras la sesión
 * esté pendiente se reintenta cada SYNC_RETRY_DELAY_MS hasta
 * SYNC_MAX_ATTEMPTS veces; agotados, la sesión pasa a un estado
 * terminal honesto (syncFailed) con reintento manual. Ninguna
 * pantalla muestra datos sin verificar en ningún caso.
 */

export const SYNC_RETRY_DELAY_MS = 4000;
export const SYNC_MAX_ATTEMPTS = 15;

export interface SyncRetryState {
  /** Hay sesión de cuenta cuya identidad aún no está verificada. */
  pending: boolean;
  /** Se agotaron los reintentos automáticos. */
  failed: boolean;
  /** Reintentos automáticos ya programados en esta racha. */
  attempts: number;
}

/** ¿Debe programarse otro reintento automático? */
export function shouldScheduleSyncRetry(state: SyncRetryState): boolean {
  return state.pending && !state.failed && state.attempts < SYNC_MAX_ATTEMPTS;
}

/** ¿La racha de reintentos automáticos se agotó sin verificar? */
export function isSyncRetryExhausted(state: SyncRetryState): boolean {
  return state.pending && state.attempts >= SYNC_MAX_ATTEMPTS;
}
