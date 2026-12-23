import test from 'node:test';
import assert from 'node:assert/strict';
import { createAccountSync } from './accountSync.ts';
import type { ServerProgress } from './progressSync.ts';
import {
  personalSlice, saveContact, saveCV, savePreferences, startSession, hydratePersonalState, resetPersonalState,
} from '../features/personal/personalSlice.ts';
import gameReducer, { resetGameState } from '../features/games/gameSlice.ts';
import progressReducer, { hydrateProgressState, resetProgressState } from '../features/progress/progressSlice.ts';

// EV-27: secuencias de aislamiento entre cuentas con los reducers
// reales y un servidor falso por cuenta. Reproduce el agujero de la
// E2E EV-25 (datos de C con sesión de A) y verifica que la barrera
// de hidratación, las guardas estrictas y el sello con coherencia
// lo cierran sin romper la reanudación legacy de la cuenta B.

interface Harness {
  state: {
    personal: ReturnType<typeof personalSlice.getInitialState>;
    game: ReturnType<typeof gameReducer>;
    progress: ReturnType<typeof progressReducer>;
  };
  dispatch: (action: { type: string; payload?: unknown }) => unknown;
  server: Map<string, ServerProgress>;
  puts: Array<{ accountId: string; personal: Record<string, unknown> }>;
  incidents: string[];
  fetchCalls: number;
  sync: ReturnType<typeof createAccountSync>;
  setFetchDelay: (promise: Promise<void> | null) => void;
  /** EV-29: hace que los GET devuelvan null (función en frío). */
  setFetchFails: (fails: boolean) => void;
  /** EV-28: hace fallar los próximos N PUT (servidor no disponible). */
  failNextPuts: (n: number) => void;
  /** Momento del último cambio local sin guardar (null: ninguno). */
  unsavedAt: number | null;
}

function tokenFor(accountId: string): string {
  return `tok-${accountId}`;
}

function accountIdOf(token: string): string {
  // EV-32: un token nuevo de la misma cuenta («tok-acc_b#2») sigue
  // resolviendo a su cuenta; el sufijo distingue el token borrado.
  return token.replace('tok-', '').split('#')[0] ?? '';
}

function emptyServer(): ServerProgress {
  return { progress: null, cv: null, report: null, updated_at: null };
}

function makeHarness(syncTimeoutMs?: number): Harness {
  const state = {
    personal: personalSlice.getInitialState(),
    game: gameReducer(undefined, { type: '@@init' }),
    progress: progressReducer(undefined, { type: '@@init' }),
  } as Harness['state'];
  const dispatch = (action: { type: string; payload?: unknown }) => {
    const slice = action.type.split('/')[0];
    if (slice === 'personal') state.personal = personalSlice.reducer(state.personal, action as never);
    if (slice === 'game') state.game = gameReducer(state.game as never, action as never);
    if (slice === 'progress') state.progress = progressReducer(state.progress, action as never);
    return action;
  };
  const server = new Map<string, ServerProgress>();
  const puts: Harness['puts'] = [];
  const incidents: string[] = [];
  let fetchDelay: Promise<void> | null = null;
  let fetchFails = false;
  let putsToFail = 0;
  const harness: Harness = {
    state,
    dispatch: dispatch as never,
    server,
    puts,
    incidents,
    fetchCalls: 0,
    unsavedAt: null,
    setFetchDelay: (p) => { fetchDelay = p; },
    setFetchFails: (f) => { fetchFails = f; },
    failNextPuts: (n) => { putsToFail = n; },
    sync: createAccountSync({
      fetchProgress: async (token) => {
        harness.fetchCalls += 1;
        if (fetchDelay) await fetchDelay;
        if (fetchFails) return null;
        const data = server.get(accountIdOf(token));
        return data ? structuredClone(data) : emptyServer();
      },
      putProgress: async (token, snapshot) => {
        if (putsToFail > 0) { putsToFail -= 1; return false; }
        const accountId = accountIdOf(token);
        puts.push({
          accountId,
          personal: structuredClone(snapshot.progress.personal) as Record<string, unknown>,
        });
        server.set(accountId, {
          progress: structuredClone(snapshot.progress) as unknown as ServerProgress['progress'],
          cv: structuredClone(snapshot.cv),
          report: structuredClone(snapshot.report),
          updated_at: 'test',
        });
        return true;
      },
      dispatch: dispatch as never,
      getState: () => state as never,
      resetLocalEvaluation: () => {
        dispatch(resetPersonalState());
        dispatch(resetGameState());
        dispatch(resetProgressState());
      },
      // EV-30: adopción del estado local como de la cuenta.
      adoptLocalIdentity: (accountId: string) => {
        const p = state.personal;
        const key = p.email?.trim() ? `email:${p.email.trim().toLowerCase()}` : `whatsapp:${(p.whatsapp ?? '').replace(/[\s-]/g, '')}`;
        dispatch(startSession({ sessionId: accountId, contactKey: key }));
      },
      logIncident: (message) => { incidents.push(message); },
      syncTimeoutMs,
      unsavedLocalSince: () => harness.unsavedAt,
    }),
  };
  return harness;
}

function seedServerAccount(
  h: Harness,
  accountId: string,
  personal: Record<string, unknown>,
  completedGames: string[] = [],
): void {
  h.server.set(accountId, {
    progress: { personal, completedGames },
    cv: null,
    report: null,
    updated_at: 'test',
  });
}

function registerLocal(
  h: Harness,
  accountId: string,
  firstName: string,
  whatsapp: string,
  completedGames: string[] = [],
): void {
  h.dispatch(saveContact({ firstName, lastName: 'E2E', email: '', whatsapp, dataConsent: true }));
  h.dispatch(startSession({ sessionId: accountId, contactKey: `whatsapp:${whatsapp}` }));
  h.dispatch(savePreferences({
    jobPreferences: 'Administración', workMode: 'remoto', availability: 'completa',
    startDate: 'inmediata', willingToRelocate: false, hasDisabilityCert: false,
  }));
  for (const game of completedGames) h.dispatch(hydrateProgressState({ completedGames: [...h.state.progress.completedGames, game] }));
}

function logout(h: Harness): void {
  h.dispatch(resetPersonalState());
  h.dispatch(resetGameState());
  h.dispatch(resetProgressState());
  h.sync.reset();
}

const A = { id: 'acc_a', firstName: 'Prueba Login', whatsapp: '+34600000002', contactKey: 'whatsapp:+34600000002' };
const C = { id: 'acc_c', firstName: 'Prueba Tres', whatsapp: '+34600000004', contactKey: 'whatsapp:+34600000004' };
const B = { id: 'acc_b', firstName: 'Prueba Dos', whatsapp: '+34600000003', contactKey: 'whatsapp:+34600000003' };

test('EV-27 C→logout→login A: A recupera sus datos y ningún PUT lleva datos de C', async () => {
  const h = makeHarness();
  seedServerAccount(h, A.id, {
    sessionId: A.id, contactKey: A.contactKey, firstName: A.firstName, lastName: 'E2E',
    email: '', whatsapp: A.whatsapp, jobPreferences: 'Administración', completed: true,
  }, ['toma-decisiones']);
  // Sesión de C: se registra y sincroniza (sube su snapshot vacío).
  registerLocal(h, C.id, C.firstName, C.whatsapp);
  await h.sync.sync(tokenFor(C.id), C.id, C.contactKey);
  assert.equal(h.state.personal.firstName, C.firstName);
  logout(h);
  // Login de A.
  await h.sync.sync(tokenFor(A.id), A.id, A.contactKey);
  assert.equal(h.state.personal.firstName, A.firstName);
  assert.equal(h.state.personal.sessionId, A.id);
  assert.deepEqual(h.state.progress.completedGames, ['toma-decisiones']);
  // Ningún PUT a la cuenta de A con datos de C; la fila de A intacta.
  for (const put of h.puts.filter((p) => p.accountId === A.id)) {
    assert.equal(put.personal['sessionId'], A.id);
    assert.notEqual(put.personal['firstName'], C.firstName);
  }
  assert.equal(h.server.get(A.id)?.progress?.personal?.['firstName'], A.firstName);
});

test('EV-27 C sin sessionId + GET de A nulo: reinicio y ningún PUT (S4)', async () => {
  const h = makeHarness();
  // Estado local de C con sessionId ausente (el agujero S4).
  h.dispatch(hydratePersonalState({
    firstName: C.firstName, lastName: 'E2E', email: '', whatsapp: C.whatsapp,
    contactKey: C.contactKey, jobPreferences: 'Administración',
  } as never));
  assert.equal(h.state.personal.sessionId, undefined);
  // La cuenta de A no tiene progreso en el servidor.
  await h.sync.sync(tokenFor(A.id), A.id, A.contactKey);
  assert.equal(h.puts.length, 0, 'ningún PUT debe salir');
  assert.equal(h.state.personal.firstName, '', 'el estado ajeno se reinicia');
  assert.equal(h.server.get(A.id), undefined, 'la fila de A queda intacta');
});

test('EV-27 C sin sessionId + GET de A con snapshot: manda el servidor', async () => {
  const h = makeHarness();
  seedServerAccount(h, A.id, {
    sessionId: A.id, contactKey: A.contactKey, firstName: A.firstName, lastName: 'E2E',
    email: '', whatsapp: A.whatsapp, jobPreferences: 'Administración', completed: true,
  }, ['toma-decisiones']);
  h.dispatch(hydratePersonalState({
    firstName: C.firstName, lastName: 'E2E', email: '', whatsapp: C.whatsapp,
    contactKey: C.contactKey, jobPreferences: 'Administración',
  } as never));
  await h.sync.sync(tokenFor(A.id), A.id, A.contactKey);
  assert.equal(h.state.personal.firstName, A.firstName);
  assert.deepEqual(h.state.progress.completedGames, ['toma-decisiones']);
  assert.equal(h.puts.length, 0);
});

test('EV-27 A→logout→login C: simétrico, sin mezcla en ningún sentido', async () => {
  const h = makeHarness();
  seedServerAccount(h, C.id, {
    sessionId: C.id, contactKey: C.contactKey, firstName: C.firstName, lastName: 'E2E',
    email: '', whatsapp: C.whatsapp, jobPreferences: 'Administración', completed: true,
  });
  registerLocal(h, A.id, A.firstName, A.whatsapp, ['toma-decisiones']);
  await h.sync.sync(tokenFor(A.id), A.id, A.contactKey);
  logout(h);
  await h.sync.sync(tokenFor(C.id), C.id, C.contactKey);
  assert.equal(h.state.personal.firstName, C.firstName);
  assert.deepEqual(h.state.progress.completedGames, []);
  for (const put of h.puts.filter((p) => p.accountId === C.id)) {
    assert.equal(put.personal['sessionId'], C.id);
    assert.notEqual(put.personal['firstName'], A.firstName);
  }
  assert.equal(h.server.get(C.id)?.progress?.personal?.['firstName'], C.firstName);
});

test('EV-27 debounce antes de hidratar no sube nada (S6)', async () => {
  const h = makeHarness();
  seedServerAccount(h, A.id, {
    sessionId: A.id, contactKey: A.contactKey, firstName: A.firstName, lastName: 'E2E',
    email: '', whatsapp: A.whatsapp, jobPreferences: 'Administración', completed: true,
  }, ['toma-decisiones']);
  // Estado local de C sin sessionId y GET lento (función en frío).
  h.dispatch(hydratePersonalState({
    firstName: C.firstName, lastName: 'E2E', email: '', whatsapp: C.whatsapp,
    contactKey: C.contactKey, jobPreferences: 'Administración',
  } as never));
  let releaseFetch: () => void = () => {};
  h.setFetchDelay(new Promise<void>((resolve) => { releaseFetch = resolve; }));
  const syncing = h.sync.sync(tokenFor(A.id), A.id, A.contactKey);
  const outcome = await h.sync.uploadIfAllowed(tokenFor(A.id), A.id);
  assert.equal(outcome, 'blocked-barrier');
  assert.equal(h.puts.length, 0, 'ningún PUT antes de completar la hidratación');
  releaseFetch();
  await syncing;
  assert.equal(h.state.personal.firstName, A.firstName);
  assert.deepEqual(h.state.progress.completedGames, ['toma-decisiones']);
  assert.equal(h.puts.length, 0);
});

test('EV-27 snapshot ajeno del servidor no se sella: reinicio e incidente', async () => {
  const h = makeHarness();
  // La fila de A contiene (por la sobrescritura anterior a EV-27)
  // el snapshot de C.
  seedServerAccount(h, A.id, {
    sessionId: C.id, contactKey: C.contactKey, firstName: C.firstName, lastName: 'E2E',
    email: '', whatsapp: C.whatsapp, jobPreferences: 'Administración', completed: true,
  });
  await h.sync.sync(tokenFor(A.id), A.id, A.contactKey);
  assert.equal(h.incidents.length, 1);
  assert.equal(h.state.personal.firstName, '', 'los datos ajenos no se aplican');
  assert.equal(h.state.personal.sessionId, undefined);
  assert.equal(h.puts.length, 0, 'no se re-sube ni se cementa');
  assert.equal(h.sync.isHydratedFor(A.id), true);
  // EV-28: la cuenta queda en recuperación hasta completar su registro.
  assert.equal(h.sync.isRecoveryFor(A.id), true);
});

test('EV-27 snapshot legacy de la misma cuenta (caso B) se normaliza y completa', async () => {
  const h = makeHarness();
  // B: sessionId heredado de sesión temporal, contactKey propio,
  // flag completed a false pese a tener nombre y preferencias.
  seedServerAccount(h, B.id, {
    sessionId: 'usr_temporal_123', contactKey: B.contactKey, firstName: 'Prueba', lastName: 'Dos',
    email: '', whatsapp: B.whatsapp, jobPreferences: 'Administración', completed: false,
  }, ['toma-decisiones']);
  await h.sync.sync(tokenFor(B.id), B.id, B.contactKey);
  assert.equal(h.incidents.length, 0);
  assert.equal(h.state.personal.sessionId, B.id);
  assert.equal(h.state.personal.firstName, 'Prueba');
  assert.equal(h.state.personal.completed, true, 'completed recalculado: sin bucle');
  assert.deepEqual(h.state.progress.completedGames, ['toma-decisiones']);
  // Un cambio posterior sube con la identidad propia.
  h.dispatch(hydrateProgressState({ completedGames: [...h.state.progress.completedGames, 'pensamiento-analitico'] }));
  const outcome = await h.sync.uploadIfAllowed(tokenFor(B.id), B.id);
  assert.equal(outcome, 'uploaded');
  assert.equal(h.puts[h.puts.length - 1]?.personal['sessionId'], B.id);
});

test('EV-27 snapshot legacy con sessionId de otra cuenta pero contacto propio se normaliza', async () => {
  const h = makeHarness();
  seedServerAccount(h, B.id, {
    sessionId: A.id, contactKey: B.contactKey, firstName: 'Prueba', lastName: 'Dos',
    email: '', whatsapp: B.whatsapp, jobPreferences: 'Administración', completed: false,
  });
  await h.sync.sync(tokenFor(B.id), B.id, B.contactKey);
  assert.equal(h.incidents.length, 0);
  assert.equal(h.state.personal.sessionId, B.id);
  assert.equal(h.state.personal.completed, true);
});

test('EV-27 dos sincronizaciones concurrentes por token hacen un solo GET', async () => {
  const h = makeHarness();
  seedServerAccount(h, A.id, {
    sessionId: A.id, contactKey: A.contactKey, firstName: A.firstName, lastName: 'E2E',
    email: '', whatsapp: A.whatsapp, jobPreferences: 'Administración', completed: true,
  });
  await Promise.all([
    h.sync.sync(tokenFor(A.id), A.id, A.contactKey),
    h.sync.sync(tokenFor(A.id), A.id, A.contactKey),
  ]);
  assert.equal(h.fetchCalls, 1);
  assert.equal(h.state.personal.firstName, A.firstName);
});

test('EV-27 primera sincronización con sesión propia sí sube (registro)', async () => {
  const h = makeHarness();
  registerLocal(h, C.id, C.firstName, C.whatsapp);
  await h.sync.sync(tokenFor(C.id), C.id, C.contactKey);
  assert.equal(h.puts.length, 1);
  assert.equal(h.puts[0]?.personal['sessionId'], C.id);
  assert.equal(h.server.get(C.id)?.progress?.personal?.['firstName'], C.firstName);
});

test('EV-27 tras hidratar, datos sin sessionId no suben: reinicio', async () => {
  const h = makeHarness();
  seedServerAccount(h, A.id, {
    sessionId: A.id, contactKey: A.contactKey, firstName: A.firstName, lastName: 'E2E',
    email: '', whatsapp: A.whatsapp, jobPreferences: 'Administración', completed: true,
  }, ['toma-decisiones']);
  await h.sync.sync(tokenFor(A.id), A.id, A.contactKey);
  // Corrupción posterior: estado ajeno sin sessionId en memoria.
  h.dispatch(hydratePersonalState({
    firstName: C.firstName, lastName: 'E2E', email: '', whatsapp: C.whatsapp,
    contactKey: C.contactKey, jobPreferences: 'Administración',
  } as never));
  const outcome = await h.sync.uploadIfAllowed(tokenFor(A.id), A.id);
  assert.equal(outcome, 'blocked-identity');
  assert.equal(h.puts.length, 0);
  assert.equal(h.state.personal.firstName, '', 'el estado ajeno se reinicia');
  assert.equal(h.server.get(A.id)?.progress?.personal?.['firstName'], A.firstName);
});

// EV-28: recuperación de una cuenta cuyo snapshot del servidor es
// ajeno (fila de A con el snapshot de C, contaminación anterior a
// EV-27). En la E2E, completar el paso 1 rebotaba al paso 1 vacío
// porque la sincronización posterior volvía a detectar el
// snapshot ajeno y reiniciaba el contacto recién guardado.

function seedForeignSnapshotForA(h: Harness): void {
  seedServerAccount(h, A.id, {
    sessionId: C.id, contactKey: C.contactKey, firstName: C.firstName, lastName: 'E2E',
    email: '', whatsapp: C.whatsapp, jobPreferences: 'Administración', completed: true,
  });
}

function submitStep1(h: Harness, accountId: string, firstName: string, whatsapp: string): void {
  h.dispatch(saveContact({ firstName, lastName: 'E2E', email: '', whatsapp, dataConsent: true }));
  h.dispatch(startSession({ sessionId: accountId, contactKey: `whatsapp:${whatsapp}` }));
}

test('EV-28 snapshot ajeno → paso 1 → la sync sustituye el servidor sin reiniciar', async () => {
  const h = makeHarness();
  seedForeignSnapshotForA(h);
  // Login: snapshot ajeno detectado, estado local reiniciado.
  await h.sync.sync(tokenFor(A.id), A.id, A.contactKey);
  assert.equal(h.sync.isRecoveryFor(A.id), true);
  assert.equal(h.state.personal.firstName, '');
  // Paso 1 con sesión propia (el PUT awaited de la página falló
  // en la E2E; aquí la recuperación no depende de él).
  submitStep1(h, A.id, A.firstName, A.whatsapp);
  // Sincronización tras guardar el token nuevo: el servidor aún
  // devuelve el snapshot ajeno, pero el estado local propio lo
  // sustituye en vez de reiniciarse.
  await h.sync.sync(tokenFor(A.id), A.id, A.contactKey);
  assert.equal(h.state.personal.firstName, A.firstName, 'el contacto recién guardado no se pierde');
  assert.equal(h.state.personal.sessionId, A.id);
  assert.equal(h.server.get(A.id)?.progress?.personal?.['firstName'], A.firstName, 'el servidor ya guarda el snapshot propio');
  assert.equal(h.server.get(A.id)?.progress?.personal?.['sessionId'], A.id);
  assert.equal(h.sync.isRecoveryFor(A.id), false, 'recuperación completada');
  // Paso 2: completar preferencias no rebota; el registro queda
  // completo y la subida posterior es normal.
  h.dispatch(savePreferences({
    jobPreferences: 'Administración', workMode: 'remoto', availability: 'completa',
    startDate: 'inmediata', willingToRelocate: false, hasDisabilityCert: false,
  }));
  assert.equal(h.state.personal.completed, true);
  const outcome = await h.sync.uploadIfAllowed(tokenFor(A.id), A.id);
  assert.equal(outcome, 'uploaded');
  assert.equal(h.state.personal.firstName, A.firstName);
});

test('EV-28 si el PUT de recuperación falla, el estado propio se conserva y se reintenta', async () => {
  const h = makeHarness();
  seedForeignSnapshotForA(h);
  await h.sync.sync(tokenFor(A.id), A.id, A.contactKey);
  submitStep1(h, A.id, A.firstName, A.whatsapp);
  // La sustitución en la sync falla (servidor no disponible).
  h.failNextPuts(1);
  await h.sync.sync(tokenFor(A.id), A.id, A.contactKey);
  assert.equal(h.state.personal.firstName, A.firstName, 'sin reinicio: el contacto se conserva');
  assert.equal(h.sync.isRecoveryFor(A.id), true, 'la recuperación sigue pendiente');
  assert.equal(h.server.get(A.id)?.progress?.personal?.['firstName'], C.firstName, 'el servidor aún no se sustituyó');
  // La subida con debounce reintenta y completa la recuperación.
  const outcome = await h.sync.uploadIfAllowed(tokenFor(A.id), A.id);
  assert.equal(outcome, 'uploaded');
  assert.equal(h.server.get(A.id)?.progress?.personal?.['firstName'], A.firstName);
  assert.equal(h.sync.isRecoveryFor(A.id), false);
  // Y una sincronización posterior ya hidrata el snapshot propio.
  await h.sync.sync(tokenFor(A.id), A.id, A.contactKey);
  assert.equal(h.state.personal.firstName, A.firstName);
  assert.equal(h.sync.isRecoveryFor(A.id), false);
});

test('EV-28 tras el reinicio por ajeno, el debounce sube el paso 1 y limpia la recuperación', async () => {
  const h = makeHarness();
  seedForeignSnapshotForA(h);
  await h.sync.sync(tokenFor(A.id), A.id, A.contactKey);
  assert.equal(h.sync.isRecoveryFor(A.id), true);
  // Sin pasar por otra sincronización: paso 1 + subida con debounce.
  submitStep1(h, A.id, A.firstName, A.whatsapp);
  const outcome = await h.sync.uploadIfAllowed(tokenFor(A.id), A.id);
  assert.equal(outcome, 'uploaded');
  assert.equal(h.server.get(A.id)?.progress?.personal?.['firstName'], A.firstName);
  assert.equal(h.sync.isRecoveryFor(A.id), false);
  // Ningún PUT llevó datos de C a la cuenta de A.
  for (const put of h.puts.filter((p) => p.accountId === A.id)) {
    assert.equal(put.personal['sessionId'], A.id);
    assert.notEqual(put.personal['firstName'], C.firstName);
  }
});

test('EV-28 en recuperación, un estado local ajeno nunca sustituye al servidor', async () => {
  const h = makeHarness();
  seedForeignSnapshotForA(h);
  await h.sync.sync(tokenFor(A.id), A.id, A.contactKey);
  // Estado local de C (otra identidad) presente en el dispositivo.
  h.dispatch(hydratePersonalState({
    firstName: C.firstName, lastName: 'E2E', email: '', whatsapp: C.whatsapp,
    contactKey: C.contactKey, jobPreferences: 'Administración',
  } as never));
  await h.sync.sync(tokenFor(A.id), A.id, A.contactKey);
  assert.equal(h.puts.length, 0, 'ningún PUT con datos ajenos');
  assert.equal(h.state.personal.firstName, '', 'el estado ajeno se reinicia');
  assert.equal(h.sync.isRecoveryFor(A.id), true, 'la recuperación sigue pendiente del paso 1 propio');
});

// EV-29: el estado de una cuenta no sobrevive a su cierre de
// sesión ni se ve bajo la sesión siguiente (E2E 2026-12-21: con
// sesión de C, Datos Personales mostró los datos de A tras
// recargar; una hidratación tardía de otra pestaña reescribió
// persist:root tras el purge del logout).

test('EV-29 reset invalida la sincronización en vuelo: su GET tardío no hidrata ni persiste', async () => {
  const h = makeHarness();
  seedServerAccount(h, A.id, {
    sessionId: A.id, contactKey: A.contactKey, firstName: A.firstName, lastName: 'E2E',
    email: '', whatsapp: A.whatsapp, jobPreferences: 'Administración', completed: true,
  });
  let releaseFetch: () => void = () => {};
  h.setFetchDelay(new Promise<void>((resolve) => { releaseFetch = resolve; }));
  const syncing = h.sync.sync(tokenFor(A.id), A.id, A.contactKey);
  // Logout mientras el GET sigue en vuelo (la otra pestaña de la E2E).
  logout(h);
  releaseFetch();
  await syncing;
  assert.equal(h.state.personal.firstName, '', 'la hidratación tardía no resucita la cuenta cerrada');
  assert.equal(h.state.personal.sessionId, undefined);
  assert.equal(h.puts.length, 0);
});

test('EV-29 dropForeignLocalState descarta el estado de A antes de sincronizar C', async () => {
  const h = makeHarness();
  seedServerAccount(h, C.id, {
    sessionId: C.id, contactKey: C.contactKey, firstName: C.firstName, lastName: 'E2E',
    email: '', whatsapp: C.whatsapp, jobPreferences: 'Administración', completed: true,
  });
  // Estado de A rehidratado de persist:root (supervivió al logout).
  registerLocal(h, A.id, A.firstName, A.whatsapp);
  const dropped = h.sync.dropForeignLocalState(C.id, C.contactKey);
  assert.equal(dropped, true);
  assert.equal(h.state.personal.firstName, '', 'ningún dato de A queda visible bajo la sesión de C');
  await h.sync.sync(tokenFor(C.id), C.id, C.contactKey);
  assert.equal(h.state.personal.firstName, C.firstName);
  assert.equal(h.puts.length, 0, 'ningún PUT con datos de A');
  assert.equal(h.server.get(C.id)?.progress?.personal?.['firstName'], C.firstName, 'la fila de C intacta');
});

test('EV-29 dropForeignLocalState conserva el estado propio de la cuenta', () => {
  const h = makeHarness();
  registerLocal(h, C.id, C.firstName, C.whatsapp);
  assert.equal(h.sync.dropForeignLocalState(C.id, C.contactKey), false);
  assert.equal(h.state.personal.firstName, C.firstName);
});

test('EV-29 GET sin resolver deja la sincronización pendiente y el reintento hidrata C', async () => {
  const h = makeHarness();
  seedServerAccount(h, C.id, {
    sessionId: C.id, contactKey: C.contactKey, firstName: C.firstName, lastName: 'E2E',
    email: '', whatsapp: C.whatsapp, jobPreferences: 'Administración', completed: true,
  });
  registerLocal(h, A.id, A.firstName, A.whatsapp);
  h.sync.dropForeignLocalState(C.id, C.contactKey);
  // GET fallido (función en frío): pendiente, sin datos de A.
  h.setFetchFails(true);
  await h.sync.sync(tokenFor(C.id), C.id, C.contactKey);
  assert.equal(h.sync.isHydratedFor(C.id), false, 'sin GET resuelto la sincronización sigue pendiente');
  assert.equal(h.state.personal.firstName, '', 'ningún dato de A visible mientras sincroniza');
  assert.equal(h.puts.length, 0);
  // Reintento con el servicio ya respondiendo: hidrata C.
  h.setFetchFails(false);
  await h.sync.sync(tokenFor(C.id), C.id, C.contactKey);
  assert.equal(h.sync.isHydratedFor(C.id), true);
  assert.equal(h.state.personal.firstName, C.firstName);
});

test('EV-29 sessionId propio sellado sobre campos de otra cuenta no sube: reinicio', async () => {
  const h = makeHarness();
  seedServerAccount(h, C.id, {
    sessionId: C.id, contactKey: C.contactKey, firstName: C.firstName, lastName: 'E2E',
    email: '', whatsapp: C.whatsapp, jobPreferences: 'Administración', completed: true,
  });
  await h.sync.sync(tokenFor(C.id), C.id, C.contactKey);
  // Estado local con sessionId de C pero campos de A.
  h.dispatch(hydratePersonalState({
    sessionId: C.id, contactKey: A.contactKey, firstName: A.firstName, lastName: 'E2E',
    email: '', whatsapp: A.whatsapp, jobPreferences: 'Administración',
  } as never));
  const outcome = await h.sync.uploadIfAllowed(tokenFor(C.id), C.id);
  assert.equal(outcome, 'blocked-identity');
  assert.equal(h.puts.length, 0, 'ningún PUT lleva campos de A a la fila de C');
  assert.equal(h.state.personal.firstName, '', 'el estado incoherente se reinicia');
  assert.equal(h.server.get(C.id)?.progress?.personal?.['firstName'], C.firstName, 'la fila de C intacta');
});

test('EV-29 secuencia A→logout→C con GET fallido: pendiente sin datos de A y reintento limpio', async () => {
  const h = makeHarness();
  seedServerAccount(h, C.id, {
    sessionId: C.id, contactKey: C.contactKey, firstName: C.firstName, lastName: 'E2E',
    email: '', whatsapp: C.whatsapp, jobPreferences: 'Administración', completed: true,
  });
  registerLocal(h, A.id, A.firstName, A.whatsapp);
  logout(h);
  // El estado de A sobrevive en persist y se rehidrata al arrancar.
  registerLocal(h, A.id, A.firstName, A.whatsapp);
  h.sync.dropForeignLocalState(C.id, C.contactKey);
  assert.equal(h.state.personal.firstName, '');
  assert.equal(h.sync.isHydratedFor(C.id), false, 'pendiente hasta que la sincronización complete');
  await h.sync.sync(tokenFor(C.id), C.id, C.contactKey);
  assert.equal(h.sync.isHydratedFor(C.id), true);
  assert.equal(h.state.personal.firstName, C.firstName);
  assert.equal(h.state.personal.whatsapp, C.whatsapp);
  assert.equal(h.puts.length, 0);
});

// EV-30: la recuperación de una cuenta con correo Y WhatsApp
// entraba en bucle: la coherencia de EV-29 comparaba la clave
// única de contacto (email:… según /me, porque contactKeyFor
// prefiere el correo) con la del paso 1 enviado solo por
// WhatsApp (whatsapp:…), descartaba el estado propio antes de
// sincronizar y la sustitución EV-28 nunca ocurría: el paso 1
// volvía vacío con el aviso de recuperación, sin error.

const C_DUAL = {
  id: C.id, firstName: C.firstName, email: 'prueba-tres@ejemplo.invalid', whatsapp: C.whatsapp,
  contactKey: 'email:prueba-tres@ejemplo.invalid',
  contacts: { email: 'prueba-tres@ejemplo.invalid', whatsapp: C.whatsapp },
};

function seedForeignSnapshotForCDual(h: Harness): void {
  seedServerAccount(h, C.id, {
    sessionId: A.id, contactKey: A.contactKey, firstName: A.firstName, lastName: 'E2E',
    email: '', whatsapp: A.whatsapp, jobPreferences: 'Administración', completed: true,
  });
}

test('EV-30 recuperación cuenta dual: paso 1 por WhatsApp sustituye sin bucle y reentra limpia', async () => {
  const h = makeHarness();
  seedForeignSnapshotForCDual(h);
  // Login de C: snapshot ajeno detectado, recuperación, sin datos de A.
  await h.sync.sync(tokenFor(C.id), C.id, C_DUAL.contactKey, C_DUAL.contacts);
  assert.equal(h.sync.isRecoveryFor(C.id), true);
  assert.equal(h.state.personal.firstName, '');
  // Paso 1 solo con WhatsApp (el correo queda vacío en el formulario).
  submitStep1(h, C.id, C.firstName, C.whatsapp);
  // storeToken → syncFromServer: el descarte previo ya no pierde el paso 1.
  const dropped = h.sync.dropForeignLocalState(C.id, C_DUAL.contactKey, C_DUAL.contacts);
  assert.equal(dropped, false, 'el paso 1 propio no se descarta');
  assert.equal(h.state.personal.firstName, C.firstName);
  await h.sync.sync(tokenFor(C.id), C.id, C_DUAL.contactKey, C_DUAL.contacts);
  assert.equal(h.state.personal.firstName, C.firstName, 'sin reinicio: el contacto se conserva');
  assert.equal(h.server.get(C.id)?.progress?.personal?.['firstName'], C.firstName, 'el servidor ya guarda el snapshot propio');
  assert.equal(h.sync.isRecoveryFor(C.id), false, 'recuperación completada');
  // Paso 2 y subida normal sin bloqueo de identidad.
  h.dispatch(savePreferences({
    jobPreferences: 'Administración', workMode: 'remoto', availability: 'completa',
    startDate: 'inmediata', willingToRelocate: false, hasDisabilityCert: false,
  }));
  assert.equal(h.state.personal.completed, true);
  assert.equal(await h.sync.uploadIfAllowed(tokenFor(C.id), C.id), 'uploaded');
  // Reentrada limpia: hidrata su snapshot sin aviso de recuperación.
  logout(h);
  await h.sync.sync(tokenFor(C.id), C.id, C_DUAL.contactKey, C_DUAL.contacts);
  assert.equal(h.state.personal.firstName, C.firstName);
  assert.equal(h.state.personal.whatsapp, C.whatsapp);
  assert.equal(h.sync.isRecoveryFor(C.id), false);
});

test('EV-30 si el PUT de sustitución falla, el estado se conserva y el reintento completa', async () => {
  const h = makeHarness();
  seedForeignSnapshotForCDual(h);
  await h.sync.sync(tokenFor(C.id), C.id, C_DUAL.contactKey, C_DUAL.contacts);
  submitStep1(h, C.id, C.firstName, C.whatsapp);
  h.failNextPuts(1);
  await h.sync.sync(tokenFor(C.id), C.id, C_DUAL.contactKey, C_DUAL.contacts);
  assert.equal(h.state.personal.firstName, C.firstName, 'sin reinicio: lo escrito se conserva');
  assert.equal(h.sync.isRecoveryFor(C.id), true, 'la recuperación sigue pendiente (la página muestra el error)');
  assert.equal(h.server.get(C.id)?.progress?.personal?.['firstName'], A.firstName, 'el servidor aún no se sustituyó');
  // Reintento (debounce o reenvío del paso 1): sustituye y limpia.
  assert.equal(await h.sync.uploadIfAllowed(tokenFor(C.id), C.id), 'uploaded');
  assert.equal(h.server.get(C.id)?.progress?.personal?.['firstName'], C.firstName);
  assert.equal(h.sync.isRecoveryFor(C.id), false);
});

test('EV-30 en recuperación, estado con contacto que contradice la cuenta se descarta sin PUT', async () => {
  const h = makeHarness();
  seedForeignSnapshotForCDual(h);
  await h.sync.sync(tokenFor(C.id), C.id, C_DUAL.contactKey, C_DUAL.contacts);
  // Estado local de A (WhatsApp de A contradice el de C).
  registerLocal(h, A.id, A.firstName, A.whatsapp);
  const dropped = h.sync.dropForeignLocalState(C.id, C_DUAL.contactKey, C_DUAL.contacts);
  assert.equal(dropped, true, 'el estado de otra persona se descarta');
  await h.sync.sync(tokenFor(C.id), C.id, C_DUAL.contactKey, C_DUAL.contacts);
  assert.equal(h.puts.length, 0, 'ningún PUT con datos ajenos');
  assert.equal(h.state.personal.firstName, '');
  assert.equal(h.sync.isRecoveryFor(C.id), true, 'la recuperación sigue pendiente del paso 1 propio');
});

test('EV-30 adopción: paso 1 con sessionId temporal y contacto de la cuenta sustituye', async () => {
  const h = makeHarness();
  seedForeignSnapshotForCDual(h);
  await h.sync.sync(tokenFor(C.id), C.id, C_DUAL.contactKey, C_DUAL.contacts);
  // Paso 1 guardado con sessionId temporal (aún no adoptado).
  h.dispatch(saveContact({ firstName: C.firstName, lastName: 'E2E', email: '', whatsapp: C.whatsapp, dataConsent: true }));
  h.dispatch(startSession({ sessionId: 'ses-temporal', contactKey: C.contactKey }));
  assert.equal(h.sync.dropForeignLocalState(C.id, C_DUAL.contactKey, C_DUAL.contacts), false, 'no se descarta: el contacto es de la cuenta');
  await h.sync.sync(tokenFor(C.id), C.id, C_DUAL.contactKey, C_DUAL.contacts);
  assert.equal(h.state.personal.sessionId, C.id, 'adoptado como de la cuenta');
  assert.equal(h.state.personal.firstName, C.firstName);
  assert.equal(h.server.get(C.id)?.progress?.personal?.['sessionId'], C.id, 'el PUT lleva el sessionId de la cuenta');
  assert.equal(h.sync.isRecoveryFor(C.id), false);
});

test('EV-30 secuencia B→C: B limpio y C dual recupera sin ver datos de B', async () => {
  const h = makeHarness();
  seedServerAccount(h, B.id, {
    sessionId: B.id, contactKey: B.contactKey, firstName: B.firstName, lastName: 'E2E',
    email: '', whatsapp: B.whatsapp, jobPreferences: 'Administración', completed: true,
  });
  seedForeignSnapshotForCDual(h);
  // B entra y completa sin bucle.
  await h.sync.sync(tokenFor(B.id), B.id, B.contactKey, { email: '', whatsapp: B.whatsapp });
  assert.equal(h.state.personal.firstName, B.firstName);
  logout(h);
  // C entra: recuperación sin datos de B ni de A; paso 1 y sustitución.
  await h.sync.sync(tokenFor(C.id), C.id, C_DUAL.contactKey, C_DUAL.contacts);
  assert.equal(h.state.personal.firstName, '');
  assert.equal(h.sync.isRecoveryFor(C.id), true);
  submitStep1(h, C.id, C.firstName, C.whatsapp);
  await h.sync.sync(tokenFor(C.id), C.id, C_DUAL.contactKey, C_DUAL.contacts);
  assert.equal(h.state.personal.firstName, C.firstName);
  assert.equal(h.state.personal.whatsapp, C.whatsapp);
  assert.equal(h.sync.isRecoveryFor(C.id), false);
  for (const put of h.puts.filter((p) => p.accountId === C.id)) {
    assert.equal(put.personal['sessionId'], C.id);
    assert.notEqual(put.personal['firstName'], B.firstName);
    assert.notEqual(put.personal['firstName'], A.firstName);
  }
});

// EV-32: tras borrar sus datos, B reentró en falsa recuperación y
// su paso 1 entró en bucle. El borrado no invalidaba la
// sincronización (un PUT tardío podía recrear el snapshot) y un
// snapshot sin identidad —o legacy con el contacto solo en
// contactKey— se clasificaba ajeno.

const B_CONTACTS = { email: '', whatsapp: B.whatsapp };

function deleteOwnData(h: Harness): void {
  // Réplica del borrado EV-32: DELETE en el servidor, token
  // invalidado y limpieza local completa.
  h.server.delete(B.id);
  h.sync.invalidateToken(tokenFor(B.id));
  h.dispatch(resetPersonalState());
  h.dispatch(resetGameState());
  h.dispatch(resetProgressState());
  h.sync.reset();
}

test('EV-32 borrado → reentrada limpia sin recuperación y paso 1 sin bucle', async () => {
  const h = makeHarness();
  seedServerAccount(h, B.id, {
    sessionId: B.id, contactKey: B.contactKey, firstName: B.firstName, lastName: 'E2E',
    email: '', whatsapp: B.whatsapp, jobPreferences: 'Administración', completed: true,
  }, ['toma-decisiones']);
  await h.sync.sync(tokenFor(B.id), B.id, B.contactKey, B_CONTACTS);
  assert.equal(h.state.personal.firstName, B.firstName);
  deleteOwnData(h);
  // Reentrada con token nuevo: sin snapshot, sin aviso de recuperación.
  const newToken = `${tokenFor(B.id)}#2`;
  await h.sync.sync(newToken, B.id, B.contactKey, B_CONTACTS);
  assert.equal(h.sync.isRecoveryFor(B.id), false, 'renace limpia, sin falsa recuperación');
  assert.equal(h.state.personal.firstName, '');
  assert.deepEqual(h.state.progress.completedGames, [], 'panel vacío');
  // Paso 1: se guarda y la sincronización no lo descarta.
  submitStep1(h, B.id, B.firstName, B.whatsapp);
  assert.equal(h.sync.dropForeignLocalState(B.id, B.contactKey, B_CONTACTS), false);
  await h.sync.sync(newToken, B.id, B.contactKey, B_CONTACTS);
  assert.equal(h.state.personal.firstName, B.firstName, 'el paso 1 no se vacía');
  assert.equal(h.server.get(B.id)?.progress?.personal?.['firstName'], B.firstName);
  assert.equal(h.sync.isRecoveryFor(B.id), false);
});

test('EV-32 un PUT tardío con el token borrado no recrea el snapshot', async () => {
  const h = makeHarness();
  seedServerAccount(h, B.id, {
    sessionId: B.id, contactKey: B.contactKey, firstName: B.firstName, lastName: 'E2E',
    email: '', whatsapp: B.whatsapp, jobPreferences: 'Administración', completed: true,
  });
  await h.sync.sync(tokenFor(B.id), B.id, B.contactKey, B_CONTACTS);
  deleteOwnData(h);
  // Debounce ya programado con el token borrado: bloqueado.
  const outcome = await h.sync.uploadIfAllowed(tokenFor(B.id), B.id);
  assert.equal(outcome, 'blocked-deleted');
  assert.equal(h.server.has(B.id), false, 'la fila borrada no se recrea');
  // Y una sincronización con ese token tampoco resucita nada.
  const fetches = h.fetchCalls;
  await h.sync.sync(tokenFor(B.id), B.id, B.contactKey, B_CONTACTS);
  assert.equal(h.fetchCalls, fetches, 'sin GET con el token borrado');
  assert.equal(h.state.personal.firstName, '');
});

test('EV-32 snapshot fantasma sin identidad es inicio limpio, no recuperación', async () => {
  const h = makeHarness();
  // Estado reiniciado recreado por un PUT tardío: sin persona ni
  // contacto (ni siquiera contactKey), con un juego fantasma.
  seedServerAccount(h, B.id, {
    sessionId: B.id, firstName: '', lastName: '',
    email: '', whatsapp: '', completed: false,
  }, ['toma-decisiones']);
  await h.sync.sync(tokenFor(B.id), B.id, B.contactKey, B_CONTACTS);
  assert.equal(h.sync.isRecoveryFor(B.id), false, 'sin identidad no hay recuperación');
  assert.deepEqual(h.state.progress.completedGames, [], 'el juego fantasma no se hidrata');
  submitStep1(h, B.id, B.firstName, B.whatsapp);
  await h.sync.sync(tokenFor(B.id), B.id, B.contactKey, B_CONTACTS);
  assert.equal(h.state.personal.firstName, B.firstName);
  assert.equal(h.sync.isRecoveryFor(B.id), false);
});

test('EV-32 snapshot legacy con contacto solo en contactKey no es ajeno', async () => {
  const h = makeHarness();
  seedServerAccount(h, B.id, {
    sessionId: A.id, contactKey: B.contactKey, firstName: 'Prueba Dos', lastName: 'E2E',
    email: '', whatsapp: '', jobPreferences: 'Administración', completed: true,
  });
  await h.sync.sync(tokenFor(B.id), B.id, B.contactKey, B_CONTACTS);
  assert.equal(h.sync.isRecoveryFor(B.id), false, 'contactKey propio = legacy propio');
  assert.equal(h.state.personal.firstName, B.firstName);
  assert.equal(h.state.personal.sessionId, B.id, 'identidad normalizada a la cuenta');
});

test('EV-32 la recuperación con snapshot ajeno con datos sigue sustituyendo (caso C)', async () => {
  const h = makeHarness();
  seedForeignSnapshotForCDual(h);
  await h.sync.sync(tokenFor(C.id), C.id, C_DUAL.contactKey, C_DUAL.contacts);
  assert.equal(h.sync.isRecoveryFor(C.id), true, 'snapshot con datos de otra persona: recuperación');
  submitStep1(h, C.id, C.firstName, C.whatsapp);
  await h.sync.sync(tokenFor(C.id), C.id, C_DUAL.contactKey, C_DUAL.contacts);
  assert.equal(h.state.personal.firstName, C.firstName);
  assert.equal(h.sync.isRecoveryFor(C.id), false);
});

// EV-33 (recuperación de A en bucle silencioso, E2E 2026-12-21):
// con el snapshot de C (doble canal) en la fila de A
// (solo WhatsApp), el paso 1 propio volvía en blanco sin error.

const A_CONTACTS = { email: '', whatsapp: A.whatsapp };

test('EV-33 recuperación de A: snapshot de C doble canal en su fila se sustituye', async () => {
  const h = makeHarness();
  seedServerAccount(h, A.id, {
    sessionId: C.id, contactKey: 'email:prueba-tres@ejemplo.invalid',
    firstName: C.firstName, lastName: 'E2E',
    email: 'prueba-tres@ejemplo.invalid', whatsapp: C.whatsapp,
    jobPreferences: 'Administración', completed: true,
  });
  await h.sync.sync(tokenFor(A.id), A.id, A.contactKey, A_CONTACTS);
  assert.equal(h.sync.isRecoveryFor(A.id), true);
  submitStep1(h, A.id, A.firstName, A.whatsapp);
  await h.sync.sync(tokenFor(A.id), A.id, A.contactKey, A_CONTACTS);
  assert.equal(h.state.personal.firstName, A.firstName, 'el paso 1 propio no se pierde');
  assert.equal(h.sync.isRecoveryFor(A.id), false, 'recuperación completada');
  const saved = h.server.get(A.id)?.progress?.personal;
  assert.equal(saved?.['firstName'], A.firstName, 'el servidor guarda ya el snapshot de A');
  assert.equal(saved?.['whatsapp'], A.whatsapp);
});

test('EV-33 recuperación sin conocer los canales de la cuenta también sustituye', async () => {
  const h = makeHarness();
  seedServerAccount(h, A.id, {
    sessionId: C.id, contactKey: 'email:prueba-tres@ejemplo.invalid',
    firstName: C.firstName, lastName: 'E2E',
    email: 'prueba-tres@ejemplo.invalid', whatsapp: C.whatsapp,
    jobPreferences: 'Administración', completed: true,
  });
  // Login sin /me resuelto: la sincronización no conoce los
  // canales de A. Antes el paso 1 propio se juzgaba ajeno, se
  // reiniciaba sin subir nada y el bucle era silencioso.
  await h.sync.sync(tokenFor(A.id), A.id);
  assert.equal(h.sync.isRecoveryFor(A.id), true);
  submitStep1(h, A.id, A.firstName, A.whatsapp);
  assert.equal(h.sync.dropForeignLocalState(A.id), false, 'el estado propio no se descarta');
  await h.sync.sync(tokenFor(A.id), A.id);
  assert.equal(h.state.personal.firstName, A.firstName, 'el paso 1 propio no se pierde');
  assert.equal(h.sync.isRecoveryFor(A.id), false, 'recuperación completada');
  assert.equal(h.server.get(A.id)?.progress?.personal?.['firstName'], A.firstName);
});

test('EV-33 si la sustitución falla, el estado propio se conserva y el reintento guarda', async () => {
  const h = makeHarness();
  seedServerAccount(h, A.id, {
    sessionId: C.id, contactKey: 'email:prueba-tres@ejemplo.invalid',
    firstName: C.firstName, lastName: 'E2E',
    email: 'prueba-tres@ejemplo.invalid', whatsapp: C.whatsapp,
    jobPreferences: 'Administración', completed: true,
  });
  await h.sync.sync(tokenFor(A.id), A.id);
  submitStep1(h, A.id, A.firstName, A.whatsapp);
  h.failNextPuts(1);
  await h.sync.sync(tokenFor(A.id), A.id);
  assert.equal(h.state.personal.firstName, A.firstName, 'sin reinicio: el formulario conserva lo escrito');
  assert.equal(h.sync.isRecoveryFor(A.id), true, 'la recuperación sigue pendiente: la página muestra el error');
  const outcome = await h.sync.uploadIfAllowed(tokenFor(A.id), A.id);
  assert.equal(outcome, 'uploaded', 'el reintento guarda la sustitución');
  assert.equal(h.sync.isRecoveryFor(A.id), false);
});

// EV-34: tras recuperarse A y reentrar limpiamente, C mostraba
// los datos de A tras recargar. La fila de C guardaba un snapshot
// de A sellado con el sessionId de C: una sincronización sin los
// canales de C conocidos lo hidrataba como propio, la
// deduplicación por token impedía la segunda sincronización ya
// informada y las pantallas lo renderizaban.

function seedSealedASnapshotForC(h: Harness): void {
  seedServerAccount(h, C.id, {
    sessionId: C.id, contactKey: A.contactKey, firstName: A.firstName, lastName: 'E2E',
    email: '', whatsapp: A.whatsapp, jobPreferences: 'Administración',
    workMode: 'remoto', availability: 'completa', startDate: 'inmediata', completed: true,
  }, ['toma-decisiones']);
}

test('EV-34 snapshot sellado de A en la fila de C no se hidrata sin canales conocidos', async () => {
  const h = makeHarness();
  seedSealedASnapshotForC(h);
  await h.sync.sync(tokenFor(C.id), C.id);
  assert.equal(h.state.personal.firstName, '', 'ningún dato de A entra en la sesión de C');
  assert.deepEqual(h.state.progress.completedGames, []);
  assert.equal(h.sync.isIdentityVerifiedFor(C.id), false, 'sin canales conocidos la identidad sigue pendiente');
  assert.equal(h.sync.isHydratedFor(C.id), false);
  // Al conocerse los canales, el snapshot se reconoce ajeno y la
  // cuenta entra en recuperación sin mostrar datos de A.
  await h.sync.sync(tokenFor(C.id), C.id, C_DUAL.contactKey, C_DUAL.contacts);
  assert.equal(h.state.personal.firstName, '');
  assert.equal(h.sync.isRecoveryFor(C.id), true);
  assert.equal(h.sync.isIdentityVerifiedFor(C.id), true, 'el estado vacío de recuperación sí puede mostrarse');
});

test('EV-34 una sync informada no queda deduplicada por otra sin canales en vuelo', async () => {
  const h = makeHarness();
  seedSealedASnapshotForC(h);
  let releaseFetch: () => void = () => {};
  h.setFetchDelay(new Promise<void>((resolve) => { releaseFetch = resolve; }));
  const uninformed = h.sync.sync(tokenFor(C.id), C.id);
  const informed = h.sync.sync(tokenFor(C.id), C.id, C_DUAL.contactKey, C_DUAL.contacts);
  releaseFetch();
  await Promise.all([uninformed, informed]);
  assert.equal(h.state.personal.firstName, '', 'la sync informada reconoce el snapshot ajeno');
  assert.equal(h.sync.isRecoveryFor(C.id), true);
  assert.equal(h.puts.length, 0);
});

test('EV-34 estado local sellado de A se descarta al conocerse los canales de C', async () => {
  const h = makeHarness();
  seedSealedASnapshotForC(h);
  // Estado rehidratado de persist:root: sessionId de C, campos de A.
  h.dispatch(hydratePersonalState({
    sessionId: C.id, contactKey: A.contactKey, firstName: A.firstName, lastName: 'E2E',
    email: '', whatsapp: A.whatsapp, jobPreferences: 'Administración',
  } as never));
  const dropped = h.sync.dropForeignLocalState(C.id, C_DUAL.contactKey, C_DUAL.contacts);
  assert.equal(dropped, true, 'el sello no convierte los campos de A en propios');
  assert.equal(h.state.personal.firstName, '');
  await h.sync.sync(tokenFor(C.id), C.id, C_DUAL.contactKey, C_DUAL.contacts);
  assert.equal(h.state.personal.firstName, '');
  assert.equal(h.sync.isRecoveryFor(C.id), true);
  assert.equal(h.puts.length, 0, 'ningún PUT cementa los datos de A en la fila de C');
});

test('EV-34 secuencia larga A→B→C→A con recargas: ninguna sesión muestra datos ajenos', async () => {
  const h = makeHarness();
  const contactsOf = (account: typeof A) => ({ email: '', whatsapp: account.whatsapp });
  const assertOnlyOwn = (account: typeof A) => {
    assert.equal(h.state.personal.sessionId, account.id);
    assert.equal(h.state.personal.firstName, account.firstName);
    assert.equal(h.state.personal.whatsapp, account.whatsapp);
    assert.equal(h.sync.isIdentityVerifiedFor(account.id), true);
    for (const other of [A, B, C]) {
      if (other.id !== account.id) {
        assert.notEqual(h.state.personal.firstName, other.firstName);
        assert.notEqual(h.state.personal.whatsapp, other.whatsapp);
      }
    }
  };
  // A se registra, completa una actividad y sale.
  registerLocal(h, A.id, A.firstName, A.whatsapp, ['toma-decisiones']);
  await h.sync.sync(tokenFor(A.id), A.id, A.contactKey, contactsOf(A));
  assertOnlyOwn(A);
  logout(h);
  // Recarga con estado de A rehidratado: B entra y solo ve lo suyo.
  registerLocal(h, A.id, A.firstName, A.whatsapp, ['toma-decisiones']);
  assert.equal(h.sync.dropForeignLocalState(B.id, B.contactKey, contactsOf(B)), true);
  registerLocal(h, B.id, B.firstName, B.whatsapp);
  await h.sync.sync(tokenFor(B.id), B.id, B.contactKey, contactsOf(B));
  assertOnlyOwn(B);
  assert.deepEqual(h.state.progress.completedGames, [], 'B no hereda la actividad de A');
  logout(h);
  // C entra con su fila contaminada por un snapshot sellado de A:
  // recuperación sin ver datos de A ni de B, y sustitución propia.
  seedSealedASnapshotForC(h);
  await h.sync.sync(tokenFor(C.id), C.id, C_DUAL.contactKey, C_DUAL.contacts);
  assert.equal(h.state.personal.firstName, '');
  assert.equal(h.sync.isRecoveryFor(C.id), true);
  submitStep1(h, C.id, C.firstName, C.whatsapp);
  await h.sync.sync(tokenFor(C.id), C.id, C_DUAL.contactKey, C_DUAL.contacts);
  assertOnlyOwn(C);
  assert.deepEqual(h.state.progress.completedGames, [], 'C no hereda la actividad sellada de A');
  logout(h);
  // Recarga: A reentra y recupera solo su progreso.
  await h.sync.sync(tokenFor(A.id), A.id, A.contactKey, contactsOf(A));
  assertOnlyOwn(A);
  assert.deepEqual(h.state.progress.completedGames, ['toma-decisiones']);
  // Ningún PUT llevó campos de una cuenta a la fila de otra.
  for (const put of h.puts) {
    const owner = [A, B, C].find((account) => account.id === put.accountId);
    assert.equal(put.personal['sessionId'], put.accountId);
    assert.equal(put.personal['firstName'], owner?.firstName);
    assert.equal(put.personal['whatsapp'], owner?.whatsapp);
  }
});

test('EV-34 recargar durante la recuperación no muestra datos ajenos', async () => {
  const h = makeHarness();
  seedSealedASnapshotForC(h);
  await h.sync.sync(tokenFor(C.id), C.id, C_DUAL.contactKey, C_DUAL.contacts);
  assert.equal(h.sync.isRecoveryFor(C.id), true);
  // Recarga: el coordinador arranca de cero y persist:root
  // rehidrata un estado sellado de A (sessionId de C).
  h.sync.reset();
  h.dispatch(hydratePersonalState({
    sessionId: C.id, contactKey: A.contactKey, firstName: A.firstName, lastName: 'E2E',
    email: '', whatsapp: A.whatsapp, jobPreferences: 'Administración',
  } as never));
  assert.equal(h.sync.isIdentityVerifiedFor(C.id), false, 'tras recargar nada se muestra sin probar');
  h.sync.dropForeignLocalState(C.id, C_DUAL.contactKey, C_DUAL.contacts);
  await h.sync.sync(tokenFor(C.id), C.id, C_DUAL.contactKey, C_DUAL.contacts);
  assert.equal(h.state.personal.firstName, '', 'ningún campo de A sobrevive a la recarga');
  assert.equal(h.state.personal.whatsapp, '');
  assert.equal(h.sync.isRecoveryFor(C.id), true, 'la recuperación continúa sin hidratar el snapshot ajeno');
  assert.equal(h.puts.length, 0);
});

test('EV-34 cambiar de cuenta sin reset invalida el GET tardío de la anterior', async () => {
  const h = makeHarness();
  seedServerAccount(h, A.id, {
    sessionId: A.id, contactKey: A.contactKey, firstName: A.firstName, lastName: 'E2E',
    email: '', whatsapp: A.whatsapp, jobPreferences: 'Administración', completed: true,
  }, ['toma-decisiones']);
  seedSealedASnapshotForC(h);
  let releaseFetch: () => void = () => {};
  h.setFetchDelay(new Promise<void>((resolve) => { releaseFetch = resolve; }));
  // La pestaña sincroniza A con un GET lento; el token pasa a C
  // (otra pestaña accedió) sin que nadie llame a reset().
  const staleA = h.sync.sync(tokenFor(A.id), A.id, A.contactKey, { email: '', whatsapp: A.whatsapp });
  const currentC = h.sync.sync(tokenFor(C.id), C.id, C_DUAL.contactKey, C_DUAL.contacts);
  releaseFetch();
  await Promise.all([staleA, currentC]);
  assert.equal(h.state.personal.firstName, '', 'el GET tardío de A no hidrata bajo la sesión de C');
  assert.deepEqual(h.state.progress.completedGames, []);
  assert.equal(h.sync.isRecoveryFor(C.id), true);
  assert.equal(h.sync.isIdentityVerifiedFor(C.id), true);
  assert.equal(h.sync.isIdentityVerifiedFor(A.id), false);
});

test('EV-33 un estado local de otra cuenta nunca sustituye aunque falten los canales', async () => {
  const h = makeHarness();
  seedServerAccount(h, A.id, {
    sessionId: C.id, contactKey: 'email:prueba-tres@ejemplo.invalid',
    firstName: C.firstName, lastName: 'E2E',
    email: 'prueba-tres@ejemplo.invalid', whatsapp: C.whatsapp,
    jobPreferences: 'Administración', completed: true,
  });
  await h.sync.sync(tokenFor(A.id), A.id);
  // Estado local con la identidad de C (no el paso 1 de A).
  registerLocal(h, C.id, C.firstName, C.whatsapp);
  const puts = h.puts.length;
  await h.sync.sync(tokenFor(A.id), A.id);
  assert.equal(h.puts.length, puts, 'sin PUT con datos de otra cuenta');
  assert.equal(h.state.personal.firstName, '', 'el estado ajeno se reinicia');
  assert.equal(h.sync.isRecoveryFor(A.id), true);
});

// EV-35: con EV-34 el aislamiento aguanta, pero un pase de
// sincronización sin verificar (GET sin resolver por función en
// frío, PUT de sustitución rechazado una vez) dejaba la sesión
// de C en «Comprobando tu sesión…» para siempre: el reintento
// de AuthContext no se reprogramaba. El coordinador debe
// resolver en cuanto el servidor responde: pendiente sin
// mostrar datos mientras tanto, y recuperación completable al
// reintentar.

test('EV-35 GET sin resolver dos veces: pendiente sin datos y resuelve al tercer pase', async () => {
  const h = makeHarness();
  seedSealedASnapshotForC(h);
  h.setFetchFails(true);
  await h.sync.sync(tokenFor(C.id), C.id, C_DUAL.contactKey, C_DUAL.contacts);
  assert.equal(h.sync.isHydratedFor(C.id), false, 'sin GET la barrera sigue cerrada');
  assert.equal(h.sync.isIdentityVerifiedFor(C.id), false, 'nada se muestra sin verificar');
  assert.equal(h.state.personal.firstName, '');
  await h.sync.sync(tokenFor(C.id), C.id, C_DUAL.contactKey, C_DUAL.contacts);
  assert.equal(h.sync.isHydratedFor(C.id), false);
  h.setFetchFails(false);
  await h.sync.sync(tokenFor(C.id), C.id, C_DUAL.contactKey, C_DUAL.contacts);
  assert.equal(h.sync.isHydratedFor(C.id), true, 'al responder el servidor la sesión resuelve');
  assert.equal(h.sync.isRecoveryFor(C.id), true, 'el snapshot sellado se reconoce ajeno');
  assert.equal(h.state.personal.firstName, '', 'ningún dato de A se mostró durante la espera');
});

test('EV-35 PUT de sustitución rechazado una vez: la recuperación se conserva y el reintento la completa', async () => {
  const h = makeHarness();
  seedSealedASnapshotForC(h);
  await h.sync.sync(tokenFor(C.id), C.id, C_DUAL.contactKey, C_DUAL.contacts);
  assert.equal(h.sync.isRecoveryFor(C.id), true);
  submitStep1(h, C.id, C.firstName, C.whatsapp);
  h.failNextPuts(1);
  await h.sync.sync(tokenFor(C.id), C.id, C_DUAL.contactKey, C_DUAL.contacts);
  assert.equal(h.sync.isRecoveryFor(C.id), true, 'sin sustitución guardada la recuperación sigue pendiente');
  assert.equal(h.state.personal.firstName, C.firstName, 'el paso 1 propio no se descarta');
  assert.equal(h.state.personal.whatsapp, C.whatsapp);
  // Reintento (syncNow / bucle de reintentos): la sustitución se guarda.
  await h.sync.sync(tokenFor(C.id), C.id, C_DUAL.contactKey, C_DUAL.contacts);
  assert.equal(h.sync.isRecoveryFor(C.id), false, 'la recuperación se completa al reintentar');
  assert.equal(h.sync.isIdentityVerifiedFor(C.id), true);
  assert.equal(await h.sync.uploadIfAllowed(tokenFor(C.id), C.id), 'unchanged');
  const serverPersonal = (h.server.get(C.id)?.progress?.personal ?? {}) as Record<string, unknown>;
  assert.equal(serverPersonal['firstName'], C.firstName);
  assert.equal(serverPersonal['whatsapp'], C.whatsapp, 'el servidor guarda el número de C, no el de A');
});

test('EV-35 secuencia 7.4 completa: C se recupera, llega a su panel y reentra con sus datos', async () => {
  const h = makeHarness();
  seedSealedASnapshotForC(h);
  // Entrada de C: recuperación sin datos de A.
  await h.sync.sync(tokenFor(C.id), C.id, C_DUAL.contactKey, C_DUAL.contacts);
  assert.equal(h.state.personal.firstName, '');
  assert.equal(h.sync.isRecoveryFor(C.id), true);
  // Paso 1 propio y sincronización verificada (syncNow).
  submitStep1(h, C.id, C.firstName, C.whatsapp);
  await h.sync.sync(tokenFor(C.id), C.id, C_DUAL.contactKey, C_DUAL.contacts);
  assert.equal(h.sync.isRecoveryFor(C.id), false);
  assert.equal(h.sync.isIdentityVerifiedFor(C.id), true);
  assert.equal(h.state.personal.firstName, C.firstName);
  assert.equal(h.state.personal.whatsapp, C.whatsapp);
  assert.deepEqual(h.state.progress.completedGames, [], 'C no hereda la actividad sellada de A');
  // Recarga: coordinador nuevo, estado rehidratado propio.
  h.sync.reset();
  assert.equal(h.sync.isIdentityVerifiedFor(C.id), false, 'tras recargar nada se muestra sin probar');
  await h.sync.sync(tokenFor(C.id), C.id, C_DUAL.contactKey, C_DUAL.contacts);
  assert.equal(h.sync.isIdentityVerifiedFor(C.id), true);
  assert.equal(h.state.personal.firstName, C.firstName);
  assert.equal(h.state.personal.whatsapp, C.whatsapp, 'el WhatsApp mostrado es el de C');
  assert.equal(h.sync.isRecoveryFor(C.id), false, 'sin falsa recuperación al reentrar');
});

test('EV-38 segunda cuenta con GET colgado: el pase expira y el siguiente verifica', async () => {
  const h = makeHarness(30);
  seedServerAccount(h, A.id, { sessionId: A.id, firstName: A.firstName, whatsapp: A.whatsapp, contactKey: A.contactKey }, ['toma-decisiones']);
  seedServerAccount(h, C.id, { sessionId: C.id, firstName: C.firstName, whatsapp: C.whatsapp, contactKey: C.contactKey });
  // Primera cuenta entra.
  await h.sync.sync(tokenFor(A.id), A.id, A.contactKey, { email: '', whatsapp: A.whatsapp });
  assert.equal(h.sync.isIdentityVerifiedFor(A.id), true);
  h.sync.reset();
  h.dispatch(resetPersonalState()); h.dispatch(resetGameState()); h.dispatch(resetProgressState());
  // Segunda cuenta: el GET se cuelga (invocación saturada). Sin
  // límite de pase, todos los reintentos heredaban esa promesa.
  let release: () => void = () => {};
  h.setFetchDelay(new Promise<void>((resolve) => { release = resolve; }));
  await h.sync.sync(tokenFor(C.id), C.id, C.contactKey, { email: '', whatsapp: C.whatsapp });
  assert.equal(h.sync.isIdentityVerifiedFor(C.id), false, 'pase colgado termina sin verificar, sin datos');
  assert.equal(h.state.personal.firstName, '', 'ningún dato de A bajo la sesión de C');
  // El servidor se recupera: el siguiente pase pide de nuevo y verifica.
  h.setFetchDelay(null);
  release();
  await h.sync.sync(tokenFor(C.id), C.id, C.contactKey, { email: '', whatsapp: C.whatsapp });
  assert.equal(h.sync.isIdentityVerifiedFor(C.id), true, 'la segunda cuenta verifica igual que la primera');
  assert.equal(h.state.personal.firstName, C.firstName);
  assert.equal(h.state.personal.whatsapp, C.whatsapp);
});

// Cambios locales sin guardar: cerrar o recargar antes de que termine
// el guardado no debe hacer perder las últimas respuestas.
function serverSnapshotOfA(h: Harness, completedGames: string[], updatedAt: string): void {
  seedServerAccount(h, A.id, {
    sessionId: A.id, contactKey: A.contactKey, firstName: A.firstName, lastName: 'E2E',
    email: '', whatsapp: A.whatsapp, jobPreferences: 'Administración', completed: true,
  }, completedGames);
  (h.server.get(A.id) as ServerProgress).updated_at = updatedAt;
}

test('cambios locales sin guardar y más nuevos que el servidor: se suben, no se pierden', async () => {
  const h = makeHarness();
  serverSnapshotOfA(h, ['toma-decisiones'], '2026-12-22 10:00:00');
  registerLocal(h, A.id, A.firstName, A.whatsapp, ['toma-decisiones', 'creatividad']);
  h.unsavedAt = Date.parse('2026-12-22T10:05:00Z');
  await h.sync.sync(tokenFor(A.id), A.id, A.contactKey);
  assert.deepEqual(h.state.progress.completedGames, ['toma-decisiones', 'creatividad']);
  assert.deepEqual(h.server.get(A.id)?.progress?.completedGames, ['toma-decisiones', 'creatividad']);
  assert.equal(h.sync.isHydratedFor(A.id), true);
});

test('cambios locales sin guardar pero el servidor es más nuevo (otro dispositivo): manda el servidor', async () => {
  const h = makeHarness();
  serverSnapshotOfA(h, ['toma-decisiones', 'creatividad', 'empatia'], '2026-12-22T10:30:00Z');
  registerLocal(h, A.id, A.firstName, A.whatsapp, ['toma-decisiones']);
  h.unsavedAt = Date.parse('2026-12-22T10:05:00Z');
  await h.sync.sync(tokenFor(A.id), A.id, A.contactKey);
  assert.deepEqual(h.state.progress.completedGames, ['toma-decisiones', 'creatividad', 'empatia']);
  assert.equal(h.puts.length, 0);
});

test('cambios locales sin guardar de otra persona: nunca suben a esta cuenta', async () => {
  const h = makeHarness();
  serverSnapshotOfA(h, ['toma-decisiones'], '2026-12-22 10:00:00');
  registerLocal(h, C.id, C.firstName, C.whatsapp, ['creatividad']);
  h.unsavedAt = Date.parse('2026-12-22T10:05:00Z');
  await h.sync.sync(tokenFor(A.id), A.id, A.contactKey);
  assert.equal(h.puts.some((p) => p.personal['firstName'] === C.firstName), false);
  assert.equal(h.state.personal.firstName, A.firstName);
});

test('sin marca de cambios sin guardar: el comportamiento no cambia', async () => {
  const h = makeHarness();
  serverSnapshotOfA(h, ['toma-decisiones'], '2026-12-22 10:00:00');
  registerLocal(h, A.id, A.firstName, A.whatsapp, ['toma-decisiones', 'creatividad']);
  await h.sync.sync(tokenFor(A.id), A.id, A.contactKey);
  assert.deepEqual(h.state.progress.completedGames, ['toma-decisiones']);
});

// Resincronización de una sesión ya cargada: al volver a la pestaña
// (o cuando otra pestaña guarda) se vuelve a pedir el progreso.

test('resincronizar sin cambios locales trae lo guardado desde otra pestaña o dispositivo', async () => {
  const h = makeHarness();
  serverSnapshotOfA(h, ['toma-decisiones'], '2026-12-22 10:00:00');
  await h.sync.sync(tokenFor(A.id), A.id, A.contactKey, A_CONTACTS);
  assert.deepEqual(h.state.progress.completedGames, ['toma-decisiones']);
  // Otra pestaña termina otra actividad y la guarda en la cuenta.
  serverSnapshotOfA(h, ['toma-decisiones', 'creatividad'], '2026-12-22 10:10:00');
  await h.sync.sync(tokenFor(A.id), A.id, A.contactKey, A_CONTACTS);
  assert.deepEqual(h.state.progress.completedGames, ['toma-decisiones', 'creatividad']);
  assert.equal(h.puts.length, 0, 'sin cambios propios no se sube nada');
  assert.equal(h.sync.hasUnsyncedChanges(A.id), false);
});

test('resincronizar con cambios locales sin subir: mandan los locales y se suben, sin depender del reloj', async () => {
  const h = makeHarness();
  serverSnapshotOfA(h, ['toma-decisiones'], '2026-12-22 10:00:00');
  await h.sync.sync(tokenFor(A.id), A.id, A.contactKey, A_CONTACTS);
  // La persona responde mientras el GET de la resincronización está
  // en vuelo. Sin marca de reloj (o con el reloj del dispositivo
  // atrasado), antes ganaba el servidor y la respuesta se perdía.
  let release: () => void = () => {};
  h.setFetchDelay(new Promise<void>((resolve) => { release = resolve; }));
  const pending = h.sync.sync(tokenFor(A.id), A.id, A.contactKey, A_CONTACTS);
  h.dispatch(hydrateProgressState({ completedGames: ['toma-decisiones', 'empatia'] }));
  assert.equal(h.sync.hasUnsyncedChanges(A.id), true);
  release();
  await pending;
  assert.deepEqual(h.state.progress.completedGames, ['toma-decisiones', 'empatia'], 'la respuesta nueva no se pierde');
  assert.deepEqual(h.server.get(A.id)?.progress?.completedGames, ['toma-decisiones', 'empatia']);
  assert.equal(h.sync.hasUnsyncedChanges(A.id), false);
  assert.equal(h.sync.isIdentityVerifiedFor(A.id), true);
});

test('resincronizar con cambios locales y el servidor caído: se conservan para el reintento', async () => {
  const h = makeHarness();
  serverSnapshotOfA(h, ['toma-decisiones'], '2026-12-22 10:00:00');
  await h.sync.sync(tokenFor(A.id), A.id, A.contactKey, A_CONTACTS);
  h.dispatch(hydrateProgressState({ completedGames: ['toma-decisiones', 'empatia'] }));
  h.failNextPuts(1);
  await h.sync.sync(tokenFor(A.id), A.id, A.contactKey, A_CONTACTS);
  assert.deepEqual(h.state.progress.completedGames, ['toma-decisiones', 'empatia']);
  assert.equal(h.sync.hasUnsyncedChanges(A.id), true);
  assert.equal(await h.sync.uploadIfAllowed(tokenFor(A.id), A.id), 'uploaded');
  assert.equal(h.sync.hasUnsyncedChanges(A.id), false);
});

test('hasUnsyncedChanges: nada que perder sin datos propios o con todo guardado', async () => {
  const h = makeHarness();
  assert.equal(h.sync.hasUnsyncedChanges(A.id), false, 'sin datos no hay nada sin guardar');
  // Datos propios en el dispositivo y sesión aún sin sincronizar.
  registerLocal(h, A.id, A.firstName, A.whatsapp);
  assert.equal(h.sync.hasUnsyncedChanges(A.id), true);
  // Datos de otra persona: no son cambios de esta cuenta.
  assert.equal(h.sync.hasUnsyncedChanges(C.id), false);
  await h.sync.sync(tokenFor(A.id), A.id, A.contactKey, A_CONTACTS);
  assert.equal(h.sync.hasUnsyncedChanges(A.id), false);
});

// El contenido del currículum vive en el dispositivo cuando no cabe
// en la cuenta (que entonces guarda solo el nombre).

test('sincronizar no vacía el currículum del dispositivo cuando la cuenta solo guarda su nombre', async () => {
  const h = makeHarness();
  serverSnapshotOfA(h, [], '2026-12-22 10:00:00');
  (h.server.get(A.id) as ServerProgress).cv = { cvFile: { fileName: 'cv.pdf', fileContent: '' }, cvAnalysis: null };
  registerLocal(h, A.id, A.firstName, A.whatsapp);
  h.dispatch(saveCV({ fileName: 'cv.pdf', fileContent: 'data:application/pdf;base64,AAAA' }));
  await h.sync.sync(tokenFor(A.id), A.id, A.contactKey, A_CONTACTS);
  assert.equal(h.state.personal.cvFile?.fileContent, 'data:application/pdf;base64,AAAA');
});

test('el currículum de otra sesión en el dispositivo nunca rellena el de esta cuenta', async () => {
  const h = makeHarness();
  serverSnapshotOfA(h, [], '2026-12-22 10:00:00');
  (h.server.get(A.id) as ServerProgress).cv = { cvFile: { fileName: 'cv.pdf', fileContent: '' }, cvAnalysis: null };
  // Mismo nombre de archivo, pero el estado local es de C.
  registerLocal(h, C.id, C.firstName, C.whatsapp);
  h.dispatch(saveCV({ fileName: 'cv.pdf', fileContent: 'data:application/pdf;base64,DE-C' }));
  await h.sync.sync(tokenFor(A.id), A.id, A.contactKey, A_CONTACTS);
  assert.equal(h.state.personal.firstName, A.firstName);
  assert.equal(h.state.personal.cvFile?.fileContent, '');
});
