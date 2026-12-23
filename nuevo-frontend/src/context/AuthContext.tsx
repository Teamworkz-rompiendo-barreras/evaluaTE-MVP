import {
  createContext, useCallback, useContext, useEffect, useRef, useState, ReactNode,
} from 'react';
import { useDispatch, useStore } from 'react-redux';
import type { UnknownAction } from '@reduxjs/toolkit';
import type { AppDispatch, RootState } from '../app/store';
import { saveContact, startSession } from '../features/personal/personalSlice';
import {
  AUTH_CHANGED_EVENT, TOKEN_KEY, clearToken, contactKeyFor, getStoredToken, getTokenInfo, storeToken,
} from '../utils/session';
import { apiFetch } from '../utils/api';
import { resetEvaluationState, wipeLocalEvaluation } from '../utils/evaluationReset';
import { createAccountSync } from '../utils/accountSync';
import type { AccountSync, UploadOutcome } from '../utils/accountSync';
import { classifyPutResponse, putTimeoutMs } from '../utils/progressSync';
import type { PutResult, ServerProgress } from '../utils/progressSync';
import { setSyncBase } from '../features/progress/syncBaseSlice';
import {
  SYNC_RETRY_DELAY_MS, checkStreakDeadline, emptyStreak, isGateBlocked,
  parsePersistedStreak, recordUnresolvedPass, recordVerified,
  resetStreakForRetry, restoreStreak, serializeStreak, shouldScheduleSyncRetry, uploadRetryDelay,
} from '../utils/syncRetry';
import type { SyncStreak } from '../utils/syncRetry';
import {
  ACCOUNT_STORAGE_KEY, knownAccountForToken, parseKnownAccount, serializeKnownAccount,
} from '../utils/accountSession';
import type { KnownAccount } from '../utils/accountSession';
import { accountContactToSeed } from '../utils/registrationResume';

/** Cuenta de la sesión, tal como la confirma el servidor. */
export type Account = KnownAccount;

/** Estado del guardado del progreso en la cuenta. */
export type SaveStatus = 'idle' | 'saving' | 'saved' | 'error';

interface AuthState {
  account: Account | null;
  token: string | null;
  /** Sesión temporal sin cuenta (backend sin base de datos). */
  legacy: boolean;
  loading: boolean;
  expired: boolean;
  /**
   * EV-28: el servidor guarda un snapshot que no pertenece a esta
   * cuenta. La sesión es correcta; la persona recupera su
   * evaluación completando su registro (ver accountSync).
   */
  recoveryNeeded: boolean;
  /**
   * EV-29: hay sesión de cuenta pero su sincronización aún no ha
   * completado. Las pantallas de la evaluación muestran un
   * estado de carga en vez de estado local sin verificar.
   */
  syncPending: boolean;
  /**
   * EV-35: los reintentos automáticos de sincronización se
   * agotaron sin verificar la sesión. Las pantallas muestran un
   * error honesto con reintento manual en vez de «Comprobando
   * tu sesión…» eterno; ningún dato se muestra sin verificar.
   */
  syncFailed: boolean;
  /** EV-35: reintenta la sincronización de sesión tras el fallo terminal. */
  retrySync: () => void;
  /**
   * EV-34: la identidad del estado local está probada para la
   * cuenta de la sesión. Ninguna pantalla muestra datos
   * personales, actividades, CV ni informe mientras sea false
   * (tras recargar o durante la sincronización, el estado
   * rehidratado podría ser de otra cuenta).
   */
  identityVerified: boolean;
  /**
   * EV-33: la última subida de progreso falló (red o servidor).
   * Las pantallas lo muestran: ningún fallo de guardado puede
   * quedar silencioso mientras la persona cree que su
   * evaluación se guardó.
   */
  saveError: boolean;
  /**
   * Estado del guardado en la cuenta: sin cambios todavía, guardando,
   * guardado o con error (se reintenta solo, cada vez más espaciado,
   * y al recuperar la conexión).
   */
  saveStatus: SaveStatus;
  /**
   * Sube ahora lo pendiente, sin esperar la calma de 2 s. Se usa al
   * terminar una actividad: cerrar la pestaña justo después de la
   * última respuesta no debe perder la subida. El resultado se lee
   * en `saveStatus` y los fallos se reintentan solos.
   */
  saveNow: () => void;
  /**
   * EV-33: sincroniza ahora con la cuenta (refresca /me para
   * conocer sus canales) y devuelve true si la recuperación
   * quedó completada (el servidor ya guarda el estado propio).
   * El paso 1 lo usa para no avanzar al paso 2 hasta verificar
   * que la sustitución del snapshot ajeno se guardó.
   */
  syncNow: (knownAccount?: Account | null) => Promise<boolean>;
  /**
   * EV-39: adopta la cuenta que el servidor acaba de confirmar
   * (respuesta del registro paso 1) antes de guardar el token:
   * load() sincroniza con sus canales sin duplicar /me en la
   * ráfaga del paso 1, y la puerta puede abrir aunque /me
   * falle después.
   */
  adoptAccount: (account: Account) => void;
  signIn: (token: string, account: Account) => Promise<void>;
  /**
   * Cierra la sesión y borra la evaluación de este dispositivo. Antes
   * intenta un último guardado: si quedan cambios que la cuenta no ha
   * recibido, no borra nada y devuelve false, salvo con `force`.
   */
  signOut: (opts?: { force?: boolean }) => Promise<boolean>;
  /**
   * EV-32: invalida la sincronización del token indicado tras
   * borrar los datos de su cuenta: ningún PUT tardío recrea el
   * snapshot borrado y la cuenta renace limpia al volver.
   */
  invalidateSyncToken: (token: string) => void;
  /**
   * El servidor guardó algo de esta sesión por su cuenta y devolvió su
   * versión nueva (POST /api/analyze guarda el informe). Se llama con
   * ese `version` para que el guardado siguiente no choque con un 409.
   */
  noteServerVersion: (version: number) => void;
  /**
   * Texto mientras se sale recargando la página (cerrar sesión, borrar
   * datos) o null. Mientras tanto no se pinta ninguna pantalla: lo que
   * se escribiera se perdería al recargar.
   */
  leaving: string | null;
  beginLeaving: (label: string) => void;
}

const AuthContext = createContext<AuthState | null>(null);

// Marca de «hay cambios locales sin guardar en la cuenta». Se escribe
// en cuanto cambia el estado y se borra cuando el servidor confirma el
// guardado. Si la página se cierra o recarga entre medias, la marca
// sobrevive y al volver se sube lo pendiente. Qué manda al sincronizar
// lo decide la versión del servidor (ver accountSync); la fecha de la
// marca solo cuenta, con caducidad de un día, frente a un servidor que
// aún no devuelve versiones.
const UNSAVED_KEY = 'evaluate-unsaved';

function markUnsaved(accountId: string): void {
  try { localStorage.setItem(UNSAVED_KEY, JSON.stringify({ accountId, at: Date.now() })); } catch { /* sin almacenamiento */ }
}

function clearUnsavedMark(): void {
  try { localStorage.removeItem(UNSAVED_KEY); } catch { /* sin almacenamiento */ }
}

function readUnsavedMark(accountId: string): number | null {
  try {
    const mark = JSON.parse(localStorage.getItem(UNSAVED_KEY) ?? 'null') as { accountId?: string; at?: number } | null;
    if (!mark || mark.accountId !== accountId || typeof mark.at !== 'number') return null;
    return mark.at;
  } catch {
    return null;
  }
}

// EV-35/EV-38: ninguna petición de sesión espera para siempre, y el
// límite es de 12 s (no los 20 generales): una invocación colgada
// retenía el pase y, con el single-flight de load(), también los
// reintentos; abortar antes deja que el siguiente caiga en una
// instancia sana. EV-40: nunca desde la caché (lo garantiza apiFetch).
const SESSION_TIMEOUT_MS = 12000;

async function sessionFetch(path: string, token: string, init: RequestInit = {}): Promise<Response> {
  const resp = await apiFetch(path, { ...init, token, timeoutMs: SESSION_TIMEOUT_MS });
  if (resp.ok) return resp;
  // El rechazo se lee siempre entero: una respuesta sin leer deja la
  // petición abierta en el navegador.
  const body = await resp.text().catch(() => '');
  return new Response(body || null, { status: resp.status, headers: resp.headers });
}

// Al cerrar sesión: espera máxima a la subida en vuelo y al aviso al
// servidor. Pasado ese tiempo la salida sigue.
const LOGOUT_WAIT_MS = 4000;

/** Espera a la promesa como mucho `ms`; nunca rechaza. */
function withTimeLimit(promise: Promise<unknown>, ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    const timer = window.setTimeout(resolve, ms);
    const done = () => { window.clearTimeout(timer); resolve(); };
    promise.then(done, done);
  });
}

// Con la pestaña a la vista, no se vuelve a pedir el progreso a la
// cuenta más de una vez cada medio minuto.
const RESYNC_MIN_GAP_MS = 30000;
// Margen para que la otra pestaña termine de guardar en la cuenta
// (espera 2 s de calma antes de subir).
const RESYNC_AFTER_OTHER_TAB_MS = 4000;

/** contactKey de la cuenta según /api/auth/me; undefined sin contacto. */
function accountContactKeyOf(acc: Account | null | undefined): string | undefined {
  if (!acc) return undefined;
  const email = acc.email ?? '';
  const whatsapp = acc.whatsapp ?? '';
  if (!email.trim() && !whatsapp.trim()) return undefined;
  return contactKeyFor(email, whatsapp);
}

/**
 * EV-30: canales de la cuenta según /api/auth/me. La coherencia
 * de aislamiento se compara canal a canal: una cuenta con
 * correo y WhatsApp no debe rechazar su propio estado enviado
 * solo por uno de los canales.
 */
function accountContactsOf(acc: Account | null | undefined): { email: string; whatsapp: string } | undefined {
  if (!acc) return undefined;
  const email = acc.email ?? '';
  const whatsapp = acc.whatsapp ?? '';
  if (!email.trim() && !whatsapp.trim()) return undefined;
  return { email, whatsapp };
}

// EV-39: la cuenta confirmada se persiste junto al token. Al
// recargar, la puerta no depende de que /me responda: con la
// cuenta persistida (solo si su id es el sub del token) y el
// snapshot verificado por contacto, la sesión abre igual que
// antes de recargar. Se limpia al cerrar sesión.
function persistKnownAccount(acc: Account | null): void {
  try {
    if (acc) localStorage.setItem(ACCOUNT_STORAGE_KEY, serializeKnownAccount(acc));
    else localStorage.removeItem(ACCOUNT_STORAGE_KEY);
  } catch { /* ignore */ }
}

function readKnownAccount(sub: string): Account | null {
  try {
    return knownAccountForToken(parseKnownAccount(localStorage.getItem(ACCOUNT_STORAGE_KEY)), sub);
  } catch {
    return null;
  }
}

export const AuthProvider = ({ children }: { children: ReactNode }) => {
  const dispatch = useDispatch<AppDispatch>();
  const store = useStore<RootState>();
  const [account, setAccount] = useState<Account | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [legacy, setLegacy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [expired, setExpired] = useState(false);
  const [leaving, setLeaving] = useState<string | null>(null);
  // Al volver atrás, el navegador puede restaurar la página tal como
  // quedó al salir: sin esto se quedaría en el aviso de espera.
  useEffect(() => {
    const restore = (event: PageTransitionEvent) => { if (event.persisted) setLeaving(null); };
    window.addEventListener('pageshow', restore);
    return () => window.removeEventListener('pageshow', restore);
  }, []);
  const [recoveryNeeded, setRecoveryNeeded] = useState(false);
  const [syncPending, setSyncPending] = useState(false);
  const [identityVerified, setIdentityVerified] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('idle');
  // EV-35/EV-36: estado terminal de la sincronización. La racha
  // de sesión sin resolver vive en un ref (los pases async la
  // actualizan sin depender de closures) y una versión en estado
  // re-ejecuta el efecto de reintento en cada cambio. EV-36: la
  // racha cuenta pases completados y un plazo de reloj, no ticks
  // de temporizador: en una pestaña en segundo plano los ticks se
  // limitan a ~1/min y contarlos estiraba el terminal a ~15 min.
  const [syncFailed, setSyncFailed] = useState(false);
  const streakRef = useRef<SyncStreak>(emptyStreak());
  const [streakVersion, setStreakVersion] = useState(0);
  // EV-37: el inicio de la racha se persiste en sessionStorage:
  // recargar durante la espera no reinicia el plazo (E2E
  // 2026-12-22: recarga + 2 min sin estado terminal). Se limpia
  // al verificar, al cerrar sesión y en el reintento manual se
  // sustituye por el nuevo inicio.
  const bumpStreak = useCallback((next: SyncStreak) => {
    streakRef.current = next;
    setSyncFailed(next.failed);
    setStreakVersion((version) => version + 1);
    try {
      const serialized = serializeStreak(next);
      if (serialized) sessionStorage.setItem('evaluate-sync-streak', serialized);
      else sessionStorage.removeItem('evaluate-sync-streak');
    } catch { /* ignore */ }
  }, []);
  const restoredStreakFor = useCallback((sub: string): SyncStreak => {
    let raw: string | null = null;
    try { raw = sessionStorage.getItem('evaluate-sync-streak'); } catch { /* ignore */ }
    return restoreStreak(parsePersistedStreak(raw), sub, Date.now());
  }, []);
  // EV-36: secuencia de pases de sincronización. Solo el pase más
  // reciente puede fijar identidad/pending y registrarse en la
  // racha: un pase tardío no desverifica una sesión ya probada.
  const syncRunRef = useRef(0);
  // EV-36: load() con single-flight. Sin él, el tick de reintento
  // apilaba cargas cada 4 s y cada syncFromServer tardío volvía a
  // poner pendiente una sesión verificada, reiniciando la racha.
  // EV-37: el single-flight es por token. Una carga en vuelo de
  // la cuenta anterior (p. ej. su sincronización colgada) no debe
  // devolverse a la cuenta siguiente: su /me nunca se pediría y
  // la segunda sesión quedaría sin resolver aunque el servidor
  // respondiera (patrón E2E: la primera entra, la segunda no).
  const loadInFlightRef = useRef<{ token: string | null; promise: Promise<void>; startedAt: number } | null>(null);
  // EV-38: cuenta ya conocida al entrar (la devuelve el canje del
  // código). load() no debe duplicar la ráfaga con un /me
  // concurrente al GET de progreso: dos invocaciones en frío a la
  // vez contra TiDB es justo lo que puede tumbar la inicialización
  // de una instancia (segunda cuenta, E2E 2026-12-22). El reintento
  // manual sí refresca /me (limpia esta ref).
  const knownAccountRef = useRef<Account | null>(null);
  const loadSeqRef = useRef(0);
  // EV-34: sub de la cuenta cargada. Si el token pasa a otra
  // cuenta, la anterior se olvida antes de cualquier render:
  // emparejar el token nuevo con la cuenta vieja dejaba las
  // pantallas decidiendo con identidad mezclada.
  const loadedSubRef = useRef<string | null>(null);

  // EV-27: la sincronización vive en un coordinador con barrera de
  // hidratación, una sola sync por token y guardas estrictas de
  // identidad (ver utils/accountSync).
  const accountSyncRef = useRef<AccountSync | null>(null);
  // Cambios de estado que hace la propia sincronización (cargar lo de
  // la cuenta, descartar lo ajeno): no son trabajo nuevo de la persona
  // y no deben anunciarse como «guardando».
  const syncDispatchDepthRef = useRef(0);
  // Pide un guardado inmediato al efecto de subida, si está montado.
  const flushNowRef = useRef<(() => void) | null>(null);
  // Última vez que se pidió el progreso a la cuenta, y si otra pestaña
  // de este navegador ha guardado desde entonces.
  const lastResyncRef = useRef(0);
  const otherTabSavedRef = useRef(false);
  if (!accountSyncRef.current) {
    const asSync = <T,>(run: () => T): T => {
      syncDispatchDepthRef.current += 1;
      try { return run(); } finally { syncDispatchDepthRef.current -= 1; }
    };
    // EV-38: un 401 no es un fallo que reintentar hasta agotar los
    // intentos: la sesión caducó o ya no vale. Se retira el token y
    // load() deja la sesión cerrada con el aviso de caducada. Lo
    // guardado en el dispositivo se conserva y sube al volver a entrar.
    const expireSession = (tok: string) => {
      if (getStoredToken() !== tok) return;
      setExpired(true);
      clearToken();
    };
    accountSyncRef.current = createAccountSync({
      fetchProgress: async (tok) => {
        try {
          const resp = await sessionFetch('/api/progress', tok);
          if (resp.status === 401) expireSession(tok);
          if (!resp.ok) return null;
          return (await resp.json()) as ServerProgress;
        } catch {
          return null;
        }
      },
      putProgress: async (tok, payload): Promise<PutResult> => {
        try {
          const body = JSON.stringify(payload);
          const resp = await apiFetch('/api/progress', {
            method: 'PUT', body, token: tok,
            // Un cuerpo grande (currículum) necesita más de los 12 s
            // de las peticiones de sesión para subir por una conexión
            // lenta.
            timeoutMs: putTimeoutMs(body.length),
            // keepalive deja terminar el guardado aunque la página se
            // cierre o recargue. El navegador lo limita a 64 KB.
            keepalive: body.length < 60_000,
          });
          if (resp.status === 401) expireSession(tok);
          // El cuerpo se lee siempre: una respuesta sin leer retiene
          // su conexión y, tras varias subidas, el navegador deja las
          // siguientes en cola sin llegar al servidor. Además trae la
          // versión nueva (o la actual, en un 409).
          const text = await resp.text().catch(() => '');
          let parsed: unknown = null;
          try { parsed = text ? JSON.parse(text) : null; } catch { /* cuerpo que no es JSON */ }
          const result = classifyPutResponse(resp.status, parsed);
          // 409 sin versión: la sesión es anterior a un borrado de
          // datos y ya no puede guardar. No se funde ni se reintenta:
          // el token queda sin uso (como en el propio borrado, EV-32)
          // y lo siguiente que pida esta sesión recibirá 401.
          if (resp.status === 409 && result.status === 'rejected') {
            accountSyncRef.current?.invalidateToken(tok);
          }
          return result;
        } catch {
          // Sin red o fuera de tiempo: no se sabe si llegó.
          return { status: 'failed' };
        }
      },
      // La base de sincronización vive en el estado persistido, junto
      // a la evaluación que describe (ver syncBaseSlice).
      loadSyncBase: (accountId) => {
        const base = store.getState().syncBase;
        return base && base.accountId === accountId ? base : null;
      },
      saveSyncBase: (base) => { dispatch(setSyncBase(base)); },
      dispatch: ((action: UnknownAction) => asSync(() => dispatch(action))) as AppDispatch,
      getState: () => store.getState(),
      resetLocalEvaluation: () => asSync(() => resetEvaluationState(dispatch)),
      unsavedLocalSince: readUnsavedMark,
      // EV-30: adopta el estado local como de la cuenta cuando
      // su contacto coincide con ella (recuperación: el paso 1
      // recién enviado puede traer un sessionId aún no adoptado).
      adoptLocalIdentity: (accountId: string) => {
        const p = store.getState().personal;
        asSync(() => dispatch(startSession({
          sessionId: accountId,
          contactKey: contactKeyFor(p.email ?? '', p.whatsapp ?? ''),
        })));
      },
    });
  }
  const accountSync = accountSyncRef.current;

  const syncFromServer = useCallback(async (tok: string, acc?: Account | null) => {
    const accountId = getTokenInfo(tok)?.sub || acc?.id;
    if (!accountId) return;
    // EV-36: solo el pase más reciente aplica su resultado. Un
    // pase superado (otra sincronización empezó después) no toca
    // estados ni racha al completar.
    const run = ++syncRunRef.current;
    // EV-34: una cuenta que no es la del token nunca aporta sus
    // canales a esta sincronización.
    const ownAccount = acc && acc.id === accountId ? acc : null;
    // EV-36: un pase nuevo no desverifica una sesión que el
    // coordinador ya probó para esta cuenta (p. ej. la
    // sincronización de verificación del paso 1): la identidad
    // solo cae si el coordinador tampoco la prueba ahora.
    if (!accountSync.isIdentityVerifiedFor(accountId)) {
      setSyncPending(true);
      setIdentityVerified(false);
    }
    // EV-29: antes de sincronizar, el estado local que no
    // pertenece a esta cuenta se descarta (p. ej. rehidratado de
    // persist:root tras un logout cuya limpieza otra pestaña
    // deshizo): nunca debe verse bajo esta sesión.
    accountSync.dropForeignLocalState(accountId, accountContactKeyOf(ownAccount), accountContactsOf(ownAccount));
    lastResyncRef.current = Date.now();
    await accountSync.sync(tok, accountId, accountContactKeyOf(ownAccount), accountContactsOf(ownAccount));
    if (run !== syncRunRef.current) return;
    // EV-37: un pase de un token que ya no es el de la sesión
    // (cuenta anterior) no aplica estados ni racha a la cuenta
    // actual.
    if (getStoredToken() !== tok) return;
    setRecoveryNeeded(accountSync.isRecoveryFor(accountId));
    const verified = accountSync.isIdentityVerifiedFor(accountId);
    // EV-41: identidad verificada pero estado local sin contacto
    // (dispositivo nuevo, estado reiniciado o snapshot apartado):
    // se siembra desde la propia cuenta, que ya guarda nombre,
    // apellidos y correo desde el registro. Sin esto, «Continuar
    // mi evaluación» devolvía al paso 1 en blanco a pedir otra
    // vez datos ya dados. La subida con debounce guarda después
    // el snapshot ya con su contacto.
    if (verified && ownAccount) {
      const seed = accountContactToSeed(store.getState().personal, ownAccount);
      if (seed) {
        dispatch(saveContact(seed));
        dispatch(startSession({
          sessionId: accountId,
          contactKey: contactKeyFor(seed.email, seed.whatsapp),
        }));
      }
    }
    setIdentityVerified(verified);
    setSyncPending(!verified);
    // EV-36: el pase completado se registra en la racha. Verificar
    // la cierra; no verificar suma un pase y comprueba el plazo
    // de reloj, así el terminal llega aunque los temporizadores
    // de la pestaña estén limitados.
    // EV-37: verificar el coordinador no cierra la racha si la
    // puerta sigue bloqueada por otra condición (cuenta aún sin
    // cargar porque /me no resolvió): cerrar y reabrir la racha
    // en cada pase reiniciaba el plazo indefinidamente.
    bumpStreak(verified && ownAccount
      ? recordVerified(streakRef.current, accountId)
      : recordUnresolvedPass(streakRef.current, accountId, Date.now()));
  }, [accountSync, bumpStreak, dispatch, store]);

  const load = useCallback((): Promise<void> => {
    // EV-36: single-flight. Las llamadas concurrentes (tick de
    // reintento, AUTH_CHANGED_EVENT, vuelta a visible) comparten
    // la carga en vuelo en vez de apilar pases que se pisan.
    // EV-37: solo se comparte si es del mismo token; con otro
    // token (segunda cuenta) empieza una carga nueva.
    const currentToken = getStoredToken();
    // EV-38: una carga colgada no bloquea los reintentos. Si la
    // carga en vuelo lleva más de 12 s (su /me aborta a los 12 s,
    // pero en segundo plano el temporizador de abort se limita),
    // el reintento la sustituye en vez de heredar su promesa: sin
    // esto, «Reintentar» y los ticks no hacían nada mientras la
    // primera carga siguiera colgada.
    if (loadInFlightRef.current && loadInFlightRef.current.token === currentToken &&
        Date.now() - loadInFlightRef.current.startedAt < 12000) {
      return loadInFlightRef.current.promise;
    }
    const loadSeq = ++loadSeqRef.current;
    const promise = (async () => {
      const tok = getStoredToken();
      const info = getTokenInfo(tok);
      if (!tok || !info) {
        accountSync.reset();
        loadedSubRef.current = null;
        bumpStreak(emptyStreak());
        setToken(null); setAccount(null); setLegacy(false); setRecoveryNeeded(false); setSyncPending(false); setIdentityVerified(false); setLoading(false);
        return;
      }
      if (info.expired) {
        clearToken();
        accountSync.reset();
        loadedSubRef.current = null;
        bumpStreak(emptyStreak());
        setToken(null); setAccount(null); setLegacy(false); setRecoveryNeeded(false); setSyncPending(false); setIdentityVerified(false);
        setExpired(true); setLoading(false);
        return;
      }
      setToken(tok);
      if (!info.isAccount) {
        // Sesión temporal (usr_): backend sin cuentas. Se respeta hasta
        // que caduque; el progreso vive solo en este dispositivo.
        setLegacy(true); setAccount(null); setLoading(false);
        return;
      }
      setLegacy(false);
      // EV-34: si el token es de otra cuenta que la cargada, la
      // cuenta anterior se olvida y la identidad queda pendiente
      // antes de que ninguna pantalla decida con estado mezclado.
      // EV-36: la racha de la cuenta anterior no se hereda y el
      // plazo de la nueva empieza ahora.
      if (loadedSubRef.current !== info.sub) {
        loadedSubRef.current = info.sub;
        accountSync.reset();
        setAccount(null);
        setRecoveryNeeded(false);
        setIdentityVerified(false);
        setSyncPending(true);
        // EV-37: tras recargar, el plazo continúa desde el
        // inicio persistido en vez de empezar de cero.
        bumpStreak(restoredStreakFor(info.sub));
      }
      let syncPromise: Promise<void>;
      // EV-38: si la cuenta ya se conoce de esta misma entrada
      // (canje del código), no se duplica la ráfaga con /me: se
      // sincroniza directamente con sus canales. Los pases de
      // reintento posteriores (knownAccountRef limpiada por
      // retrySync o tras un pase sin verificar) sí refrescan /me.
      // EV-39: la cuenta conocida puede venir del canje, del
      // registro o persistida de una visita anterior (recarga):
      // en los tres casos el servidor ya la confirmó para este
      // sub y /me no se duplica en la ráfaga. Solo si la
      // sincronización con sus canales no verifica se refresca
      // /me y se reintenta informada (EV-34).
      const known = knownAccountForToken(knownAccountRef.current, info.sub) ?? readKnownAccount(info.sub);
      if (known) {
        knownAccountRef.current = null;
        if (loadSeq === loadSeqRef.current) setAccount(known);
        setLoading(false);
        await syncFromServer(tok, known);
        if (accountSync.isIdentityVerifiedFor(info.sub) || getStoredToken() !== tok) return;
        // Sin verificar con los canales conocidos (p. ej.
        // obsoletos): se refresca /me como antes de EV-39.
      }
      try {
        const resp = await sessionFetch('/api/auth/me', tok);
        if (resp.status === 401) {
          clearToken();
          accountSync.reset();
          loadedSubRef.current = null;
          bumpStreak(emptyStreak());
          setToken(null); setAccount(null); setRecoveryNeeded(false); setSyncPending(false); setIdentityVerified(false); setExpired(true); setLoading(false);
          return;
        }
        if (resp.ok) {
          const data = await resp.json();
          // EV-40: una cuenta que no es la del token nunca se
          // adopta ni se persiste (una respuesta /me cacheada de
          // la sesión anterior en este dispositivo traía la
          // cuenta de otra persona). Sin cuenta probada se
          // sincroniza por el sub y el reintento refresca /me.
          const fresh = knownAccountForToken(data.account as Account, info.sub);
          // EV-38: una carga sustituida por un reintento no pisa
          // la cuenta que la carga nueva ya fijó.
          if (fresh && loadSeq === loadSeqRef.current && getStoredToken() === tok) {
            setAccount(fresh);
            persistKnownAccount(fresh);
          }
          syncPromise = syncFromServer(tok, fresh);
        } else {
          // EV-29: /me no resolvió (p. ej. 503 en frío). Se
          // sincroniza igualmente por el sub del token para no
          // dejar estado sin verificar en pantalla; el reintento
          // completará la cuenta cuando el servicio responda.
          syncPromise = syncFromServer(tok, null);
        }
      } catch {
        // Sin conexión: se mantiene el token, el estado local ajeno
        // se descarta y la sincronización queda pendiente.
        syncPromise = syncFromServer(tok, null).catch(() => { /* sigue pendiente */ });
      }
      // EV-36: loading deja de esperar a la sincronización. La
      // puerta sigue bloqueada por syncPending/identidad, pero el
      // estado terminal ya no queda retenido tras una primera
      // carga cuyo abort puede estar limitado por throttling.
      setLoading(false);
      await syncPromise;
    })();
    loadInFlightRef.current = { token: currentToken, promise, startedAt: Date.now() };
    void promise.finally(() => {
      if (loadInFlightRef.current?.promise === promise) loadInFlightRef.current = null;
    });
    return promise;
  }, [accountSync, bumpStreak, restoredStreakFor, syncFromServer]);

  useEffect(() => { void load(); }, [load]);

  // EV-29/EV-35/EV-36: si la sesión de cuenta sigue sin resolver
  // (identidad sin verificar con su cuenta cargada), se reintenta
  // mientras las pantallas muestran el estado de carga; la
  // barrera de subida sigue cerrada hasta que complete. EV-35
  // contó 15 ticks de 4 s, pero en una pestaña en segundo plano
  // los temporizadores se limitan a ~1/min y el terminal se
  // estiraba a ~15 min (E2E 2026-12-21, cuenta A), y el contador
  // se reiniciaba con cualquier parpadeo de syncPending. EV-36:
  // la racha cuenta pases completados y un plazo de reloj
  // (utils/syncRetry); este efecto solo programa el siguiente
  // pase y comprueba el plazo. Agotada la racha, syncFailed:
  // error honesto con reintento manual, nunca espera eterna ni
  // datos sin verificar.
  const tokenInfo = getTokenInfo(token);
  const tokenSub = tokenInfo?.sub ?? null;
  const isAccountSession = Boolean(tokenInfo?.isAccount && !tokenInfo.expired);
  // EV-37: la maquinaria se gobierna por la puerta bloqueada
  // completa (loading, syncPending, identidad, cuenta), no solo
  // por identidad sin verificar: todo estado que pinta
  // «Comprobando tu sesión…» entra en la racha y llega al
  // terminal por plazo de reloj.
  const sessionUnresolved = isGateBlocked({
    isAccountSession,
    loading,
    syncPending,
    identityVerified,
    accountMatches: Boolean(account && tokenSub && account.id === tokenSub),
  });
  useEffect(() => {
    if (!sessionUnresolved) {
      // Puerta abierta con sesión de cuenta: la racha se cierra
      // y su plazo persistido se olvida. Solo aquí se cierra por
      // verificación de la puerta completa, nunca por un pase
      // parcial. Sin token en estado (primer render tras
      // recargar, antes de load) no se toca la racha persistida:
      // borrarla ahí reiniciaba el plazo en cada recarga.
      if (isAccountSession &&
          (streakRef.current.unresolvedSince !== null || streakRef.current.failed)) {
        bumpStreak(recordVerified(streakRef.current, streakRef.current.sub ?? ''));
      }
      return;
    }
    // Puerta bloqueada sin racha marcada (p. ej. syncPending
    // quedó en true con identidad verificada): la racha arranca
    // ahora, restaurando el inicio persistido si lo hay.
    if (streakRef.current.unresolvedSince === null && !streakRef.current.failed && tokenSub) {
      bumpStreak(restoredStreakFor(tokenSub));
      return;
    }
    if (!shouldScheduleSyncRetry(streakRef.current, sessionUnresolved)) return;
    const checked = checkStreakDeadline(streakRef.current, Date.now());
    if (checked.failed) {
      bumpStreak(checked);
      return;
    }
    // EV-37: watchdog de plazo independiente de los pases. Aunque
    // ningún pase complete (peticiones colgadas, pase superado,
    // single-flight heredado), el terminal se pinta al cumplirse
    // el plazo; en pestaña en segundo plano el intervalo se
    // limita a ~1/min, así que llega como tarde en ~60 s.
    const watchdog = window.setInterval(() => {
      const deadlineChecked = checkStreakDeadline(streakRef.current, Date.now());
      if (deadlineChecked.failed) bumpStreak(deadlineChecked);
    }, 1000);
    const t = window.setTimeout(() => {
      // EV-36: el tick comprueba primero el plazo de reloj: si ya
      // se cumplió, el terminal se muestra sin esperar otro pase.
      const deadlineChecked = checkStreakDeadline(streakRef.current, Date.now());
      if (deadlineChecked.failed) {
        bumpStreak(deadlineChecked);
        return;
      }
      // EV-34: el reintento refresca /me (load), no sincroniza
      // con la cuenta recordada: si /me falló al principio, los
      // canales seguirían desconocidos para siempre y la
      // identidad nunca se probaría.
      void load();
    }, SYNC_RETRY_DELAY_MS);
    return () => { window.clearTimeout(t); window.clearInterval(watchdog); };
  }, [sessionUnresolved, isAccountSession, syncFailed, streakVersion, token, tokenSub, load, bumpStreak, restoredStreakFor]);

  // EV-36: al volver la pestaña a visible o recuperar el foco, el
  // plazo se comprueba y se reintenta al momento: la persona que
  // vuelve a la pestaña no espera al siguiente tick limitado.
  useEffect(() => {
    const onWake = () => {
      if (!shouldScheduleSyncRetry(streakRef.current, sessionUnresolved)) return;
      const checked = checkStreakDeadline(streakRef.current, Date.now());
      if (checked.failed) {
        bumpStreak(checked);
        return;
      }
      void load();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') onWake();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', onWake);
    // EV-37: vuelta desde bfcache o pestaña congelada: el plazo
    // se comprueba y se reintenta al momento, sin esperar al
    // siguiente temporizador limitado.
    window.addEventListener('pageshow', onWake);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', onWake);
      window.removeEventListener('pageshow', onWake);
    };
  }, [sessionUnresolved, load, bumpStreak]);

  // EV-35/EV-36: reintento manual tras el fallo terminal: racha
  // nueva (pases y plazo desde ahora) con /me refrescado.
  const retrySync = useCallback(() => {
    const sub = getTokenInfo(getStoredToken())?.sub;
    if (sub) bumpStreak(resetStreakForRetry(sub, Date.now()));
    // EV-38: el reintento manual refresca /me de verdad y no
    // hereda una carga colgada (load sustituye la de >12 s; aquí
    // se fuerza además olvidando la cuenta conocida).
    knownAccountRef.current = null;
    loadInFlightRef.current = null;
    setSyncPending(true);
    void load();
  }, [bumpStreak, load]);

  useEffect(() => {
    const onChange = () => { void load(); };
    window.addEventListener(AUTH_CHANGED_EVENT, onChange);
    return () => window.removeEventListener(AUTH_CHANGED_EVENT, onChange);
  }, [load]);

  // EV-23: el cierre de sesión se propaga entre pestañas. Sin esto,
  // otra pestaña abierta conserva en memoria la evaluación anterior
  // y puede reescribirla tras el logout.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== TOKEN_KEY) return;
      if (!e.newValue) {
        // EV-32: el token retirado (cierre o borrado en otra
        // pestaña) no vuelve a sincronizar desde esta pestaña.
        if (e.oldValue) accountSync.invalidateToken(e.oldValue);
        accountSync.reset();
        resetEvaluationState(dispatch);
        loadedSubRef.current = null;
        knownAccountRef.current = null;
        bumpStreak(emptyStreak());
        setAccount(null);
        setToken(null);
        setLegacy(false);
        setRecoveryNeeded(false);
        setSyncPending(false);
        setIdentityVerified(false);
        setSaveError(false);
        setSaveStatus('idle');
        void (async () => {
          // Si entretanto la otra pestaña ha abierto otra sesión, lo
          // guardado ya es suyo: no se borra, se carga. Se mira solo
          // el almacenamiento compartido: la copia del token que
          // guarda esta pestaña es justo la de la sesión cerrada.
          let reopened = false;
          try { reopened = Boolean(localStorage.getItem(TOKEN_KEY)); } catch { /* sin almacenamiento */ }
          if (reopened) {
            void load();
            return;
          }
          persistKnownAccount(null);
          await wipeLocalEvaluation();
          if (window.location.pathname !== '/acceso') {
            window.location.assign('/acceso');
          }
        })();
      } else if (e.newValue !== e.oldValue) {
        // EV-34: el token cambió a otra cuenta en otra pestaña:
        // la cuenta anterior se olvida ya, sin esperar a /me.
        setAccount(null);
        setRecoveryNeeded(false);
        setIdentityVerified(false);
        setSyncPending(true);
        void load();
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [accountSync, bumpStreak, dispatch, load]);

  // Guardado con debounce de los cambios locales en la cuenta.
  // EV-27: el coordinador aplica la barrera de hidratación y la
  // guarda estricta de identidad antes de cualquier PUT.
  const accountId = account?.id ?? null;
  useEffect(() => {
    if (!token || !accountId) return;
    // EV-34: token y cuenta deben ser de la misma cuenta; un
    // emparejamiento transitorio (token nuevo, cuenta vieja)
    // nunca programa subidas.
    if (getTokenInfo(token)?.sub !== accountId) return;
    let timer: number | undefined;
    let retryTimer: number | undefined;
    let pendingSince = 0;
    let failures = 0;
    let uploading = false;
    let uploadAgain = false;
    let disposed = false;
    const hasPending = () => timer !== undefined || retryTimer !== undefined;
    const flush = () => {
      window.clearTimeout(timer);
      window.clearTimeout(retryTimer);
      timer = undefined;
      retryTimer = undefined;
      pendingSince = 0;
      // EV-37: una subida programada por la cuenta anterior no
      // se ejecuta ni aplica estados sobre la sesión actual:
      // su uploadIfAllowed cambiaría la cuenta activa del
      // coordinador e invalidaría la sincronización en vuelo
      // de la segunda cuenta.
      if (getStoredToken() !== token) return;
      // Una sola subida a la vez: dos en vuelo pueden llegar al
      // servidor en orden inverso y dejar guardado el estado viejo.
      if (uploading) {
        uploadAgain = true;
        return;
      }
      uploading = true;
      void accountSync.uploadIfAllowed(token, accountId).catch((): UploadOutcome => 'failed').then((outcome) => {
        uploading = false;
        if (getStoredToken() !== token) return;
        setRecoveryNeeded(accountSync.isRecoveryFor(accountId));
        const verified = accountSync.isIdentityVerifiedFor(accountId);
        setIdentityVerified(verified);
        if (!verified) setSyncPending(true);
        // EV-37: la racha se cierra cuando la puerta se abre
        // (efecto de puerta bloqueada), no por una subida
        // parcial que podría reiniciar el plazo en bucle.
        if (outcome === 'failed') {
          // EV-33: un fallo de subida se muestra. Y se reintenta
          // solo, cada vez más espaciado: antes no se volvía a
          // intentar hasta el siguiente cambio, y quien terminaba
          // su última actividad sin conexión se quedaba sin guardar.
          failures += 1;
          setSaveError(true);
          setSaveStatus('error');
          if (!disposed && timer === undefined) {
            retryTimer = window.setTimeout(flush, uploadRetryDelay(failures));
          }
        } else if (outcome === 'uploaded' || outcome === 'unchanged') {
          failures = 0;
          setSaveError(false);
          // Guardado confirmado y sin cambios nuevos esperando.
          if (timer === undefined && !uploadAgain) {
            clearUnsavedMark();
            setSaveStatus((current) => (current === 'idle' ? 'idle' : 'saved'));
          }
        }
        if (uploadAgain && !disposed) {
          uploadAgain = false;
          flush();
        }
      });
    };
    flushNowRef.current = flush;
    let seen = store.getState();
    const unsubscribe = store.subscribe(() => {
      const state = store.getState();
      // Solo cuenta lo que cambia en la evaluación; la lectura en voz
      // alta o una acción que no altera nada no son cambios que subir.
      const changed = state.personal !== seen.personal || state.game !== seen.game ||
        state.progress !== seen.progress;
      const onlyOpenGameChanged = state.personal === seen.personal && state.progress === seen.progress &&
        state.game.completedGames === seen.game.completedGames &&
        state.game.gameLogs === seen.game.gameLogs &&
        state.game.softSkills === seen.game.softSkills;
      seen = state;
      if (!changed) return;
      // Lo que mueve la propia sincronización (cargar lo de la cuenta,
      // descartar lo ajeno) no es trabajo nuevo de la persona.
      if (syncDispatchDepthRef.current > 0) return;
      window.clearTimeout(timer);
      window.clearTimeout(retryTimer);
      retryTimer = undefined;
      // Espera 2 s de calma, pero nunca más de 10 s desde el primer
      // cambio sin guardar: quien respondía seguido (cada cambio
      // reiniciaba la espera) no llegaba a guardar nada en su cuenta.
      const now = Date.now();
      // Solo cuenta lo que cambia después de sincronizar: lo que el
      // propio arranque mueve no es trabajo nuevo de la persona.
      if (accountSync.isHydratedFor(accountId)) {
        // Abrir una actividad no es un cambio que defender frente a lo
        // que guarde la cuenta: se sube, pero no deja marca.
        if (!onlyOpenGameChanged) markUnsaved(accountId);
        setSaveStatus('saving');
      }
      if (!pendingSince) pendingSince = now;
      timer = window.setTimeout(flush, Math.max(0, Math.min(2000, pendingSince + 10000 - now)));
    });
    // Un cambio que quedó sin subir de antes (el efecto se rearmó con
    // un token nuevo, o la página se recargó a medias) se sube ahora.
    if (accountSync.isHydratedFor(accountId) && readUnsavedMark(accountId) !== null) {
      timer = window.setTimeout(flush, 2000);
    }
    // Al ocultar o cerrar la pestaña se guarda al momento lo que
    // estuviera esperando. Sin esto, recargar o cerrar justo después
    // de responder dejaba la cuenta con el estado anterior y, al
    // volver, ese estado sustituía al del dispositivo.
    const flushIfPending = () => { if (hasPending()) flush(); };
    const onVisibility = () => {
      // Al ocultar: no esperar. Al volver: no esperar al reintento.
      if (document.visibilityState === 'hidden') flushIfPending();
      else if (retryTimer !== undefined) flush();
    };
    // Al recuperar la conexión, lo que falló se reintenta ya.
    const onOnline = () => { if (retryTimer !== undefined) flush(); };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', flushIfPending);
    window.addEventListener('online', onOnline);
    return () => {
      disposed = true;
      const pending = hasPending();
      window.clearTimeout(timer);
      window.clearTimeout(retryTimer);
      timer = undefined;
      retryTimer = undefined;
      unsubscribe();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', flushIfPending);
      window.removeEventListener('online', onOnline);
      if (flushNowRef.current === flush) flushNowRef.current = null;
      // Lo que estaba esperando no se pierde al rearmar el efecto: se
      // sube ahora si la sesión sigue siendo la misma (tras cerrar
      // sesión o cambiar de cuenta el token ya es otro y no sube).
      if (pending) flush();
    };
  }, [accountSync, token, accountId, store]);

  // Dos pestañas o dos dispositivos con la misma cuenta: al volver a
  // esta pestaña (o cuando otra guarda en este mismo navegador) se
  // vuelve a pedir el progreso a la cuenta para ver lo hecho en la
  // otra. Que una pestaña atrasada no pise a la otra no depende de
  // esto: cada guardado lleva la versión base y, si la cuenta avanzó,
  // se funde antes de subir (ver accountSync).
  const resync = useCallback(() => {
    const tok = getStoredToken();
    const info = getTokenInfo(tok);
    if (!tok || !info?.isAccount || info.expired) return;
    if (!account || account.id !== info.sub) return;
    // Con la puerta cerrada ya trabaja la maquinaria de reintentos.
    if (sessionUnresolved || !accountSync.isHydratedFor(info.sub)) return;
    if (document.visibilityState !== 'visible') return;
    const now = Date.now();
    if (!otherTabSavedRef.current && now - lastResyncRef.current < RESYNC_MIN_GAP_MS) return;
    otherTabSavedRef.current = false;
    void syncFromServer(tok, account).then(() => {
      if (getStoredToken() === tok && accountSync.hasUnsyncedChanges(info.sub)) flushNowRef.current?.();
    });
  }, [account, accountSync, sessionUnresolved, syncFromServer]);

  useEffect(() => {
    let timer: number | undefined;
    const onVisibility = () => { if (document.visibilityState === 'visible') resync(); };
    const onStorage = (e: StorageEvent) => {
      // Otra pestaña de este navegador ha guardado estado.
      if (e.key !== 'persist:root' || !e.newValue) return;
      otherTabSavedRef.current = true;
      window.clearTimeout(timer);
      timer = window.setTimeout(resync, RESYNC_AFTER_OTHER_TAB_MS);
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', resync);
    window.addEventListener('storage', onStorage);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', resync);
      window.removeEventListener('storage', onStorage);
    };
  }, [resync]);

  // EV-33: sincronización verificada para el paso 1 en
  // recuperación. Refresca /me (los canales de la cuenta deben
  // conocerse para juzgar el estado propio) y sincroniza; el
  // resultado dice si el servidor ya guarda el estado propio.
  const syncNow = useCallback(async (knownAccount?: Account | null): Promise<boolean> => {
    const tok = getStoredToken();
    const info = getTokenInfo(tok);
    if (!tok || !info?.isAccount || info.expired) return false;
    // EV-39: si la cuenta ya la confirmó el servidor (respuesta
    // del registro, canje o persistida de esta misma cuenta),
    // /me no se pide otra vez: era la segunda petición duplicada
    // de la ráfaga del paso 1 y, si fallaba, la verificación
    // podía guardar el progreso pero la puerta quedaba sin
    // cuenta cargada y no abría nunca (terminal en preferencias
    // y tras recargar, E2E 2026-12-22).
    let acc: Account | null =
      knownAccountForToken(knownAccount, info.sub) ??
      knownAccountForToken(account, info.sub) ??
      readKnownAccount(info.sub);
    if (acc) {
      setAccount(acc);
      persistKnownAccount(acc);
    } else {
      try {
        const resp = await sessionFetch('/api/auth/me', tok);
        if (resp.ok) {
          const data = await resp.json();
          const fresh = data.account as Account;
          if (fresh?.id === info.sub) {
            acc = fresh;
            setAccount(acc);
            persistKnownAccount(acc);
          }
        }
      } catch { /* se sincroniza con lo conocido de esta cuenta */ }
    }
    // EV-35: la verificación del paso 1 reintenta unas veces
    // antes de dar el guardado por fallido: un pase transitorio
    // sin verificar (GET en frío, PUT de sustitución rechazado
    // una vez) no debe devolver a la persona al formulario con
    // error si el siguiente pase ya guarda. Agotados los
    // intentos, el error se muestra con el formulario intacto.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await syncFromServer(tok, acc);
      // Verificado = la barrera de hidratación completó, no queda
      // recuperación pendiente y el estado local actual está
      // guardado en el servidor (subido ahora o ya sincronizado).
      // Sin esta última comprobación, una sincronización que
      // hidrata un snapshot propio anterior podría dar por bueno
      // un paso 1 cuya subida inmediata falló.
      if (accountSync.isHydratedFor(info.sub) && accountSync.isIdentityVerifiedFor(info.sub)) {
        const outcome = await accountSync.uploadIfAllowed(tok, info.sub);
        const recovered = !accountSync.isRecoveryFor(info.sub) &&
          (outcome === 'uploaded' || outcome === 'unchanged');
        setRecoveryNeeded(accountSync.isRecoveryFor(info.sub));
        setIdentityVerified(accountSync.isIdentityVerifiedFor(info.sub));
        // EV-39: verificado exige también la cuenta cargada de
        // este token. Sin ella, avanzar al paso 2 dejaba a la
        // persona en «Comprobando tu sesión…» hasta el terminal
        // aunque el progreso estuviera guardado; el error debe
        // verse en el paso 1 con el formulario intacto.
        if (recovered && acc) {
          // EV-37: la racha se cierra al abrirse la puerta.
          setSyncPending(false);
          setSaveError(false);
          setSaveStatus('saved');
          return true;
        }
      }
      if (attempt < 2) {
        await new Promise((resolve) => { window.setTimeout(resolve, 1000); });
      }
    }
    setRecoveryNeeded(accountSync.isRecoveryFor(info.sub));
    setIdentityVerified(accountSync.isIdentityVerifiedFor(info.sub));
    // EV-36: si la verificación del paso 1 no probó la identidad,
    // la sesión queda sin resolver y entra en la racha de
    // reintentos/terminal (antes podía quedar syncPending=false
    // con la puerta bloqueada y sin maquinaria activa).
    if (!accountSync.isIdentityVerifiedFor(info.sub)) setSyncPending(true);
    setSaveError(true);
    setSaveStatus('error');
    return false;
  }, [account, accountSync, syncFromServer]);

  // EV-39: la respuesta del registro (paso 1) ya trae la cuenta
  // confirmada por el servidor. Adoptarla antes de guardar el
  // token hace que load() sincronice con sus canales sin pedir
  // /me en la ráfaga, y que la puerta abra aunque /me falle.
  const adoptAccount = useCallback((acc: Account) => {
    if (!acc?.id) return;
    knownAccountRef.current = acc;
    loadedSubRef.current = acc.id;
    setAccount(acc);
    persistKnownAccount(acc);
  }, []);

  const signIn = useCallback(async (tok: string, acc: Account) => {
    // EV-37: entrar con otra cuenta reinicia el coordinador
    // aunque no hubiera cierre previo: ninguna generación,
    // hidratación ni verificación de la cuenta anterior se
    // hereda, y la segunda cuenta entra igual que la primera.
    if (loadedSubRef.current !== null && loadedSubRef.current !== acc.id) {
      accountSync.reset();
    }
    loadedSubRef.current = acc.id;
    // EV-36: la racha de esta cuenta empieza al entrar; el plazo
    // de reloj corre desde ahora hasta que un pase verifique.
    // EV-37: si ya había una racha persistida de esta cuenta
    // (recarga durante la espera), el plazo continúa.
    bumpStreak(restoredStreakFor(acc.id));
    setSyncPending(true);
    setIdentityVerified(false);
    // EV-38: la cuenta del canje ya trae sus canales; load() la
    // usa sin duplicar la ráfaga con un /me concurrente.
    knownAccountRef.current = acc;
    persistKnownAccount(acc);
    storeToken(tok);
    setToken(tok);
    setAccount(acc);
    setLegacy(false);
    setExpired(false);
    // storeToken dispara AUTH_CHANGED_EVENT y load() sincroniza en
    // paralelo; el coordinador deduplica por token (EV-27).
    // EV-37: signIn no espera a la sincronización: la navegación
    // a la evaluación no queda retenida en /acceso por un GET
    // colgado; la puerta muestra la comprobación y la maquinaria
    // de reintentos/terminal resuelve.
    void syncFromServer(tok, acc);
  }, [accountSync, bumpStreak, restoredStreakFor, syncFromServer]);

  const signOut = useCallback(async (opts?: { force?: boolean }): Promise<boolean> => {
    // Antes de borrar nada, un último guardado. Cerrar sesión borra la
    // evaluación de este dispositivo: si la cuenta no ha recibido los
    // últimos cambios (sin conexión, servidor caído), se perderían sin
    // aviso. En ese caso no se borra y quien llama decide (`force`).
    const tok = getStoredToken();
    const info = getTokenInfo(tok);
    const liveAccountToken = tok && info?.isAccount && !info.expired ? tok : null;
    if (!opts?.force && liveAccountToken && info) {
      // La subida va por la cola del coordinador: espera a la que
      // estuviera en vuelo y sale después, nunca en paralelo.
      const outcome = await accountSync.uploadIfAllowed(liveAccountToken, info.sub).catch((): UploadOutcome => 'failed');
      const unsynced = outcome === 'failed' ||
        (outcome === 'blocked-barrier' && accountSync.hasUnsyncedChanges(info.sub));
      if (unsynced) {
        setSaveError(true);
        setSaveStatus('error');
        return false;
      }
    }
    setLeaving('Cerrando sesión…');
    // El servidor invalida los tokens de la cuenta: uno copiado de
    // este dispositivo deja de valer. Antes se espera a la subida en
    // vuelo (con `force` no se ha esperado arriba), para que el token
    // no caduque a media subida. Ni la espera ni la petición retienen
    // la salida más de 4 s cada una, y un fallo no la impide.
    let serverLogout: Promise<unknown> = Promise.resolve();
    if (liveAccountToken) {
      await withTimeLimit(accountSync.settled(), LOGOUT_WAIT_MS);
      serverLogout = withTimeLimit(
        apiFetch('/api/auth/logout', {
          method: 'POST', token: liveAccountToken, timeoutMs: LOGOUT_WAIT_MS, keepalive: true,
        }).then((resp) => resp.text()).catch(() => ''),
        LOGOUT_WAIT_MS,
      );
    }
    // Cerrar sesión en un dispositivo compartido no debe dejar datos
    // de la evaluación: se borra todo lo local (EV-01). EV-27: se
    // reinician las refs de sincronización y se vuelca el estado
    // reiniciado antes de borrar lo persistido.
    accountSync.reset();
    loadedSubRef.current = null;
    knownAccountRef.current = null;
    persistKnownAccount(null);
    clearToken();
    resetEvaluationState(dispatch);
    setAccount(null);
    setToken(null);
    setLegacy(false);
    setRecoveryNeeded(false);
    setSyncPending(false);
    setIdentityVerified(false);
    setSaveError(false);
    setSaveStatus('idle');
    bumpStreak(emptyStreak());
    await wipeLocalEvaluation();
    await serverLogout;
    window.location.assign('/acceso');
    return true;
  }, [accountSync, bumpStreak, dispatch]);

  const invalidateSyncToken = useCallback((tok: string) => {
    accountSync.invalidateToken(tok);
    accountSync.reset();
    setRecoveryNeeded(false);
    setSyncPending(false);
    setIdentityVerified(false);
    bumpStreak(emptyStreak());
  }, [accountSync, bumpStreak]);

  const saveNow = useCallback(() => { flushNowRef.current?.(); }, []);

  const noteServerVersion = useCallback((version: number) => {
    const info = getTokenInfo(getStoredToken());
    if (!info?.isAccount || info.expired) return;
    accountSync.noteServerVersion(info.sub, version);
  }, [accountSync]);

  const value: AuthState = {
    saveNow,
    account,
    token,
    legacy,
    loading,
    expired,
    recoveryNeeded,
    syncPending,
    syncFailed,
    retrySync,
    identityVerified,
    saveError,
    saveStatus,
    syncNow,
    adoptAccount,
    signIn,
    signOut,
    invalidateSyncToken,
    noteServerVersion,
    leaving,
    beginLeaving: setLeaving,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export const useAuth = (): AuthState => {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth debe usarse dentro de AuthProvider');
  return ctx;
};
