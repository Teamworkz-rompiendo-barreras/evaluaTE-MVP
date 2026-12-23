// src/app/store.ts

import { configureStore, combineReducers } from '@reduxjs/toolkit';
import { persistStore, persistReducer } from 'redux-persist';
import type { PersistConfig } from 'redux-persist';
import storage from 'redux-persist/lib/storage';

import accessibilityReducer from './accessibilitySlice';
import personalReducer, { normalizePersonalState } from '../features/personal/personalSlice';
import type { PersonalState } from '../features/personal/personalSlice';
import progressReducer from '../features/progress/progressSlice';
import gameReducer, { hydrateGameState } from '../features/games/gameSlice';
import { getStoredToken, getTokenInfo } from '../utils/session';
import { registerPersistor } from '../utils/evaluationReset';

// Combina todos los reducers
const rootReducer = combineReducers({
  personal: personalReducer,
  progress: progressReducer,
  accessibility: accessibilityReducer,
  game: gameReducer,
});

// EV-34: al rehidratar, el estado persistido solo entra si
// pertenece al titular del token guardado. Un persist:root
// escrito por otra cuenta (o resucitado por una pestaña con una
// hidratación tardía) se descarta antes de que ninguna
// pantalla lo vea: los slices de la evaluación vuelven a su
// estado inicial y la sincronización trae los datos de la
// cuenta desde el servidor. Sin token se conserva el borrador
// (flujo de «sesión anterior» en dispositivo compartido, sin
// prerrelleno). La accesibilidad no es dato de la evaluación y
// siempre se conserva.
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
  const tokenInfo = getTokenInfo(getStoredToken());
  if (!tokenInfo) return merged as unknown as AppRootState;
  const personal = (inbound['personal'] ?? {}) as Record<string, unknown>;
  const owner = typeof personal['sessionId'] === 'string' ? personal['sessionId'] : '';
  if (!tokenInfo.expired && owner === tokenInfo.sub) return merged as unknown as AppRootState;
  if (!hasPersistedEvaluationData(inbound)) return merged as unknown as AppRootState;
  return {
    ...merged,
    personal: reducedState.personal,
    progress: reducedState.progress,
    game: reducedState.game,
  } as unknown as AppRootState;
}

// Configuración de persistencia
const persistConfig: PersistConfig<AppRootState> = {
  key: 'root',
  storage,
  whitelist: ['personal', 'progress', 'accessibility', 'game'],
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
