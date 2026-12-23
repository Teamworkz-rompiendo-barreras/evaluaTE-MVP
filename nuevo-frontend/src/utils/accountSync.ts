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
 * a la sincronización (isHydratedFor) en vez de mostrar
 * estado sin verificar.
 *
 * EV-30 (bucle de recuperación, E2E 2026-12-21): la cuenta C
 * tiene correo y WhatsApp; su fila guardaba un snapshot ajeno y
 * la recuperación EV-28 entró en bucle: el paso 1 se enviaba y
 * volvía vacío con el aviso de recuperación. La coherencia de
 * EV-29 comparaba la clave única de contacto, que prefiere el
 * correo (email:… según /me), con la del estado local enviado
 * solo por WhatsApp (whatsapp:…): el estado propio se
 * descartaba antes de sincronizar y la sustitución nunca
 * ocurría. Corrección: coherencia canal a canal (coincidir en
 * un canal sin contradecir ninguno), adopción del estado con
 * el contacto de la cuenta en recuperación, y descarte solo
 * del estado realmente ajeno.
 *
 * EV-32 (renacer tras el borrado, E2E 2026-12-21): tras borrar
 * sus datos, B reentró en falsa recuperación y su paso 1 entró
 * en bucle. El borrado no invalidaba la sincronización: una
 * subida tardía podía recrear el snapshot borrado, y un
 * snapshot sin identidad (o legacy con el contacto solo en
 * contactKey) se clasificaba ajeno. Correcciones: el token
 * borrado queda invalidado (invalidateToken), un snapshot sin
 * identidad es inicio limpio (handleCleanStart) y el servidor
 * rechaza PUT con el token del borrado.
 *
 * EV-33 (recuperación de A en bucle silencioso, E2E 2026-12-21):
 * con el snapshot ajeno en su fila, A completaba el paso 1 y
 * volvía al paso 1 en blanco sin error. El juicio de estado
 * propio exigía coincidir con el contacto de la cuenta incluso
 * cuando ese contacto aún no se conocía en la sincronización
 * (/me sin resolver): el paso 1 propio se juzgaba ajeno, la
 * rama de recuperación lo reiniciaba sin subir nada y el
 * servidor conservaba el snapshot ajeno. Correcciones: con el
 * contacto desconocido, el sessionId exacto basta para
 * sustituir (localStateIsOwn); la página del paso 1 verifica
 * la sustitución con una sincronización antes de avanzar y
 * muestra error conservando el formulario si no se guardó; y
 * los fallos de subida con debounce dejan de ser silenciosos
 * (saveError en AuthContext).
 *
 * EV-34 (datos de A bajo la sesión de C, E2E 2026-12-21 fase
 * 7.4): tras recuperarse A y reentrar limpiamente, C entró en
 * recuperación y, tras recargar, mostró los datos de A. La
 * fila de C guardaba un snapshot de A sellado con el sessionId
 * de C. Una sincronización sin los canales de C conocidos lo
 * clasificaba propio por el sello y lo hidrataba; la
 * deduplicación por token devolvía esa misma promesa a la
 * sincronización posterior ya informada, que nunca corría; y
 * las pantallas renderizaban el estado local sin identidad
 * verificada. Correcciones: ningún snapshot con datos se
 * hidrata sin coincidencia de contacto probada (progressSync),
 * una sync informada encadena tras otra sin canales en vuelo,
 * ninguna subida sale sin identidad probada (salvo la
 * sustitución de recuperación, que el servidor valida), y
 * isIdentityVerifiedFor dice a las pantallas cuándo pueden
 * mostrar datos personales.
 *
 * EV-35 (sesión colgada en «Comprobando tu sesión…», E2E
 * 2026-12-21 fase 7): con EV-34 el aislamiento aguantaba, pero
 * la sesión de C no resolvía nunca. Un pase de sincronización
 * puede terminar sin verificar de forma legítima y transitoria
 * (GET sin resolver, snapshot aún sin verificar por canales
 * desconocidos, PUT de sustitución rechazado una vez): este
 * coordinador deja la barrera cerrada y la identidad sin
 * probar, sin mostrar ni descartar nada. Quien debe resolver
 * es AuthContext, reintentando con /me refrescado en una racha
 * acotada (utils/syncRetry) hasta verificar o agotar los
 * intentos y mostrar un error con reintento manual. Antes el
 * reintento dependía de que syncPending cambiara de valor y
 * se programaba una sola vez: un segundo pase transitorio
 * colgaba la sesión para siempre.
 */
import type { AppDispatch, RootState } from '../app/store';
import { buildSnapshot, hasMeaningfulLocalData, hydrateFromServer } from './progressSync';
import type { ServerProgress } from './progressSync';
import { contactKeyFor, contactsContradict, contactsMatch } from './session';
import type { AccountContacts } from './session';

export interface AccountSyncDeps {
  /** GET /api/progress; null si no se resolvió (red o error HTTP). */
  fetchProgress: (token: string) => Promise<ServerProgress | null>;
  /** PUT /api/progress; true si el servidor guardó. */
  putProgress: (token: string, snapshot: ReturnType<typeof buildSnapshot>) => Promise<boolean>;
  dispatch: AppDispatch;
  getState: () => RootState;
  /** Reinicia los slices de la evaluación y olvida la verificación de WhatsApp. */
  resetLocalEvaluation: () => void;
  /**
   * EV-30: adopta el estado local como de esta cuenta (sessionId
   * = id de la cuenta). Solo se invoca cuando el contacto local
   * coincide con un canal de la cuenta y no contradice ninguno:
   * en recuperación, el paso 1 recién enviado puede traer un
   * sessionId temporal o de una sesión anterior y debe poder
   * sustituir al snapshot ajeno en vez de descartarse.
   */
  adoptLocalIdentity?: (accountId: string) => void;
  /** Registro de incidentes de aislamiento (por defecto, consola). */
  logIncident?: (message: string) => void;
  /**
   * EV-38: límite de un pase de sincronización. Un GET colgado
   * (invocación serverless saturada, abort limitado en segundo
   * plano) dejaba la promesa en vuelo para siempre y todos los
   * pases siguientes la heredaban sin reintentar de verdad. Al
   * cumplirse el límite el pase termina sin verificar y el
   * siguiente reintenta con una petición nueva.
   */
  syncTimeoutMs?: number;
  /**
   * Momento (ms) del último cambio local de esta cuenta que aún no
   * se ha guardado en el servidor, o null si no hay ninguno. Si es
   * posterior al snapshot del servidor, al sincronizar se sube el
   * estado local en vez de sustituirlo: cerrar o recargar antes de
   * que terminase el guardado hacía perder las últimas respuestas.
   */
  unsavedLocalSince?: (accountId: string) => number | null;
}

/** true si el snapshot del servidor es anterior al instante dado. */
function serverOlderThan(updatedAt: string | null | undefined, at: number): boolean {
  if (!updatedAt) return true;
  let iso = String(updatedAt).trim().replace(' ', 'T');
  // El servidor guarda la fecha en UTC sin zona horaria.
  if (!/(Z|[+-]\d\d:?\d\d)$/.test(iso)) iso += 'Z';
  const time = Date.parse(iso);
  // Fecha ilegible: no se puede probar que lo local sea más nuevo.
  if (Number.isNaN(time)) return false;
  return time <= at;
}

export type UploadOutcome =
  | 'uploaded'
  | 'unchanged'
  | 'blocked-barrier'
  | 'blocked-identity'
  | 'blocked-deleted'
  | 'failed';

export interface AccountSync {
  sync: (token: string, accountId: string, accountContactKey?: string, accountContacts?: AccountContacts) => Promise<void>;
  uploadIfAllowed: (token: string, accountId: string) => Promise<UploadOutcome>;
  isHydratedFor: (accountId: string) => boolean;
  /**
   * Hay datos de esta cuenta en el dispositivo que el servidor aún
   * no ha confirmado. Cerrar la sesión en ese momento los perdería.
   */
  hasUnsyncedChanges: (accountId: string) => boolean;
  /**
   * EV-34: la identidad del estado local está probada para esta
   * cuenta (sincronización completada y estado vacío, propio
   * probado por contacto, o aceptado por el servidor). Mientras
   * sea false, ninguna pantalla muestra datos personales,
   * actividades, CV ni informe de ese estado.
   */
  isIdentityVerifiedFor: (accountId: string) => boolean;
  /**
   * EV-29: descarta el estado local que no pertenece a esta
   * cuenta antes de sincronizar (p. ej. rehidratado de
   * persist:root tras un cierre de sesión cuya limpieza otra
   * pestaña deshizo con una hidratación tardía). Devuelve true
   * si descartó datos.
   */
  dropForeignLocalState: (accountId: string, accountContactKey?: string, accountContacts?: AccountContacts) => boolean;
  /** EV-28: el servidor guarda un snapshot ajeno y la cuenta debe recuperarse completando su registro. */
  isRecoveryFor: (accountId: string) => boolean;
  /**
   * EV-32: invalida un token tras borrar los datos de su cuenta.
   * Ninguna sincronización ni subida con ese token vuelve a tocar
   * el servidor: un PUT tardío (debounce o pestaña que aún no
   * procesó el cierre) recreaba el snapshot borrado y la cuenta
   * renacía en falsa recuperación. Un acceso nuevo emite otro
   * token y no queda afectado.
   */
  invalidateToken: (token: string) => void;
  reset: () => void;
}

export function createAccountSync(deps: AccountSyncDeps): AccountSync {
  const logIncident = deps.logIncident ?? ((message: string) => {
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
  // EV-32: tokens invalidados por un borrado de datos. No se
  // limpian en reset(): el token borrado ya no está en el
  // almacenamiento, pero una subida con debounce ya programada
  // conserva su referencia y debe seguir bloqueada.
  const invalidatedTokens = new Set<string>();
  // EV-34: la promesa en vuelo recuerda si su sincronización
  // conocía los canales de la cuenta. Una sync informada que
  // llega mientras otra sin canales está en vuelo encadena una
  // segunda pasada informada en vez de heredar la primera: la
  // deduplicación ciega dejaba sin ejecutar la única sync capaz
  // de reconocer un snapshot sellado ajeno (fallo 7.4).
  const inFlight = new Map<string, { promise: Promise<void>; informed: boolean }>();
  // EV-34: cuenta activa del coordinador. Sincronizar otra
  // cuenta invalida la anterior (generación) aunque nadie haya
  // llamado a reset(): un cambio de token sin cierre previo no
  // debe arrastrar hidratación ni verificación de la cuenta
  // anterior.
  let activeAccountId: string | null = null;
  // EV-34: cuenta cuyo estado local quedó probado (hidratado
  // con contacto coincidente, sustituido y aceptado por el
  // servidor, o reiniciado a vacío). Los cambios posteriores de
  // la propia sesión (actividades, CV) heredan esa prueba
  // mientras sessionId y contacto sigan siendo los de la cuenta.
  let verifiedFor: string | null = null;
  const knownContactKeys = new Map<string, string>();
  // EV-30: canales conocidos de cada cuenta (correo y WhatsApp
  // según /me). La coherencia se compara canal a canal: la clave
  // única prefiere el correo y rechazaba el estado propio de una
  // cuenta dual enviado solo por WhatsApp.
  const knownContacts = new Map<string, AccountContacts>();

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

  /** Canales de contacto del estado local. */
  function localContacts(): AccountContacts {
    const p = deps.getState().personal;
    return { email: p.email ?? '', whatsapp: p.whatsapp ?? '' };
  }

  function rememberContacts(accountId: string, accountContactKey?: string, accountContacts?: AccountContacts): void {
    if (accountContactKey) knownContactKeys.set(accountId, accountContactKey);
    if (accountContacts && (accountContacts.email || accountContacts.whatsapp)) {
      knownContacts.set(accountId, accountContacts);
    }
  }

  /**
   * EV-29: coherencia de contacto del estado local con la cuenta.
   * Un sessionId sellado sobre campos de otra persona (p. ej. por
   * una hidratación anterior defectuosa) no basta: si el contacto
   * local contradice el de la cuenta, el estado es ajeno.
   * EV-30: la comparación es canal a canal cuando se conocen los
   * canales de la cuenta; la clave única (que prefiere el
   * correo) rechazaba el estado propio de una cuenta con correo
   * y WhatsApp enviado solo por WhatsApp.
   */
  function contactCoherent(accountId: string, accountContactKey?: string, accountContacts?: AccountContacts): boolean {
    const contacts = accountContacts ?? knownContacts.get(accountId);
    if (contacts && (contacts.email || contacts.whatsapp)) {
      return !contactsContradict(localContacts(), contacts);
    }
    const known = accountContactKey ?? knownContactKeys.get(accountId);
    if (!known) return true;
    const local = localContactKey();
    return !local || local === known;
  }

  /** ¿El contacto local coincide con algún canal de la cuenta sin contradecir ninguno? */
  function contactMatchesAccount(accountId: string, accountContactKey?: string, accountContacts?: AccountContacts): boolean {
    const contacts = accountContacts ?? knownContacts.get(accountId);
    if (contacts && (contacts.email || contacts.whatsapp)) {
      return contactsMatch(localContacts(), contacts) && !contactsContradict(localContacts(), contacts);
    }
    const known = accountContactKey ?? knownContactKeys.get(accountId);
    if (!known) return false;
    return localContactKey() === known;
  }

  /** EV-34: ¿se conoce algún canal de contacto de la cuenta? */
  function contactsKnown(accountId: string, accountContactKey?: string, accountContacts?: AccountContacts): boolean {
    const contacts = accountContacts ?? knownContacts.get(accountId);
    return Boolean(
      (contacts && (contacts.email || contacts.whatsapp)) ||
      (accountContactKey ?? knownContactKeys.get(accountId)),
    );
  }

  /**
   * EV-34: ¿el estado local trae algún dato de evaluación
   * (persona, preferencias, actividades, CV o informe)? Más
   * amplio que hasMeaningfulLocalData: unas preferencias o un
   * CV sin nombre también son datos de alguien y no deben
   * renderizarse ni subirse sin identidad probada.
   */
  function hasEvaluationData(): boolean {
    const state = deps.getState();
    const p = state.personal;
    return Boolean(
      hasMeaningfulLocalData(state) ||
      p.lastName || p.email || p.whatsapp || p.contactKey ||
      p.jobPreferences || p.cvFile || p.cvAnalysis ||
      p.cvSkipped || (p.softSkills?.length ?? 0) > 0 ||
      state.game.currentGameId || Object.keys(state.game.gameLogs ?? {}).length > 0 ||
      (state.game.softSkills?.length ?? 0) > 0 ||
      state.progress.completedGames.length > 0,
    );
  }

  /**
   * EV-34: identidad local probada para renderizar o subir:
   * sessionId exacto, contacto coherente y (coincidencia con un
   * canal conocido de la cuenta o linaje verificado de esta
   * sesión: el estado nació de una hidratación probada o de una
   * subida aceptada por el servidor).
   */
  function localStateProvenOwn(accountId: string, accountContactKey?: string, accountContacts?: AccountContacts): boolean {
    if (deps.getState().personal.sessionId !== accountId) return false;
    if (!contactCoherent(accountId, accountContactKey, accountContacts)) return false;
    if (verifiedFor === accountId) return true;
    return contactMatchesAccount(accountId, accountContactKey, accountContacts);
  }

  function isIdentityVerifiedFor(accountId: string): boolean {
    if (activeAccountId !== accountId) return false;
    if (hydratedFor !== accountId) return false;
    if (!hasEvaluationData()) return true;
    return localStateProvenOwn(accountId);
  }

  /**
   * EV-28: ¿el estado local es de esta cuenta y puede sustituir
   * al snapshot ajeno del servidor? Exige sessionId exacto de la
   * cuenta, datos significativos y, si se conoce el contacto de
   * la cuenta, que el contacto local sea ese mismo.
   * EV-30: «ese mismo» es canal a canal (coincidir en un canal
   * sin contradecir ninguno), no igualdad de la clave única.
   * EV-33: si el contacto de la cuenta aún no se conoce (p. ej.
   * /me no resolvió en esta sincronización), el sessionId exacto
   * basta: exigir coincidencia con un contacto desconocido
   * juzgaba ajeno el paso 1 propio, la rama de recuperación lo
   * reiniciaba sin subir nada y la persona volvía al paso 1 en
   * blanco sin error (bucle silencioso de la E2E 2026-12-21).
   * Un contacto desconocido no puede contradecir: la coherencia
   * ya devuelve true en ese caso.
   */
  function localStateIsOwn(accountId: string, accountContactKey?: string, accountContacts?: AccountContacts): boolean {
    const state = deps.getState();
    if (state.personal.sessionId !== accountId) return false;
    if (!hasMeaningfulLocalData(state)) return false;
    if (!contactCoherent(accountId, accountContactKey, accountContacts)) return false;
    const contacts = accountContacts ?? knownContacts.get(accountId);
    const contactKnown = Boolean(
      (contacts && (contacts.email || contacts.whatsapp)) ||
      (accountContactKey ?? knownContactKeys.get(accountId)),
    );
    if (!contactKnown) return true;
    return contactMatchesAccount(accountId, accountContactKey, accountContacts) || !localContactKey();
  }

  /**
   * EV-30: ¿puede el estado local adoptarse como de esta cuenta?
   * En recuperación, el paso 1 recién enviado puede traer un
   * sessionId temporal, ausente o de una sesión anterior de la
   * misma persona: si su contacto coincide con un canal de la
   * cuenta y no contradice ninguno, es suyo y debe sustituir al
   * snapshot ajeno en vez de descartarse. Un estado cuyo
   * contacto contradice el de la cuenta nunca se adopta.
   */
  function localStateAdoptable(accountId: string, accountContactKey?: string, accountContacts?: AccountContacts): boolean {
    if (!hasMeaningfulLocalData(deps.getState())) return false;
    return contactMatchesAccount(accountId, accountContactKey, accountContacts);
  }

  function adoptIfNeeded(accountId: string): void {
    if (deps.getState().personal.sessionId !== accountId) {
      deps.adoptLocalIdentity?.(accountId);
    }
  }

  /**
   * EV-32: sin snapshot útil en el servidor (fila ausente tras un
   * borrado, o snapshot sin identidad) la cuenta empieza limpia:
   * el estado local propio sube como primera sincronización y el
   * ajeno se reinicia, sin aviso de recuperación.
   */
  async function handleCleanStart(
    token: string,
    accountId: string,
    contactKey: string | undefined,
    contacts: AccountContacts | undefined,
    gen: number,
  ): Promise<boolean> {
    recoveryFor = null;
    if (!hasEvaluationData()) {
      lastSynced = serializeCurrent();
      verifiedFor = accountId;
      return true;
    }
    if (localStateProvenOwn(accountId, contactKey, contacts) || localStateAdoptable(accountId, contactKey, contacts)) {
      adoptIfNeeded(accountId);
      const snapshot = buildSnapshot(deps.getState());
      const ok = await deps.putProgress(token, snapshot);
      if (gen !== generation) return false;
      if (ok) {
        lastSynced = JSON.stringify(snapshot);
        verifiedFor = accountId;
      }
      return true;
    }
    if (localStateIsOwn(accountId, contactKey, contacts)) {
      // EV-34: sessionId exacto pero canales de la cuenta aún
      // desconocidos: el estado podría ser un snapshot sellado
      // ajeno rehidratado. No sube ni se reinicia todavía; la
      // sincronización queda pendiente hasta conocer los
      // canales (AuthContext reintenta /me). En recuperación
      // con snapshot ajeno sí se sustituye (rama foreign),
      // porque el servidor valida el contacto del PUT.
      return false;
    }
    // EV-27: datos con sessionId ausente o de otra identidad
    // nunca suben a esta cuenta; se reinician.
    deps.resetLocalEvaluation();
    lastSynced = serializeCurrent();
    verifiedFor = accountId;
    return true;
  }

  async function doSync(token: string, accountId: string, accountContactKey?: string, accountContacts?: AccountContacts): Promise<void> {
    const gen = generation;
    rememberContacts(accountId, accountContactKey, accountContacts);
    const contactKey = accountContactKey ?? knownContactKeys.get(accountId);
    const contacts = accountContacts ?? knownContacts.get(accountId);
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
    // Resincronización de una sesión ya cargada (al volver a la
    // pestaña, o cuando otra pestaña guarda): si aquí hay cambios
    // propios que aún no han subido, mandan ellos y se suben ahora.
    // Sustituirlos por lo del servidor borraba la respuesta dada
    // mientras el GET estaba en vuelo. No depende del reloj del
    // dispositivo. Si la subida falla, se conservan y la subida con
    // reintentos de AuthContext insiste.
    if (hydratedFor === accountId && recoveryFor !== accountId && lastSynced !== '' &&
        localStateProvenOwn(accountId, contactKey, contacts) &&
        serializeCurrent() !== lastSynced) {
      const snapshot = buildSnapshot(deps.getState());
      const ok = await deps.putProgress(token, snapshot);
      if (gen !== generation) return;
      if (ok) {
        lastSynced = JSON.stringify(snapshot);
        verifiedFor = accountId;
      }
      return;
    }
    if (data.progress) {
      // Cambios locales sin guardar y más recientes que el snapshot
      // del servidor: se suben en vez de perderse. Solo con estado
      // probado de esta cuenta (sessionId exacto y contacto que
      // coincide con el de la cuenta); si no, sigue el camino normal.
      const unsavedAt = deps.unsavedLocalSince?.(accountId) ?? null;
      if (unsavedAt !== null && serverOlderThan(data.updated_at, unsavedAt) &&
          deps.getState().personal.sessionId === accountId &&
          hasMeaningfulLocalData(deps.getState()) &&
          contactCoherent(accountId, contactKey, contacts) &&
          contactMatchesAccount(accountId, contactKey, contacts)) {
        const snapshot = buildSnapshot(deps.getState());
        const ok = await deps.putProgress(token, snapshot);
        if (gen !== generation) return;
        if (ok) {
          recoveryFor = null;
          lastSynced = JSON.stringify(snapshot);
          verifiedFor = accountId;
          hydratedFor = accountId;
          return;
        }
        // Si el servidor no lo acepta, manda el servidor como antes.
      }
      const result = hydrateFromServer(deps.dispatch, data, {
        accountId,
        accountContactKey: contactKey,
        accountContacts: contacts,
        localPersonal: deps.getState().personal,
        localCvFile: deps.getState().personal.sessionId === accountId
          ? deps.getState().personal.cvFile
          : null,
      });
      if (result.status === 'empty') {
        // EV-32: snapshot sin identidad (p. ej. el estado
        // reiniciado que un PUT tardío recreó tras un borrado):
        // inicio limpio, nunca recuperación.
        const resolved = await handleCleanStart(token, accountId, contactKey, contacts, gen);
        if (gen !== generation || !resolved) return;
      } else if (result.status === 'unverified') {
        // EV-34: el snapshot trae datos pero los canales de la
        // cuenta aún no se conocen: no se hidrata. Si la persona
        // ya guardó su paso 1 con esta sesión, su estado sustituye
        // y el servidor valida el contacto del PUT (EV-33/EV-34);
        // si el servidor lo rechaza, la sincronización queda
        // pendiente sin mostrar ni reiniciar nada.
        if (localStateIsOwn(accountId, contactKey, contacts)) {
          const snapshot = buildSnapshot(deps.getState());
          const ok = await deps.putProgress(token, snapshot);
          if (gen !== generation) return;
          if (!ok) return;
          recoveryFor = null;
          lastSynced = JSON.stringify(snapshot);
          verifiedFor = accountId;
        } else {
          return;
        }
      } else if (result.status === 'foreign') {
        // EV-28: recuperación sin bucle. Si la persona ya guardó
        // su paso 1 con esta sesión, su estado propio sustituye
        // al snapshot ajeno en el servidor; reiniciarlo la
        // devolvía al paso 1 vacío una y otra vez. Si la subida
        // falla, el estado propio se conserva y la subida con
        // debounce reintentará: nunca se descarta.
        // EV-30: el estado propio incluye el adoptable (contacto
        // de la cuenta con sessionId aún no adoptado): se adopta
        // antes de sustituir, para que el PUT lleve el sessionId
        // de la cuenta y el servidor lo acepte.
        if (localStateIsOwn(accountId, contactKey, contacts) || localStateAdoptable(accountId, contactKey, contacts)) {
          adoptIfNeeded(accountId);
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
            verifiedFor = accountId;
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
          verifiedFor = accountId;
        }
      } else {
        recoveryFor = null;
        lastSynced = serializeCurrent();
        verifiedFor = accountId;
      }
    } else {
      // Sin snapshot en el servidor no hay nada ajeno que recuperar.
      const resolved = await handleCleanStart(token, accountId, contactKey, contacts, gen);
      if (gen !== generation || !resolved) return;
    }
    hydratedFor = accountId;
  }

  function sync(token: string, accountId: string, accountContactKey?: string, accountContacts?: AccountContacts): Promise<void> {
    // EV-32: un token invalidado por un borrado no vuelve a
    // sincronizar (su GET resucitaría en memoria lo borrado).
    if (invalidatedTokens.has(token)) return Promise.resolve();
    rememberContacts(accountId, accountContactKey, accountContacts);
    // EV-34: cambiar de cuenta invalida la sincronización de la
    // anterior aunque no haya habido reset(): su GET tardío se
    // descarta por generación y su verificación no se hereda.
    if (activeAccountId !== null && activeAccountId !== accountId) {
      generation += 1;
      hydratedFor = null;
      recoveryFor = null;
      verifiedFor = null;
      lastSynced = '';
      inFlight.clear();
    }
    activeAccountId = accountId;
    const informed = contactsKnown(accountId, accountContactKey, accountContacts);
    const existing = inFlight.get(token);
    if (existing && (existing.informed || !informed)) return existing.promise;
    const run = (): Promise<void> => {
      const timeoutMs = deps.syncTimeoutMs ?? 15000;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
      });
      return Promise.race([
        doSync(token, accountId, accountContactKey, accountContacts)
          .catch(() => { /* sin conexión: la barrera sigue cerrada */ }),
        timeout,
      ]).finally(() => { if (timer) clearTimeout(timer); });
    };
    // EV-34: una sync informada no hereda la promesa de otra sin
    // canales en vuelo: encadena una segunda pasada con los
    // canales ya conocidos, que es la que puede reconocer un
    // snapshot sellado ajeno.
    const promise = (existing ? existing.promise.then(run) : run())
      .finally(() => {
        if (inFlight.get(token)?.promise === promise) inFlight.delete(token);
      });
    inFlight.set(token, { promise, informed });
    return promise;
  }

  async function uploadIfAllowed(token: string, accountId: string): Promise<UploadOutcome> {
    // EV-32: tras borrar los datos, ninguna subida con el token
    // borrado recrea el snapshot en el servidor.
    if (invalidatedTokens.has(token)) return 'blocked-deleted';
    if (hydratedFor !== accountId) {
      // Barrera: antes de subir nada, completar la sincronización.
      void sync(token, accountId, knownContactKeys.get(accountId), knownContacts.get(accountId));
      return 'blocked-barrier';
    }
    if (!hasEvaluationData()) return 'unchanged';
    const localSessionId = deps.getState().personal.sessionId;
    // EV-29: el sessionId exacto no basta si el contacto local
    // contradice el de la cuenta (sessionId sellado sobre campos
    // de otra persona): ese estado nunca sube a esta cuenta.
    // EV-30: en recuperación, un estado cuyo contacto coincide
    // con la cuenta pero cuyo sessionId aún no es el suyo se
    // adopta y sube (sustituye al snapshot ajeno); sin adopción,
    // la guarda lo reiniciaba y el paso 1 se perdía en bucle.
    if (localSessionId !== accountId && recoveryFor === accountId &&
        localStateAdoptable(accountId)) {
      adoptIfNeeded(accountId);
    }
    if (deps.getState().personal.sessionId === accountId && contactCoherent(accountId)) {
      // EV-34: con sessionId exacto y contacto coherente, la
      // subida exige identidad probada. Sin canales conocidos y
      // fuera de recuperación, el estado podría ser un snapshot
      // sellado ajeno rehidratado: no sube ni se reinicia, la
      // barrera espera a conocer los canales. Con canales
      // conocidos y sin coincidencia, es ajeno y se reinicia.
      const proven = localStateProvenOwn(accountId) ||
        (recoveryFor === accountId && localStateIsOwn(accountId));
      if (!proven) {
        if (contactsKnown(accountId)) {
          deps.resetLocalEvaluation();
          lastSynced = serializeCurrent();
          verifiedFor = accountId;
          return 'blocked-identity';
        }
        void sync(token, accountId, knownContactKeys.get(accountId), knownContacts.get(accountId));
        return 'blocked-barrier';
      }
    } else {
      if (hasEvaluationData()) {
        deps.resetLocalEvaluation();
        lastSynced = serializeCurrent();
        verifiedFor = accountId;
      }
      return 'blocked-identity';
    }
    const snapshot = buildSnapshot(deps.getState());
    const serialized = JSON.stringify(snapshot);
    if (serialized === lastSynced) {
      verifiedFor = accountId;
      return 'unchanged';
    }
    const ok = await deps.putProgress(token, snapshot);
    if (ok) {
      lastSynced = serialized;
      verifiedFor = accountId;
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
    hasUnsyncedChanges: (accountId: string) =>
      deps.getState().personal.sessionId === accountId &&
      hasEvaluationData() &&
      (hydratedFor !== accountId || serializeCurrent() !== lastSynced),
    dropForeignLocalState: (accountId: string, accountContactKey?: string, accountContacts?: AccountContacts) => {
      rememberContacts(accountId, accountContactKey, accountContacts);
      if (activeAccountId !== null && activeAccountId !== accountId) {
        generation += 1;
        hydratedFor = null;
        recoveryFor = null;
        verifiedFor = null;
        lastSynced = '';
        inFlight.clear();
      }
      activeAccountId = accountId;
      if (!hasEvaluationData()) return false;
      // EV-34: se conserva solo el estado probado propio
      // (sessionId exacto + contacto coincidente o linaje
      // verificado). El sessionId sellado sobre campos de otra
      // persona ya no conserva el estado cuando los canales de
      // la cuenta se conocen y no coinciden.
      if (localStateProvenOwn(accountId, accountContactKey, accountContacts)) {
        return false;
      }
      // EV-30: el estado cuyo contacto coincide con la cuenta no
      // se descarta aunque su sessionId sea temporal, ausente o
      // de una sesión anterior de la misma persona: en
      // recuperación es el paso 1 recién enviado y la
      // sincronización lo adoptará.
      if (localStateAdoptable(accountId, accountContactKey, accountContacts)) {
        return false;
      }
      // EV-33/EV-34: con sessionId exacto, contacto coherente y
      // canales aún desconocidos, el estado podría ser el paso 1
      // propio: se conserva sin verificar (ninguna pantalla lo
      // muestra hasta probarlo) y la sincronización informada
      // decidirá.
      if (deps.getState().personal.sessionId === accountId &&
          contactCoherent(accountId, accountContactKey, accountContacts) &&
          !contactsKnown(accountId, accountContactKey, accountContacts)) {
        return false;
      }
      logIncident(
        'el estado local guardado no pertenece a la cuenta de la sesión; ' +
        'se descarta antes de sincronizar.',
      );
      deps.resetLocalEvaluation();
      lastSynced = serializeCurrent();
      verifiedFor = null;
      return true;
    },
    isIdentityVerifiedFor,
    isRecoveryFor: (accountId: string) => recoveryFor === accountId,
    invalidateToken: (token: string) => {
      if (token) invalidatedTokens.add(token);
      // Las sincronizaciones en vuelo de ese token se descartan
      // al resolver (generación), igual que en el cierre de sesión.
      generation += 1;
      inFlight.delete(token);
    },
    reset: () => {
      generation += 1;
      hydratedFor = null;
      lastSynced = '';
      recoveryFor = null;
      activeAccountId = null;
      verifiedFor = null;
      inFlight.clear();
      knownContactKeys.clear();
      knownContacts.clear();
    },
  };
}
