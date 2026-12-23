// src/app/store.ts

import { configureStore, combineReducers } from '@reduxjs/toolkit';
import { persistStore, persistReducer } from 'redux-persist';
import type { PersistConfig } from 'redux-persist';
import storage from 'redux-persist/lib/storage';

import accessibilityReducer from './accessibilitySlice';
import personalReducer, { normalizePersonalState } from '../features/personal/personalSlice';
import type { PersonalState } from '../features/personal/personalSlice';
import progressReducer from '../features/progress/progressSlice';
import syncBaseReducer, { parseSyncBase } from '../features/progress/syncBaseSlice';
import gameReducer, { hydrateGameState } from '../features/games/gameSlice';
import { getStoredToken, getTokenInfo } from '../utils/session';
import { persistedStateFate } from '../utils/accountSession';
import { registerPersistor } from '../utils/evaluationReset';

// Combina todos los reducers
const rootReducer = combineReducers({
  personal: personalReducer,
  progress: progressReducer,
  accessibility: accessibilityReducer,
  game: gameReducer,
  syncBase: syncBaseReducer,
});

// EV-34: al rehidratar, el estado persistido solo entra si
// pertenece al titular del token guardado. Un persist:root
// escrito por otra cuenta (o resucitado por una pestaña con una
// hidratación tardía) se descarta antes de que ninguna
// pantalla lo vea: los slices de la evaluación vuelven a su
// estado inicial y la sincronización trae los datos de la
// cuenta desde el servidor. Sin token se conserva el borrador
// (flujo de «sesión anterior» en dispositivo compartido, sin
// prerrelleno), y con el token caducado también: lo que la persona
// hizo y no llegó a subir se sube al volver a entrar, y solo si
// entra la misma cuenta (ver persistedStateFate). La accesibilidad
// no es dato de la evaluación y siempre se conserva.
function hasPersistedEvaluationData(inbound: Record<string, unknown>): boolean {
  const personal = (inbound['personal'] ?? {}) as Record<string, unknown>;
  const game = (inbound['game'] ?? {}) as Record<string, unknown>;
  const progress = (inbound['progress'] ?? {}) as Record<string, unknown>;
  const nonEmptyArray = (value: unknown) => Array.isArray(value) && value.length > 0;
  const nonEmptyRecord = (value: unknown) =>
    Boolean(value) && typeof value === 'object' && Object.keys(value as object).length > 0;
  return Boolean(
    personal['firstName'] || personal['lastName'] || personal['email'] ||
    personal['whatsapp'] || personal['contactKey'] || personal['jobPreferences'] ||
    personal['cvFile'] || personal['cvAnalysis'] || personal['report'] ||
    nonEmptyArray(personal['softSkills']) ||
    nonEmptyArray(game['completedGames']) || nonEmptyRecord(game['gameLogs']) ||
    nonEmptyArray(game['softSkills']) || game['currentGameId'] ||
    nonEmptyArray(progress['completedGames']),
  );
}

type AppRootState = ReturnType<typeof rootReducer>;

function identityStateReconciler(
  inboundState: AppRootState,
  _originalState: AppRootState,
  reducedState: AppRootState,
): AppRootState {
  const inbound = inboundState as unknown as Record<string, unknown>;
  const merged: Record<string, unknown> = { ...(reducedState as unknown as Record<string, unknown>) };
  for (const key of Object.keys(inbound)) {
    if (key !== '_persist') merged[key] = inbound[key];
  }
  // Lo guardado por una versión anterior puede traer campos que ya
  // no existen o un informe con otra forma: se pone al día al entrar.
  if (inbound['personal'] && typeof inbound['personal'] === 'object') {
    merged['personal'] = normalizePersonalState({
      ...reducedState.personal,
      ...(inbound['personal'] as Partial<PersonalState>),
    });
  }
  if (inbound['game'] && typeof inbound['game'] === 'object') {
    merged['game'] = gameReducer(undefined, hydrateGameState(inbound['game'] as never));
  }
  if (inbound['accessibility'] && typeof inbound['accessibility'] === 'object') {
    merged['accessibility'] = {
      audioAssistiveMode: (inbound['accessibility'] as { audioAssistiveMode?: unknown }).audioAssistiveMode === true,
    };
  }
  // La base de sincronización solo vale con la forma esperada.
  merged['syncBase'] = parseSyncBase(inbound['syncBase']);
  const personal = (inbound['personal'] ?? {}) as Record<string, unknown>;
  const fate = persistedStateFate({
    tokenInfo: getTokenInfo(getStoredToken()),
    ownerSessionId: typeof personal['sessionId'] === 'string' ? personal['sessionId'] : '',
    hasEvaluationData: hasPersistedEvaluationData(inbound),
  });
  if (fate === 'keep') return merged as unknown as AppRootState;
  return {
    ...merged,
    personal: reducedState.personal,
    progress: reducedState.progress,
    game: reducedState.game,
    syncBase: reducedState.syncBase,
  } as unknown as AppRootState;
}

// Configuración de persistencia
const persistConfig: PersistConfig<AppRootState> = {
  key: 'root',
  storage,
  whitelist: ['personal', 'progress', 'accessibility', 'game', 'syncBase'],
  version: 1,
  stateReconciler: identityStateReconciler,
};

const persistedReducer = persistReducer(persistConfig, rootReducer);

// Definición del Store
export const store = configureStore({
  reducer: persistedReducer,
  middleware: (getDefaultMiddleware) =>
    getDefaultMiddleware({
      serializableCheck: false,
      immutableCheck: false,
    }),
  devTools: import.meta.env.DEV,
});

// Persistor para guardar estado local
export const persistor = persistStore(store);
registerPersistor(persistor);

// Tipos para uso global
export type RootState = AppRootState;
export type AppDispatch = typeof store.dispatch;
