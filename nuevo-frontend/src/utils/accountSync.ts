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
 */
import type { AppDispatch, RootState } from '../app/store';
import { buildSnapshot, hasMeaningfulLocalData, hydrateFromServer } from './progressSync';
import type { ServerProgress } from './progressSync';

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
  reset: () => void;
}

export function createAccountSync(deps: AccountSyncDeps): AccountSync {
  const logIncident = deps.logIncident ?? ((message: string) => {
    // eslint-disable-next-line no-console
    console.error(`[EvaluaTE] Incidente de aislamiento: ${message}`);
  });
  let hydratedFor: string | null = null;
  let lastSynced = '';
  const inFlight = new Map<string, Promise<void>>();
  const knownContactKeys = new Map<string, string>();

  function serializeCurrent(): string {
    return JSON.stringify(buildSnapshot(deps.getState()));
  }

  async function doSync(token: string, accountId: string, accountContactKey?: string): Promise<void> {
    if (accountContactKey) knownContactKeys.set(accountId, accountContactKey);
    const contactKey = accountContactKey ?? knownContactKeys.get(accountId);
    const data = await deps.fetchProgress(token);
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
        logIncident(
          'el snapshot del servidor no pertenece a la cuenta de la sesión; ' +
          'no se ha aplicado y el estado local se reinicia.',
        );
        deps.resetLocalEvaluation();
      }
      lastSynced = serializeCurrent();
    } else if (hasMeaningfulLocalData(deps.getState())) {
      const localSessionId = deps.getState().personal.sessionId;
      if (localSessionId === accountId) {
        // Primera sincronización tras registrarse: sube lo local,
        // solo porque la sesión local es exactamente esta cuenta.
        const snapshot = buildSnapshot(deps.getState());
        const ok = await deps.putProgress(token, snapshot);
        if (ok) lastSynced = JSON.stringify(snapshot);
      } else {
        // EV-27: datos con sessionId ausente o de otra identidad
        // nunca suben a esta cuenta; se reinician.
        deps.resetLocalEvaluation();
        lastSynced = serializeCurrent();
      }
    } else {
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
    if (localSessionId !== accountId) {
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
      return 'uploaded';
    }
    return 'failed';
  }

  return {
    sync,
    uploadIfAllowed,
    isHydratedFor: (accountId: string) => hydratedFor === accountId,
    reset: () => {
      hydratedFor = null;
      lastSynced = '';
      inFlight.clear();
      knownContactKeys.clear();
    },
  };
}
