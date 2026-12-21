import {
  createContext, useCallback, useContext, useEffect, useRef, useState, ReactNode,
} from 'react';
import { useDispatch, useStore } from 'react-redux';
import type { AppDispatch, RootState } from '../app/store';
import { persistor } from '../app/store';
import { resetPersonalState, startSession } from '../features/personal/personalSlice';
import { resetGameState } from '../features/games/gameSlice';
import { resetProgressState } from '../features/progress/progressSlice';
import {
  AUTH_CHANGED_EVENT, TOKEN_KEY, clearDeviceEvaluationData, clearToken,
  clearWhatsAppVerification, contactKeyFor, getStoredToken, getTokenInfo, storeToken,
} from '../utils/session';
import { createAccountSync } from '../utils/accountSync';
import type { AccountSync } from '../utils/accountSync';
import type { ServerProgress } from '../utils/progressSync';
import { SYNC_RETRY_DELAY_MS, isSyncRetryExhausted, shouldScheduleSyncRetry } from '../utils/syncRetry';

export interface Account {
  id: string;
  email: string | null;
  whatsapp: string | null;
  firstName: string | null;
  lastName: string | null;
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
  syncNow: () => Promise<boolean>;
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

async function apiFetch(path: string, token: string, init: RequestInit = {}): Promise<Response> {
  // EV-35: ninguna petición de sesión espera para siempre. Una
  // función en frío que no responde dejaba la sincronización
  // pendiente sin salida; con límite de tiempo, el fallo entra
  // en el bucle acotado de reintentos y, si persiste, en el
  // estado terminal con reintento manual.
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 20000);
  try {
    return await fetch(path, {
      ...init,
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
  // EV-35: estado terminal de la sincronización y contador de
  // intentos como estado (no ref): el efecto de reintento debe
  // re-ejecutarse en cada intento aunque syncPending siga true.
  const [syncFailed, setSyncFailed] = useState(false);
  const [syncAttempts, setSyncAttempts] = useState(0);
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
          if (!resp.ok) return null;
          return (await resp.json()) as ServerProgress;
        } catch {
          return null;
        }
      },
      putProgress: async (tok, snapshot) => {
        try {
          const resp = await apiFetch('/api/progress', tok, {
            method: 'PUT', body: JSON.stringify(snapshot),
          });
          if (resp.status === 401) setExpired(true);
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
    // EV-34: una cuenta que no es la del token nunca aporta sus
    // canales a esta sincronización.
    const ownAccount = acc && acc.id === accountId ? acc : null;
    setSyncPending(true);
    setIdentityVerified(false);
    // EV-29: antes de sincronizar, el estado local que no
    // pertenece a esta cuenta se descarta (p. ej. rehidratado de
    // persist:root tras un logout cuya limpieza otra pestaña
    // deshizo): nunca debe verse bajo esta sesión.
    accountSync.dropForeignLocalState(accountId, accountContactKeyOf(ownAccount), accountContactsOf(ownAccount));
    await accountSync.sync(tok, accountId, accountContactKeyOf(ownAccount), accountContactsOf(ownAccount));
    setRecoveryNeeded(accountSync.isRecoveryFor(accountId));
    const verified = accountSync.isIdentityVerifiedFor(accountId);
    setIdentityVerified(verified);
    setSyncPending(!verified);
    // EV-35: verificar cierra cualquier racha de fallo anterior.
    if (verified) setSyncFailed(false);
  }, [accountSync]);

  const load = useCallback(async () => {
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
      setToken(null); setAccount(null); setLegacy(false); setRecoveryNeeded(false); setSyncPending(false); setIdentityVerified(false); setLoading(false);
      return;
    }
    if (info.expired) {
      clearToken();
      accountSync.reset();
      loadedSubRef.current = null;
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
    if (loadedSubRef.current !== info.sub) {
      loadedSubRef.current = info.sub;
      accountSync.reset();
      setAccount(null);
      setRecoveryNeeded(false);
      setIdentityVerified(false);
      setSyncPending(true);
      setSyncFailed(false);
      setSyncAttempts(0);
    }
    try {
      const resp = await apiFetch('/api/auth/me', tok);
      if (resp.status === 401) {
        clearToken();
        accountSync.reset();
        loadedSubRef.current = null;
        setToken(null); setAccount(null); setRecoveryNeeded(false); setSyncPending(false); setIdentityVerified(false); setExpired(true); setLoading(false);
        return;
      }
      if (resp.ok) {
        const data = await resp.json();
        setAccount(data.account as Account);
        await syncFromServer(tok, data.account as Account);
      } else {
        // EV-29: /me no resolvió (p. ej. 503 en frío). Se
        // sincroniza igualmente por el sub del token para no
        // dejar estado sin verificar en pantalla; el reintento
        // completará la cuenta cuando el servicio responda.
        await syncFromServer(tok, null);
      }
    } catch {
      // Sin conexión: se mantiene el token, el estado local ajeno
      // se descarta y la sincronización queda pendiente.
      await syncFromServer(tok, null).catch(() => { /* sigue pendiente */ });
    }
    setLoading(false);
  }, [accountSync, syncFromServer]);

  useEffect(() => { void load(); }, [load]);

  // EV-29/EV-35: si la sincronización no completó (GET sin
  // resolver, p. ej. función en frío), se reintenta mientras las
  // pantallas muestran el estado de carga; la barrera de subida
  // sigue cerrada hasta que complete. El contador de intentos
  // es estado y forma parte de las dependencias: antes era un
  // ref y el efecto dependía solo de syncPending, que no
  // cambiaba entre pases sin verificar, así que el temporizador
  // se programaba una sola vez y un segundo pase transitorio
  // dejaba la sesión en «Comprobando tu sesión…» para siempre
  // (E2E 2026-12-21, cuenta C). Agotados los intentos, la
  // sesión pasa a syncFailed: error honesto con reintento
  // manual, nunca espera eterna ni datos sin verificar.
  useEffect(() => {
    if (!syncPending) {
      setSyncAttempts(0);
      return;
    }
    if (!token || syncFailed) return;
    const retryState = { pending: syncPending, failed: syncFailed, attempts: syncAttempts };
    if (isSyncRetryExhausted(retryState)) {
      setSyncFailed(true);
      return;
    }
    if (!shouldScheduleSyncRetry(retryState)) return;
    const t = window.setTimeout(() => {
      setSyncAttempts((attempts) => attempts + 1);
      // EV-34: el reintento refresca /me (load), no sincroniza
      // con la cuenta recordada: si /me falló al principio, los
      // canales seguirían desconocidos para siempre y la
      // identidad nunca se probaría.
      void load();
    }, SYNC_RETRY_DELAY_MS);
    return () => window.clearTimeout(t);
  }, [syncPending, token, load, syncAttempts, syncFailed]);

  // EV-35: reintento manual tras el fallo terminal: nueva racha
  // acotada de intentos con /me refrescado.
  const retrySync = useCallback(() => {
    setSyncFailed(false);
    setSyncAttempts(0);
    setSyncPending(true);
    void load();
  }, [load]);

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
  }, [accountSync, dispatch, load]);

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
    const unsubscribe = store.subscribe(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        void accountSync.uploadIfAllowed(token, account.id).then((outcome) => {
          setRecoveryNeeded(accountSync.isRecoveryFor(account.id));
          const verified = accountSync.isIdentityVerifiedFor(account.id);
          setIdentityVerified(verified);
          if (!verified) setSyncPending(true);
          // EV-33: un fallo de subida se muestra; antes quedaba
          // en silencio y la persona solo lo descubría al volver
          // y encontrar su evaluación sin guardar.
          if (outcome === 'failed') setSaveError(true);
          else if (outcome === 'uploaded' || outcome === 'unchanged') setSaveError(false);
        });
      }, 2000);
    });
    return () => { window.clearTimeout(timer); unsubscribe(); };
  }, [accountSync, token, account, store]);

  // EV-33: sincronización verificada para el paso 1 en
  // recuperación. Refresca /me (los canales de la cuenta deben
  // conocerse para juzgar el estado propio) y sincroniza; el
  // resultado dice si el servidor ya guarda el estado propio.
  const syncNow = useCallback(async (): Promise<boolean> => {
    const tok = getStoredToken();
    const info = getTokenInfo(tok);
    if (!tok || !info?.isAccount || info.expired) return false;
    let acc: Account | null = account?.id === info.sub ? account : null;
    try {
      const resp = await apiFetch('/api/auth/me', tok);
      if (resp.ok) {
        const data = await resp.json();
        const fresh = data.account as Account;
        if (fresh?.id === info.sub) {
          acc = fresh;
          setAccount(acc);
        }
      }
    } catch { /* se sincroniza con lo conocido de esta cuenta */ }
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
        if (recovered) {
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
    setSaveError(true);
    return false;
  }, [account, accountSync, syncFromServer]);

  const signIn = useCallback(async (tok: string, acc: Account) => {
    loadedSubRef.current = acc.id;
    setSyncFailed(false);
    setSyncAttempts(0);
    setSyncPending(true);
    setIdentityVerified(false);
    storeToken(tok, acc.id);
    setToken(tok);
    setAccount(acc);
    setLegacy(false);
    setExpired(false);
    // storeToken dispara AUTH_CHANGED_EVENT y load() sincroniza en
    // paralelo; el coordinador deduplica por token (EV-27).
    await syncFromServer(tok, acc);
  }, [syncFromServer]);

  const signOut = useCallback(async () => {
    // Cerrar sesión en un dispositivo compartido no debe dejar datos
    // de la evaluación: se borra todo lo local (EV-01). EV-27: se
    // reinician las refs de sincronización, se vuelca el estado
    // reiniciado (flush) antes del purge y se comprueba que
    // persist:root ya no contiene datos de la evaluación.
    accountSync.reset();
    loadedSubRef.current = null;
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
    setSyncFailed(false);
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
  }, [accountSync, dispatch]);

  const invalidateSyncToken = useCallback((tok: string) => {
    accountSync.invalidateToken(tok);
    accountSync.reset();
    setRecoveryNeeded(false);
    setSyncPending(false);
    setIdentityVerified(false);
    setSyncFailed(false);
  }, [accountSync]);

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
