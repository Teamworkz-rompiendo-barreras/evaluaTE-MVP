import {
  createContext, useCallback, useContext, useEffect, useRef, useState, ReactNode,
} from 'react';
import { useDispatch, useStore } from 'react-redux';
import type { AppDispatch, RootState } from '../app/store';
import { persistor } from '../app/store';
import { resetPersonalState } from '../features/personal/personalSlice';
import { resetGameState } from '../features/games/gameSlice';
import { resetProgressState } from '../features/progress/progressSlice';
import {
  AUTH_CHANGED_EVENT, TOKEN_KEY, clearDeviceEvaluationData, clearToken,
  clearWhatsAppVerification, getStoredToken, getTokenInfo, storeToken,
} from '../utils/session';
import { buildSnapshot, hasMeaningfulLocalData, hydrateFromServer } from '../utils/progressSync';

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
  signIn: (token: string, account: Account) => Promise<void>;
  signOut: () => Promise<void>;
  // Compatibilidad con código anterior.
  session: { user: { email: string } } | null;
}

const AuthContext = createContext<AuthState | null>(null);

async function apiFetch(path: string, token: string, init: RequestInit = {}): Promise<Response> {
  return fetch(path, {
    ...init,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(init.headers ?? {}) },
  });
}

export const AuthProvider = ({ children }: { children: ReactNode }) => {
  const dispatch = useDispatch<AppDispatch>();
  const store = useStore<RootState>();
  const [account, setAccount] = useState<Account | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [legacy, setLegacy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [expired, setExpired] = useState(false);
  const lastSyncedRef = useRef<string>('');

  const syncFromServer = useCallback(async (tok: string) => {
    try {
      const resp = await apiFetch('/api/progress', tok);
      if (!resp.ok) return;
      const data = await resp.json();
      if (data.progress) {
        // El servidor manda si tiene datos de la cuenta. EV-25: la
        // hidratación normaliza la identidad al titular del token y
        // no pisa el contacto recién guardado de la misma cuenta.
        hydrateFromServer(dispatch, data, {
          accountId: getTokenInfo(tok)?.sub,
          localPersonal: store.getState().personal,
        });
        lastSyncedRef.current = JSON.stringify(buildSnapshot(store.getState()));
      } else if (hasMeaningfulLocalData(store.getState())) {
        // EV-23: nunca subir el estado local de otra identidad a una
        // cuenta nueva. Si la sesión local es de otra cuenta, se
        // reinicia en vez de contaminar esta.
        const accountId = getTokenInfo(tok)?.sub;
        const localSessionId = store.getState().personal.sessionId;
        if (localSessionId && accountId && localSessionId !== accountId) {
          dispatch(resetPersonalState());
          dispatch(resetGameState());
          dispatch(resetProgressState());
          clearWhatsAppVerification();
          lastSyncedRef.current = JSON.stringify(buildSnapshot(store.getState()));
          return;
        }
        // Primera sincronización tras registrarse: sube lo local.
        const snapshot = buildSnapshot(store.getState());
        await apiFetch('/api/progress', tok, { method: 'PUT', body: JSON.stringify(snapshot) });
        lastSyncedRef.current = JSON.stringify(snapshot);
      }
    } catch { /* sin conexión: se sigue en local */ }
  }, [dispatch, store]);

  const load = useCallback(async () => {
    const tok = getStoredToken();
    const info = getTokenInfo(tok);
    if (!tok || !info) {
      setToken(null); setAccount(null); setLegacy(false); setLoading(false);
      return;
    }
    if (info.expired) {
      clearToken();
      setToken(null); setAccount(null); setLegacy(false);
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
    try {
      const resp = await apiFetch('/api/auth/me', tok);
      if (resp.status === 401) {
        clearToken();
        setToken(null); setAccount(null); setExpired(true); setLoading(false);
        return;
      }
      if (resp.ok) {
        const data = await resp.json();
        setAccount(data.account as Account);
        await syncFromServer(tok);
      }
    } catch { /* sin conexión: se mantiene el token y se reintenta al navegar */ }
    setLoading(false);
  }, [syncFromServer]);

  useEffect(() => { void load(); }, [load]);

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
        dispatch(resetPersonalState());
        dispatch(resetGameState());
        dispatch(resetProgressState());
        clearWhatsAppVerification();
        setAccount(null);
        setToken(null);
        setLegacy(false);
        lastSyncedRef.current = '';
        try { void persistor.purge(); } catch { /* ignore */ }
        if (window.location.pathname !== '/acceso') {
          window.location.assign('/acceso');
        }
      } else if (e.newValue !== e.oldValue) {
        void load();
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [dispatch, load]);

  // Guardado con debounce de los cambios locales en la cuenta.
  useEffect(() => {
    if (!token || !account) return;
    let timer: number | undefined;
    const unsubscribe = store.subscribe(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(async () => {
        // EV-23: no guardar en esta cuenta un estado cuya sesión
        // local pertenece a otra identidad.
        const localSessionId = store.getState().personal.sessionId;
        if (localSessionId && localSessionId !== account.id) return;
        const snapshot = buildSnapshot(store.getState());
        const serialized = JSON.stringify(snapshot);
        if (serialized === lastSyncedRef.current) return;
        try {
          const resp = await apiFetch('/api/progress', token, {
            method: 'PUT', body: serialized,
          });
          if (resp.ok) lastSyncedRef.current = serialized;
          if (resp.status === 401) setExpired(true);
        } catch { /* se reintentará con el siguiente cambio */ }
      }, 2000);
    });
    return () => { window.clearTimeout(timer); unsubscribe(); };
  }, [token, account, store]);

  const signIn = useCallback(async (tok: string, acc: Account) => {
    storeToken(tok, acc.id);
    setToken(tok);
    setAccount(acc);
    setLegacy(false);
    setExpired(false);
    await syncFromServer(tok);
  }, [syncFromServer]);

  const signOut = useCallback(async () => {
    // Cerrar sesión en un dispositivo compartido no debe dejar datos
    // de la evaluación: se borra todo lo local (EV-01).
    clearToken();
    clearDeviceEvaluationData();
    dispatch(resetPersonalState());
    dispatch(resetGameState());
    dispatch(resetProgressState());
    setAccount(null);
    setToken(null);
    setLegacy(false);
    try { await persistor.purge(); } catch { /* ignore */ }
    window.location.assign('/acceso');
  }, [dispatch]);

  const value: AuthState = {
    account,
    token,
    legacy,
    loading,
    expired,
    signIn,
    signOut,
    session: account ? { user: { email: account.email ?? account.whatsapp ?? '' } } : null,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export const useAuth = (): AuthState => {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth debe usarse dentro de AuthProvider');
  return ctx;
};
