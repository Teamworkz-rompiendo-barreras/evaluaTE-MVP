import {
  createContext, useCallback, useContext, useEffect, useRef, useState, ReactNode,
} from 'react';
import { useDispatch, useStore } from 'react-redux';
import type { AppDispatch, RootState } from '../app/store';
import { persistor } from '../app/store';
import { resetPersonalState, saveContact, startSession } from '../features/personal/personalSlice';
import { resetGameState } from '../features/games/gameSlice';
import { resetProgressState } from '../features/progress/progressSlice';
import {
  AUTH_CHANGED_EVENT, TOKEN_KEY, clearDeviceEvaluationData, clearToken,
  clearWhatsAppVerification, contactKeyFor, getStoredToken, getTokenInfo, storeToken,
} from '../utils/session';
import { createAccountSync } from '../utils/accountSync';
import type { AccountSync } from '../utils/accountSync';
import type { ServerProgress } from '../utils/progressSync';
import {
  SYNC_RETRY_DELAY_MS, checkStreakDeadline, emptyStreak, isGateBlocked,
  parsePersistedStreak, recordUnresolvedPass, recordVerified,
  resetStreakForRetry, restoreStreak, serializeStreak, shouldScheduleSyncRetry,
} from '../utils/syncRetry';
import type { SyncStreak } from '../utils/syncRetry';
import {
  ACCOUNT_STORAGE_KEY, knownAccountForToken, parseKnownAccount, serializeKnownAccount,
} from '../utils/accountSession';
import { accountContactToSeed } from '../utils/registrationResume';

export interface Account {
  id: string;
  email: string | null;
  whatsapp: string | null;
  firstName: string | null;
  lastName: string | null;
  /** Cuenta antigua solo-WhatsApp: debe añadir su correo. */
  needsEmailMigration?: boolean;
  hasRecoveryCode?: boolean;
}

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
   * EV-33: sincroniza ahora con la cuenta (refresca /me para
   * conocer sus canales) y devuelve true si la recuperación
   * quedó completada (el servidor ya guarda el estado propio).
   * El paso 1 lo usa para no avanzar al paso 2 hasta verificar
   * que la sustitución del snapshot ajeno se guardó.
   */
  syncNow: (knownAccount?: Account | null) => Promise<boolean>;
  /**
   * Guardado verificado inmediato del estado local ya probado
   * propio, sin re-hidratar antes (hidratar podría pisar lo
   * recién hecho con el snapshot anterior del servidor). Al
   * terminar una actividad no basta el debounce de 2 s: un
   * cierre rápido tras la última escena perdía la subida.
   * Devuelve true solo si el servidor ya guarda este estado.
   */
  saveNow: () => Promise<boolean>;
  /**
   * EV-39: adopta la cuenta que el servidor acaba de confirmar
   * (respuesta del registro paso 1) antes de guardar el token:
   * load() sincroniza con sus canales sin duplicar /me en la
   * ráfaga del paso 1, y la puerta puede abrir aunque /me
   * falle después.
   */
  adoptAccount: (account: Account) => void;
  signIn: (token: string, account: Account) => Promise<void>;
  signOut: () => Promise<void>;
  /**
   * EV-32: invalida la sincronización del token indicado tras
   * borrar los datos de su cuenta: ningún PUT tardío recrea el
   * snapshot borrado y la cuenta renace limpia al volver.
   */
  invalidateSyncToken: (token: string) => void;
  // Compatibilidad con código anterior.
  session: { user: { email: string } } | null;
}

const AuthContext = createContext<AuthState | null>(null);

// Marca de «hay cambios locales sin guardar en la cuenta». Se escribe
// en cuanto cambia el estado y se borra cuando el servidor confirma el
// guardado. Si la página se cierra o recarga entre medias, la marca
// sobrevive y la siguiente sincronización sube el estado local en vez
// de sustituirlo por el del servidor (ver accountSync). Caduca a las
// 24 horas: un resto antiguo no debe pisar lo hecho en otro dispositivo.
const UNSAVED_KEY = 'evaluate-unsaved';
const UNSAVED_MAX_AGE_MS = 24 * 60 * 60 * 1000;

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
    if (Date.now() - mark.at > UNSAVED_MAX_AGE_MS) return null;
    return mark.at;
  } catch {
    return null;
  }
}

async function apiFetch(path: string, token: string, init: RequestInit = {}): Promise<Response> {
  // EV-35: ninguna petición de sesión espera para siempre. Una
  // función en frío que no responde dejaba la sincronización
  // pendiente sin salida; con límite de tiempo, el fallo entra
  // en el bucle acotado de reintentos y, si persiste, en el
  // estado terminal con reintento manual.
  const controller = new AbortController();
  // EV-38: 12 s, no 20. Una invocación serverless colgada (BD
  // saturada) retenía el pase y, con el single-flight de load(),
  // también todos los reintentos: abortar antes deja que el
  // siguiente pase caiga en una instancia sana.
  const timer = window.setTimeout(() => controller.abort(), 12000);
  try {
    return await fetch(path, {
      ...init,
      // EV-40: las respuestas de sesión nunca salen de la caché
      // del navegador. La cabecera pública de vercel.json hacía
      // que GET /api/progress de una cuenta se sirviera a la
      // siguiente sesión en el mismo dispositivo (la clave de
      // caché es la URL, no el token): tras recuperarse C, A
      // recibió el snapshot cacheado de C y cayó en falsa
      // recuperación. Servidor y vercel.json ya dicen no-store;
      // esto lo garantiza también desde el cliente.
      cache: 'no-store',
      signal: init.signal ?? controller.signal,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(init.headers ?? {}) },
    });
  } finally {
    window.clearTimeout(timer);
  }
}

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

/**
 * EV-27: ¿queda datos de la evaluación en persist:root? Tras el
 * logout se comprueba antes de navegar: redux-persist puede
 * reescribir la clave entre el borrado y el purge si un dispatch
 * llega tarde, y otra pestaña podría rehidratarlos.
 */
function persistedEvaluationDataRemains(): boolean {
  try {
    const raw = localStorage.getItem('persist:root');
    if (!raw) return false;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const parseSlice = (value: unknown): Record<string, unknown> => {
      if (typeof value !== 'string') return {};
      try { return JSON.parse(value) as Record<string, unknown>; } catch { return {}; }
    };
    const personal = parseSlice(parsed['personal']);
    const progress = parseSlice(parsed['progress']);
    const completed = progress['completedGames'];
    return Boolean(
      personal['firstName'] ||
      personal['sessionId'] ||
      personal['report'] ||
      (Array.isArray(completed) && completed.length > 0),
    );
  } catch {
    return true;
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
  const [recoveryNeeded, setRecoveryNeeded] = useState(false);
  const [syncPending, setSyncPending] = useState(false);
  const [identityVerified, setIdentityVerified] = useState(false);
  const [saveError, setSaveError] = useState(false);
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
  if (!accountSyncRef.current) {
    accountSyncRef.current = createAccountSync({
      fetchProgress: async (tok) => {
        try {
          const resp = await apiFetch('/api/progress', tok);
          // EV-38: un 401 no es un fallo transitorio que reintentar
          // hasta el terminal: la sesión caducó o no es válida.
          if (resp.status === 401) setExpired(true);
          if (!resp.ok) return null;
          return (await resp.json()) as ServerProgress;
        } catch {
          return null;
        }
      },
      putProgress: async (tok, snapshot) => {
        try {
          const body = JSON.stringify(snapshot);
          const resp = await apiFetch('/api/progress', tok, {
            method: 'PUT', body,
            // keepalive deja terminar el guardado aunque la página se
            // cierre o recargue. El navegador lo limita a 64 KB.
            keepalive: body.length < 60_000,
          });
          if (resp.status === 401) setExpired(true);
          // Hay que consumir el cuerpo aunque no se use: una
          // respuesta sin leer retiene su conexión, y tras unas
          // cuantas subidas el navegador agota las conexiones por
          // origen y las siguientes peticiones quedan en cola sin
          // llegar al servidor (recorrido completo colgado en la
          // sexta actividad, PR #192).
          await resp.text().catch(() => '');
          return resp.ok;
        } catch {
          return false;
        }
      },
      dispatch,
      getState: () => store.getState(),
      resetLocalEvaluation: () => {
        dispatch(resetPersonalState());
        dispatch(resetGameState());
        dispatch(resetProgressState());
        clearWhatsAppVerification();
      },
      unsavedLocalSince: readUnsavedMark,
      // EV-30: adopta el estado local como de la cuenta cuando
      // su contacto coincide con ella (recuperación: el paso 1
      // recién enviado puede traer un sessionId aún no adoptado).
      adoptLocalIdentity: (accountId: string) => {
        const p = store.getState().personal;
        dispatch(startSession({
          sessionId: accountId,
          contactKey: contactKeyFor(p.email ?? '', p.whatsapp ?? ''),
        }));
      },
    });
  }
  const accountSync = accountSyncRef.current;

  const syncFromServer = useCallback(async (tok: string, acc?: Account | null) => {
    // EV-34: la página del equipo (/equipo/confirmar) no es una
    // sesión de candidatura: su pestaña no sincroniza ni
    // hidrata estado de ninguna cuenta. En la E2E esa pestaña
    // permanecía abierta con su propio AuthContext y podía
    // reescribir persist:root con una hidratación tardía.
    if (window.location.pathname.startsWith('/equipo/')) return;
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
      // EV-34: la pestaña del equipo no carga sesión de candidatura.
      if (window.location.pathname.startsWith('/equipo/')) {
        setSyncPending(false); setIdentityVerified(false); setLoading(false);
        return;
      }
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
        const resp = await apiFetch('/api/auth/me', tok);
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
  // EV-37: la maquinaria se gobierna por la puerta bloqueada
  // completa (loading, syncPending, identidad, cuenta), no solo
  // por identidad sin verificar: todo estado que pinta
  // «Comprobando tu sesión…» entra en la racha y llega al
  // terminal por plazo de reloj.
  const sessionUnresolved = isGateBlocked({
    isAccountSession: Boolean(tokenInfo?.isAccount && !tokenInfo.expired),
    loading,
    syncPending,
    identityVerified,
    accountMatches: Boolean(account && tokenInfo && account.id === tokenInfo.sub),
  });
  useEffect(() => {
    if (!sessionUnresolved) {
      // Puerta abierta con sesión de cuenta: la racha se cierra
      // y su plazo persistido se olvida. Solo aquí se cierra por
      // verificación de la puerta completa, nunca por un pase
      // parcial. Sin token en estado (primer render tras
      // recargar, antes de load) no se toca la racha persistida:
      // borrarla ahí reiniciaba el plazo en cada recarga.
      const isAccountSession = Boolean(tokenInfo?.isAccount && !tokenInfo.expired);
      if (isAccountSession &&
          (streakRef.current.unresolvedSince !== null || streakRef.current.failed)) {
        bumpStreak(recordVerified(streakRef.current, streakRef.current.sub ?? ''));
      }
      return;
    }
    // Puerta bloqueada sin racha marcada (p. ej. syncPending
    // quedó en true con identidad verificada): la racha arranca
    // ahora, restaurando el inicio persistido si lo hay.
    if (streakRef.current.unresolvedSince === null && !streakRef.current.failed && tokenInfo?.sub) {
      bumpStreak(restoredStreakFor(tokenInfo.sub));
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
  }, [sessionUnresolved, syncFailed, streakVersion, token, tokenInfo?.sub, load, bumpStreak, restoredStreakFor]);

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
      // EV-34: la pestaña del equipo no reacciona a la sesión de
      // candidatura (ni navega a /acceso ni toca su estado).
      if (window.location.pathname.startsWith('/equipo/')) return;
      if (e.key !== TOKEN_KEY) return;
      if (!e.newValue) {
        // EV-32: el token retirado (cierre o borrado en otra
        // pestaña) no vuelve a sincronizar desde esta pestaña.
        if (e.oldValue) accountSync.invalidateToken(e.oldValue);
        accountSync.reset();
        dispatch(resetPersonalState());
        dispatch(resetGameState());
        dispatch(resetProgressState());
        clearWhatsAppVerification();
        loadedSubRef.current = null;
        knownAccountRef.current = null;
        persistKnownAccount(null);
        bumpStreak(emptyStreak());
        setAccount(null);
        setToken(null);
        setLegacy(false);
        setRecoveryNeeded(false);
        setSyncPending(false);
        setIdentityVerified(false);
        void (async () => {
          try {
            await persistor.flush();
            await persistor.purge();
            // EV-29: sin más escrituras de persistencia en esta
            // pestaña hasta la recarga (una hidratación tardía no
            // debe reescribir persist:root tras el purge).
            persistor.pause();
          } catch { /* ignore */ }
          clearDeviceEvaluationData();
          if (persistedEvaluationDataRemains()) {
            try { localStorage.removeItem('persist:root'); } catch { /* ignore */ }
          }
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
  useEffect(() => {
    if (!token || !account) return;
    // EV-34: token y cuenta deben ser de la misma cuenta; un
    // emparejamiento transitorio (token nuevo, cuenta vieja)
    // nunca programa subidas.
    if (getTokenInfo(token)?.sub !== account.id) return;
    let timer: number | undefined;
    let pendingSince = 0;
    const flush = () => {
        window.clearTimeout(timer);
        timer = undefined;
        pendingSince = 0;
        // EV-37: una subida programada por la cuenta anterior no
        // se ejecuta ni aplica estados sobre la sesión actual:
        // su uploadIfAllowed cambiaría la cuenta activa del
        // coordinador e invalidaría la sincronización en vuelo
        // de la segunda cuenta.
        if (getStoredToken() !== token) return;
        void accountSync.uploadIfAllowed(token, account.id).then((outcome) => {
          if (getStoredToken() !== token) return;
          setRecoveryNeeded(accountSync.isRecoveryFor(account.id));
          const verified = accountSync.isIdentityVerifiedFor(account.id);
          setIdentityVerified(verified);
          if (!verified) setSyncPending(true);
          // EV-37: la racha se cierra cuando la puerta se abre
          // (efecto de puerta bloqueada), no por una subida
          // parcial que podría reiniciar el plazo en bucle.
          // EV-33: un fallo de subida se muestra; antes quedaba
          // en silencio y la persona solo lo descubría al volver
          // y encontrar su evaluación sin guardar.
          if (outcome === 'failed') setSaveError(true);
          else if (outcome === 'uploaded' || outcome === 'unchanged') {
            setSaveError(false);
            // Guardado confirmado y sin cambios nuevos esperando.
            if (timer === undefined) clearUnsavedMark();
          }
        });
    };
    const unsubscribe = store.subscribe(() => {
      window.clearTimeout(timer);
      // Espera 2 s de calma, pero nunca más de 10 s desde el primer
      // cambio sin guardar: quien respondía seguido (cada cambio
      // reiniciaba la espera) no llegaba a guardar nada en su cuenta.
      const now = Date.now();
      // Solo cuenta lo que cambia después de sincronizar: lo que el
      // propio arranque o la carga desde el servidor mueven no es
      // trabajo nuevo de la persona.
      if (accountSync.isHydratedFor(account.id)) markUnsaved(account.id);
      if (!pendingSince) pendingSince = now;
      timer = window.setTimeout(flush, Math.max(0, Math.min(2000, pendingSince + 10000 - now)));
    });
    // Al ocultar o cerrar la pestaña se guarda al momento lo que
    // estuviera esperando. Sin esto, recargar o cerrar justo después
    // de responder dejaba la cuenta con el estado anterior y, al
    // volver, ese estado sustituía al del dispositivo.
    const flushIfPending = () => { if (timer !== undefined) flush(); };
    const onHidden = () => { if (document.visibilityState === 'hidden') flushIfPending(); };
    document.addEventListener('visibilitychange', onHidden);
    window.addEventListener('pagehide', flushIfPending);
    return () => {
      window.clearTimeout(timer);
      unsubscribe();
      document.removeEventListener('visibilitychange', onHidden);
      window.removeEventListener('pagehide', flushIfPending);
    };
  }, [accountSync, bumpStreak, token, account, store]);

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
        const resp = await apiFetch('/api/auth/me', tok);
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
    return false;
  }, [account, accountSync, bumpStreak, syncFromServer]);

  const saveNow = useCallback(async (): Promise<boolean> => {
    const tok = getStoredToken();
    const info = getTokenInfo(tok);
    if (!tok || !info?.isAccount || info.expired) return false;
    if (!accountSync.isHydratedFor(info.sub) || !accountSync.isIdentityVerifiedFor(info.sub)) {
      // Sin identidad probada no se sube nada: la sincronización
      // completa es quien debe resolver la sesión primero.
      return syncNow();
    }
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const outcome = await accountSync.uploadIfAllowed(tok, info.sub);
      if (outcome === 'uploaded' || outcome === 'unchanged') {
        setSaveError(false);
        return true;
      }
      if (attempt < 2) {
        await new Promise((resolve) => { window.setTimeout(resolve, 1000); });
      }
    }
    setSaveError(true);
    return false;
  }, [accountSync, syncNow]);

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
    storeToken(tok, acc.id);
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

  const signOut = useCallback(async () => {
    // Cerrar sesión en un dispositivo compartido no debe dejar datos
    // de la evaluación: se borra todo lo local (EV-01). EV-27: se
    // reinician las refs de sincronización, se vuelca el estado
    // reiniciado (flush) antes del purge y se comprueba que
    // persist:root ya no contiene datos de la evaluación.
    accountSync.reset();
    loadedSubRef.current = null;
    knownAccountRef.current = null;
    persistKnownAccount(null);
    clearToken();
    dispatch(resetPersonalState());
    dispatch(resetGameState());
    dispatch(resetProgressState());
    clearWhatsAppVerification();
    setAccount(null);
    setToken(null);
    setLegacy(false);
    setRecoveryNeeded(false);
    setSyncPending(false);
    setIdentityVerified(false);
    setSaveError(false);
    bumpStreak(emptyStreak());
    try {
      await persistor.flush();
      await persistor.purge();
      persistor.pause();
    } catch { /* ignore */ }
    clearDeviceEvaluationData();
    if (persistedEvaluationDataRemains()) {
      try { localStorage.removeItem('persist:root'); } catch { /* ignore */ }
    }
    window.location.assign('/acceso');
  }, [accountSync, bumpStreak, dispatch]);

  const invalidateSyncToken = useCallback((tok: string) => {
    accountSync.invalidateToken(tok);
    accountSync.reset();
    setRecoveryNeeded(false);
    setSyncPending(false);
    setIdentityVerified(false);
    bumpStreak(emptyStreak());
  }, [accountSync, bumpStreak]);

  const value: AuthState = {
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
    syncNow,
    saveNow,
    adoptAccount,
    signIn,
    signOut,
    invalidateSyncToken,
    session: account ? { user: { email: account.email ?? account.whatsapp ?? '' } } : null,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export const useAuth = (): AuthState => {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth debe usarse dentro de AuthProvider');
  return ctx;
};
