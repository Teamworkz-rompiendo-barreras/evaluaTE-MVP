import test from 'node:test';
import assert from 'node:assert/strict';
import { combineReducers, configureStore } from '@reduxjs/toolkit';
import { persistReducer, persistStore } from 'redux-persist';
import personalReducer, { saveContact } from '../features/personal/personalSlice.ts';
import gameReducer, { updateGameProgress } from '../features/games/gameSlice.ts';
import progressReducer, { hydrateProgressState } from '../features/progress/progressSlice.ts';
import { registerPersistor, resetEvaluationState, wipeLocalEvaluation } from './evaluationReset.ts';

// Tienda real con redux-persist sobre un almacenamiento en memoria:
// lo que se prueba es el comportamiento de la persistencia de verdad.
function makeStore() {
  const data = new Map<string, string>();
  const storage = {
    getItem: (key: string) => Promise.resolve(data.get(key) ?? null),
    setItem: (key: string, value: string) => { data.set(key, value); return Promise.resolve(); },
    removeItem: (key: string) => { data.delete(key); return Promise.resolve(); },
  };
  const reducer = persistReducer(
    { key: 'root', storage, timeout: 0 },
    combineReducers({ personal: personalReducer, game: gameReducer, progress: progressReducer }),
  );
  const store = configureStore({
    reducer,
    middleware: (getDefault) => getDefault({ serializableCheck: false, immutableCheck: false }),
  });
  const persistor = persistStore(store);
  const ready = new Promise<void>((resolve) => {
    const check = () => { if (persistor.getState().bootstrapped) { unsubscribe(); resolve(); } };
    const unsubscribe = persistor.subscribe(check);
    check();
  });
  const persistedFirstName = (): string | undefined => {
    const raw = data.get('persist:root');
    if (!raw) return undefined;
    const personal = JSON.parse((JSON.parse(raw) as Record<string, string>)['personal'] ?? '{}') as { firstName?: string };
    return personal.firstName;
  };
  return { store, persistor, data, ready, persistedFirstName };
}

const ANA = { firstName: 'Ana', lastName: 'Prueba', email: 'ana@ejemplo.invalid', whatsapp: '' };

test('resetEvaluationState deja en su inicio datos, actividades y progreso', async () => {
  const { store, persistor, ready } = makeStore();
  await ready;
  store.dispatch(saveContact(ANA));
  store.dispatch(updateGameProgress({ currentGameId: 'decision-making' }));
  store.dispatch(hydrateProgressState({ completedGames: ['decision-making'] }));
  resetEvaluationState(store.dispatch);
  const state = store.getState();
  assert.equal(state.personal.firstName, '');
  assert.equal(state.game.currentGameId, null);
  assert.deepEqual(state.progress.completedGames, []);
  persistor.pause();
});

test('wipeLocalEvaluation borra lo guardado y la persistencia sigue funcionando después', async () => {
  const { store, persistor, data, ready, persistedFirstName } = makeStore();
  await ready;
  registerPersistor(persistor);
  store.dispatch(saveContact(ANA));
  await persistor.flush();
  assert.equal(persistedFirstName(), 'Ana');

  resetEvaluationState(store.dispatch);
  await wipeLocalEvaluation();
  assert.equal(data.has('persist:root'), false, 'no queda nada guardado');

  // Lo que la persona hace después sí se guarda (antes la persistencia
  // se quedaba en pausa hasta recargar la página).
  store.dispatch(saveContact({ ...ANA, firstName: 'Berta' }));
  await persistor.flush();
  assert.equal(persistedFirstName(), 'Berta');
  persistor.pause();
  registerPersistor(null);
});

test('wipeLocalEvaluation reanuda una persistencia que estaba en pausa', async () => {
  const { store, persistor, ready, persistedFirstName } = makeStore();
  await ready;
  registerPersistor(persistor);
  // Así la dejaban el cierre de sesión y el borrado antes del arreglo.
  persistor.pause();
  resetEvaluationState(store.dispatch);
  await wipeLocalEvaluation();
  store.dispatch(saveContact({ ...ANA, firstName: 'Carla' }));
  await persistor.flush();
  assert.equal(persistedFirstName(), 'Carla');
  persistor.pause();
  registerPersistor(null);
});

test('wipeLocalEvaluation sin tienda registrada no falla', async () => {
  registerPersistor(null);
  await wipeLocalEvaluation();
});
