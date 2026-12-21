/**
 * EV-27: sincronización del progreso con la cuenta, con barrera de
 * hidratación y guardas estrictas de aislamiento entre cuentas.
 *
 * Diagnóstico (2026-12-21, E2E EV-25): con la sesión de A se vieron
 * los datos de C y el progreso de A se sobrescribió en el servidor.
 * Tres defectos lo permitían: las guardas de subida trataban un
 * sessionId ausente como propio, no había barrera de hidratación
 * (un PUT podía ganar la carrera al GET, con dos sincronizaciones
 * concurrentes), y el sello de identidad de EV-25 cementaba el
 * snapshot ajeno como propio.
 *
 * Este coordinador concentra la lógica para que sea verificable:
 *
 * - Barrera: ningún PUT hasta que la sincronización de la cuenta
 *   activa haya completado (GET resuelto con snapshot o con nulo
 *   definitivo). `hydratedFor` marca esa cuenta.
 * - Una sola sincronización por token: `signIn` y el `load()` de
 *   AUTH_CHANGED_EVENT comparten la misma promesa en curso.
 * - Guardas estrictas: se sube solo si el sessionId local es
 *   exactamente el id de la cuenta. Datos significativos con
 *   sessionId ausente o distinto se reinician, nunca se suben.
 * - Snapshot ajeno del servidor: no se sella (ver progressSync);
 *   se reinicia el estado local y se registra el incidente.
 *
 * EV-28 (bucle de recuperación, E2E 2026-12-21): con el snapshot
 * ajeno aún en el servidor, la persona completaba el paso 1 y la
 * sincronización posterior a guardar el token volvía a detectar
 * el snapshot ajeno y reiniciaba también el contacto recién
 * guardado: paso 2 → paso 1 en bucle, sin salida. El PUT awaited
 * del paso 1 era el único camino para sobrescribir el servidor
 * y su fallo era silencioso. Ahora, detectado un snapshot ajeno,
 * la cuenta entra en recuperación: el primer estado local con
 * identidad propia (sessionId de la cuenta y contacto de la
 * cuenta) sustituye al snapshot ajeno en el servidor —en la
 * propia sincronización o en la subida con debounce— y ningún
 * reinicio descarta datos propios ya guardados.
 *
 * EV-29 (estado tras el cierre de sesión, E2E 2026-12-21): con
 * la sesión de C, Datos Personales mostró los datos de A tras
 * recargar. La simulación con redux-persist real reprodujo la
 * supervivencia: una pestaña con un GET lento de la cuenta
 * anterior hidrató su estado después del purge del logout y lo
 * reescribió en persist:root; al arrancar, ese estado se
 * rehidrató y, con el GET de la nueva cuenta sin resolver, las
 * pantallas lo mostraron bajo la sesión nueva. Correcciones:
 * reset() invalida las sincronizaciones en vuelo (generación),
 * el estado local ajeno se descarta antes de sincronizar
 * (dropForeignLocalState), las guardas exigen coherencia de
 * contacto además de sessionId exacto, y las pantallas esperan
 * a la sincronización (isSyncPendingFor) en vez de mostrar
 * estado sin verificar.
 */
import type { AppDispatch, RootState } from '../app/store';
import { buildSnapshot, hasMeaningfulLocalData, hydrateFromServer } from './progressSync';
import type { ServerProgress } from './progressSync';
import { contactKeyFor } from './session';

export interface AccountSyncDeps {
  /** GET /api/progress; null si no se resolvió (red o error HTTP). */
  fetchProgress: (token: string) => Promise<ServerProgress | null>;
  /** PUT /api/progress; true si el servidor guardó. */
  putProgress: (token: string, snapshot: ReturnType<typeof buildSnapshot>) => Promise<boolean>;
  dispatch: AppDispatch;
  getState: () => RootState;
  /** Reinicia los slices de la evaluación y olvida la verificación de WhatsApp. */
  resetLocalEvaluation: () => void;
  /** Registro de incidentes de aislamiento (por defecto, consola). */
  logIncident?: (message: string) => void;
}

export type UploadOutcome =
  | 'uploaded'
  | 'unchanged'
  | 'blocked-barrier'
  | 'blocked-identity'
  | 'failed';

export interface AccountSync {
  sync: (token: string, accountId: string, accountContactKey?: string) => Promise<void>;
  uploadIfAllowed: (token: string, accountId: string) => Promise<UploadOutcome>;
  isHydratedFor: (accountId: string) => boolean;
  /**
   * EV-29: hay sesión de cuenta pero su sincronización aún no ha
   * completado (GET sin resolver o fallido). Mientras dure, las
   * pantallas no deben mostrar estado local sin verificar.
   */
  isSyncPendingFor: (accountId: string) => boolean;
  /**
   * EV-29: descarta el estado local que no pertenece a esta
   * cuenta antes de sincronizar (p. ej. rehidratado de
   * persist:root tras un cierre de sesión cuya limpieza otra
   * pestaña deshizo con una hidratación tardía). Devuelve true
   * si descartó datos.
   */
  dropForeignLocalState: (accountId: string, accountContactKey?: string) => boolean;
  /** EV-28: el servidor guarda un snapshot ajeno y la cuenta debe recuperarse completando su registro. */
  isRecoveryFor: (accountId: string) => boolean;
  reset: () => void;
}

export function createAccountSync(deps: AccountSyncDeps): AccountSync {
  const logIncident = deps.logIncident ?? ((message: string) => {
    // eslint-disable-next-line no-console
    console.error(`[EvaluaTE] Incidente de aislamiento: ${message}`);
  });
  let hydratedFor: string | null = null;
  let lastSynced = '';
  // EV-28: cuenta cuyo snapshot del servidor es ajeno. Mientras
  // dure, el estado local propio sustituye al del servidor en
  // cuanto exista (paso 1 completado) y nunca se reinicia.
  let recoveryFor: string | null = null;
  // EV-29: generación de sincronización. reset() la incrementa y
  // cualquier sincronización en vuelo de la generación anterior
  // se descarta al resolver su GET: en la E2E, una pestaña con un
  // GET lento de la cuenta anterior hidrató su estado después del
  // purge del logout y lo reescribió en persist:root, resucitando
  // los datos de la cuenta cerrada bajo la sesión siguiente.
  let generation = 0;
  const inFlight = new Map<string, Promise<void>>();
  const knownContactKeys = new Map<string, string>();

  function serializeCurrent(): string {
    return JSON.stringify(buildSnapshot(deps.getState()));
  }

  /** contactKey derivado de los campos de contacto locales; '' si no hay contacto. */
  function localContactKey(): string {
    const p = deps.getState().personal;
    const email = p.email ?? '';
    const whatsapp = p.whatsapp ?? '';
    if (!email.trim() && !whatsapp.trim()) return '';
    return contactKeyFor(email, whatsapp);
  }

  /**
   * EV-29: coherencia de contacto del estado local con la cuenta.
   * Un sessionId sellado sobre campos de otra persona (p. ej. por
   * una hidratación anterior defectuosa) no basta: si el contacto
   * local contradice el de la cuenta, el estado es ajeno.
   */
  function contactCoherent(accountId: string, accountContactKey?: string): boolean {
    const known = accountContactKey ?? knownContactKeys.get(accountId);
    if (!known) return true;
    const local = localContactKey();
    return !local || local === known;
  }

  /**
   * EV-28: ¿el estado local es de esta cuenta y puede sustituir
   * al snapshot ajeno del servidor? Exige sessionId exacto de la
   * cuenta, datos significativos y, si se conoce el contacto de
   * la cuenta, que el contacto local sea ese mismo.
   */
  function localStateIsOwn(accountId: string, accountContactKey?: string): boolean {
    const state = deps.getState();
    if (state.personal.sessionId !== accountId) return false;
    if (!hasMeaningfulLocalData(state)) return false;
    if (accountContactKey) {
      const localKey = contactKeyFor(state.personal.email ?? '', state.personal.whatsapp ?? '');
      if (localKey !== accountContactKey) return false;
    }
    return true;
  }

  async function doSync(token: string, accountId: string, accountContactKey?: string): Promise<void> {
    const gen = generation;
    if (accountContactKey) knownContactKeys.set(accountId, accountContactKey);
    const contactKey = accountContactKey ?? knownContactKeys.get(accountId);
    const data = await deps.fetchProgress(token);
    // EV-29: si la sesión se cerró (reset) mientras el GET estaba
    // en vuelo, su resultado ya no pertenece a ninguna sesión
    // viva: se descarta sin hidratar ni persistir nada.
    if (gen !== generation) return;
    if (!data) {
      // GET no resuelto: la barrera sigue cerrada y se reintentará
      // en la próxima sincronización o subida programada.
      return;
    }
    if (data.progress) {
      const result = hydrateFromServer(deps.dispatch, data, {
        accountId,
        accountContactKey: contactKey,
        localPersonal: deps.getState().personal,
      });
      if (result.status === 'foreign') {
        // EV-28: recuperación sin bucle. Si la persona ya guardó
        // su paso 1 con esta sesión, su estado propio sustituye
        // al snapshot ajeno en el servidor; reiniciarlo la
        // devolvía al paso 1 vacío una y otra vez. Si la subida
        // falla, el estado propio se conserva y la subida con
        // debounce reintentará: nunca se descarta.
        if (localStateIsOwn(accountId, contactKey)) {
          const snapshot = buildSnapshot(deps.getState());
          const ok = await deps.putProgress(token, snapshot);
          if (gen !== generation) return;
          if (ok) {
            logIncident(
              'el snapshot del servidor no pertenecía a la cuenta de la sesión; ' +
              'se ha sustituido por el estado propio de la cuenta.',
            );
            recoveryFor = null;
            lastSynced = JSON.stringify(snapshot);
          } else {
            logIncident(
              'el snapshot del servidor no pertenece a la cuenta de la sesión y no se ' +
              'pudo sustituir todavía; se conserva el estado propio y se reintentará.',
            );
            recoveryFor = accountId;
            lastSynced = '';
          }
        } else {
          logIncident(
            'el snapshot del servidor no pertenece a la cuenta de la sesión; ' +
            'no se ha aplicado y el estado local se reinicia.',
          );
          deps.resetLocalEvaluation();
          recoveryFor = accountId;
          lastSynced = serializeCurrent();
        }
      } else {
        recoveryFor = null;
        lastSynced = serializeCurrent();
      }
    } else if (hasMeaningfulLocalData(deps.getState())) {
      // Sin snapshot en el servidor no hay nada ajeno que recuperar.
      recoveryFor = null;
      if (localStateIsOwn(accountId, contactKey)) {
        // Primera sincronización tras registrarse: sube lo local,
        // solo porque la sesión local es exactamente esta cuenta
        // y su contacto no contradice el de la cuenta (EV-29).
        const snapshot = buildSnapshot(deps.getState());
        const ok = await deps.putProgress(token, snapshot);
        if (gen !== generation) return;
        if (ok) lastSynced = JSON.stringify(snapshot);
      } else {
        // EV-27: datos con sessionId ausente o de otra identidad
        // nunca suben a esta cuenta; se reinician.
        deps.resetLocalEvaluation();
        lastSynced = serializeCurrent();
      }
    } else {
      recoveryFor = null;
      lastSynced = serializeCurrent();
    }
    hydratedFor = accountId;
  }

  function sync(token: string, accountId: string, accountContactKey?: string): Promise<void> {
    const existing = inFlight.get(token);
    if (existing) return existing;
    const promise = doSync(token, accountId, accountContactKey)
      .catch(() => { /* sin conexión: la barrera sigue cerrada */ })
      .finally(() => { inFlight.delete(token); });
    inFlight.set(token, promise);
    return promise;
  }

  async function uploadIfAllowed(token: string, accountId: string): Promise<UploadOutcome> {
    if (hydratedFor !== accountId) {
      // Barrera: antes de subir nada, completar la sincronización.
      void sync(token, accountId, knownContactKeys.get(accountId));
      return 'blocked-barrier';
    }
    const localSessionId = deps.getState().personal.sessionId;
    // EV-29: el sessionId exacto no basta si el contacto local
    // contradice el de la cuenta (sessionId sellado sobre campos
    // de otra persona): ese estado nunca sube a esta cuenta.
    if (localSessionId !== accountId || !contactCoherent(accountId)) {
      if (hasMeaningfulLocalData(deps.getState())) {
        deps.resetLocalEvaluation();
        lastSynced = serializeCurrent();
      }
      return 'blocked-identity';
    }
    const snapshot = buildSnapshot(deps.getState());
    const serialized = JSON.stringify(snapshot);
    if (serialized === lastSynced) return 'unchanged';
    const ok = await deps.putProgress(token, snapshot);
    if (ok) {
      lastSynced = serialized;
      // EV-28: la subida propia ha sustituido cualquier snapshot
      // ajeno que quedara en el servidor; la recuperación termina.
      if (recoveryFor === accountId) recoveryFor = null;
      return 'uploaded';
    }
    return 'failed';
  }

  return {
    sync,
    uploadIfAllowed,
    isHydratedFor: (accountId: string) => hydratedFor === accountId,
    isSyncPendingFor: (accountId: string) => hydratedFor !== accountId,
    dropForeignLocalState: (accountId: string, accountContactKey?: string) => {
      if (accountContactKey) knownContactKeys.set(accountId, accountContactKey);
      if (!hasMeaningfulLocalData(deps.getState())) return false;
      const localSessionId = deps.getState().personal.sessionId;
      if (localSessionId === accountId && contactCoherent(accountId, accountContactKey)) {
        return false;
      }
      logIncident(
        'el estado local guardado no pertenece a la cuenta de la sesión; ' +
        'se descarta antes de sincronizar.',
      );
      deps.resetLocalEvaluation();
      lastSynced = serializeCurrent();
      return true;
    },
    isRecoveryFor: (accountId: string) => recoveryFor === accountId,
    reset: () => {
      generation += 1;
      hydratedFor = null;
      lastSynced = '';
      recoveryFor = null;
      inFlight.clear();
      knownContactKeys.clear();
    },
  };
}
