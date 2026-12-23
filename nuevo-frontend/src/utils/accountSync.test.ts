import test from 'node:test';
import assert from 'node:assert/strict';
import { createAccountSync } from './accountSync.ts';
import type { ServerProgress } from './progressSync.ts';
import type { SyncBase } from '../features/progress/syncBaseSlice.ts';
import {
  personalSlice, saveContact, saveCV, savePreferences, startSession, hydratePersonalState, resetPersonalState,
} from '../features/personal/personalSlice.ts';
import gameReducer, { addGameLog, completeGame, resetGameState, updateGameProgress } from '../features/games/gameSlice.ts';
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
  puts: Array<{
    accountId: string;
    personal: Record<string, unknown>;
    baseVersion: number | undefined;
    hasCv: boolean;
  }>;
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
  /** El GET devuelve lo que había al pedirlo, aunque tarde en llegar. */
  answerWithStateAtRequest: boolean;
  /** El servidor falso lleva versiones y comprueba `base_version`. */
  versioned: boolean;
  /** Base de sincronización guardada junto al estado local. */
  syncBase: SyncBase | null;
  /** Hace que los próximos N PUT se rechacen (422). */
  rejectNextPuts: (n: number) => void;
  /** Se ejecuta justo antes de cada PUT (p. ej. otro dispositivo guarda). */
  beforePut: (() => void) | null;
  /** Retiene los PUT hasta resolver la promesa. */
  setPutDelay: (promise: Promise<void> | null) => void;
  /** PUT que han llegado al servidor falso, incluidos los fallidos. */
  putAttempts: number;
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

function makeHarness(syncTimeoutMs?: number, sharedServer?: Map<string, ServerProgress>): Harness {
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
  const server = sharedServer ?? new Map<string, ServerProgress>();
  const puts: Harness['puts'] = [];
  const incidents: string[] = [];
  let fetchDelay: Promise<void> | null = null;
  let fetchFails = false;
  let putsToFail = 0;
  let putsToReject = 0;
  let putDelay: Promise<void> | null = null;
  const harness: Harness = {
    versioned: false,
    answerWithStateAtRequest: false,
    syncBase: null,
    beforePut: null,
    putAttempts: 0,
    rejectNextPuts: (n) => { putsToReject = n; },
    setPutDelay: (p) => { putDelay = p; },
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
        // Respuesta atrasada: lo que el servidor tenía al pedirla.
        const early = harness.answerWithStateAtRequest
          ? structuredClone(server.get(accountIdOf(token)) ?? null)
          : null;
        if (fetchDelay) await fetchDelay;
        if (fetchFails) return null;
        if (early) return early;
        const data = server.get(accountIdOf(token));
        if (data) return structuredClone(data);
        return harness.versioned ? { ...emptyServer(), version: 0 } : emptyServer();
      },
      putProgress: async (token, body) => {
        harness.putAttempts += 1;
        if (putDelay) await putDelay;
        harness.beforePut?.();
        if (putsToFail > 0) { putsToFail -= 1; return { status: 'failed' }; }
        if (putsToReject > 0) { putsToReject -= 1; return { status: 'rejected' }; }
        const accountId = accountIdOf(token);
        const current = server.get(accountId);
        const currentVersion = current?.version ?? 0;
        if (harness.versioned && typeof body.base_version === 'number' && body.base_version !== currentVersion) {
          return { status: 'conflict', version: currentVersion };
        }
        puts.push({
          accountId,
          personal: structuredClone(body.progress.personal) as Record<string, unknown>,
          baseVersion: body.base_version,
          hasCv: 'cv' in body,
        });
        const version = harness.versioned ? currentVersion + 1 : null;
        server.set(accountId, {
          progress: structuredClone(body.progress) as unknown as ServerProgress['progress'],
          // Como el servidor real: una clave ausente no se toca.
          cv: 'cv' in body ? structuredClone(body.cv ?? null) : current?.cv ?? null,
          report: structuredClone(body.report),
          updated_at: 'test',
          ...(version !== null ? { version } : {}),
        });
        return { status: 'ok', version };
      },
      loadSyncBase: (accountId) => (harness.syncBase?.accountId === accountId ? harness.syncBase : null),
      saveSyncBase: (base) => { harness.syncBase = base; },
      now: () => Date.parse('2026-12-22T11:00:00Z'),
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

// ---------------------------------------------------------------------------
// Revisión 2026-12-23: fallos de subida, versión base, fusión y cola
// ---------------------------------------------------------------------------

function tick(): Promise<void> {
  return new Promise((resolve) => { setImmediate(resolve); });
}

/** Responde una escena de una actividad. */
function answerScene(h: Harness, gameId: string, at = '2026-12-23T10:00:00.000Z'): void {
  const scene = h.state.game.gameLogs[gameId]?.length ?? 0;
  h.dispatch(addGameLog({
    gameId,
    log: {
      sceneId: `${gameId}-${scene}`, selectedOptionId: 'a', timeSpent: 1000,
      helpUsed: false, adaptations: [], timestamp: at as unknown as Date,
    },
  }));
}

/** Abre una actividad, la responde y la da por terminada. */
function finishGame(h: Harness, gameId: string, answers = 2): void {
  h.dispatch(updateGameProgress({ currentGameId: gameId }));
  while ((h.state.game.gameLogs[gameId]?.length ?? 0) < answers) answerScene(h, gameId);
  h.dispatch(completeGame({
    gameId,
    softSkill: {
      id: gameId, name: `skill-${gameId}`, description: '', icon: '', color: '', gameId,
      level: 'alto', score: 80, confidence: 0.8, logs: h.state.game.gameLogs[gameId] ?? [],
    },
  }));
}

function syncA(h: Harness): Promise<void> {
  return h.sync.sync(tokenFor(A.id), A.id, A.contactKey, A_CONTACTS);
}

function uploadA(h: Harness) {
  return h.sync.uploadIfAllowed(tokenFor(A.id), A.id);
}

function serverGame(h: Harness): { completedGames?: string[]; gameLogs?: Record<string, unknown[]>; currentGameId?: string | null } {
  return (h.server.get(A.id)?.progress?.game ?? {}) as never;
}

/** Dos pestañas o dispositivos de la cuenta A contra un servidor con versiones. */
function twoDevices(): { x: Harness; y: Harness } {
  const server = new Map<string, ServerProgress>();
  const x = makeHarness(undefined, server);
  const y = makeHarness(undefined, server);
  x.versioned = true;
  y.versioned = true;
  serverSnapshotOfA(x, [], '2026-12-22 10:00:00');
  const row = server.get(A.id) as ServerProgress;
  row.version = 1;
  if (row.progress) row.progress.game = { currentGameId: null, completedGames: [], gameLogs: {}, softSkills: [] };
  return { x, y };
}

/** Recarga de la página: coordinador nuevo con lo guardado en el dispositivo. */
function reload(h: Harness): Harness {
  const next = makeHarness(undefined, h.server);
  const saved = JSON.parse(JSON.stringify({ state: h.state, syncBase: h.syncBase })) as Pick<Harness, 'state' | 'syncBase'>;
  next.state.personal = saved.state.personal;
  next.state.game = saved.state.game;
  next.state.progress = saved.state.progress;
  next.syncBase = saved.syncBase;
  next.versioned = h.versioned;
  next.unsavedAt = h.unsavedAt;
  return next;
}

// ALTA 1: una subida que falla no deja que el servidor pise lo local.

test('cambios sin guardar y la subida falla (red, 503, tiempo): no se hidrata el snapshot viejo', async () => {
  const h = makeHarness();
  serverSnapshotOfA(h, ['toma-decisiones'], '2026-12-22 10:00:00');
  registerLocal(h, A.id, A.firstName, A.whatsapp, ['toma-decisiones', 'creatividad']);
  h.unsavedAt = Date.parse('2026-12-22T10:05:00Z');
  h.failNextPuts(1);
  await h.sync.sync(tokenFor(A.id), A.id, A.contactKey);
  assert.deepEqual(h.state.progress.completedGames, ['toma-decisiones', 'creatividad'], 'lo local sigue intacto');
  assert.deepEqual(h.server.get(A.id)?.progress?.completedGames, ['toma-decisiones']);
  assert.equal(h.sync.isHydratedFor(A.id), true, 'la sesión abre con lo local');
  assert.equal(h.sync.isIdentityVerifiedFor(A.id), true);
  assert.equal(h.sync.hasUnsyncedChanges(A.id), true, 'queda pendiente de subir');
  // Otra sincronización con el servidor aún caído tampoco lo pisa.
  h.failNextPuts(1);
  await h.sync.sync(tokenFor(A.id), A.id, A.contactKey);
  assert.deepEqual(h.state.progress.completedGames, ['toma-decisiones', 'creatividad']);
  assert.equal(h.sync.hasUnsyncedChanges(A.id), true);
  // El reintento normal lo sube.
  assert.equal(await uploadA(h), 'uploaded');
  assert.deepEqual(h.server.get(A.id)?.progress?.completedGames, ['toma-decisiones', 'creatividad']);
  assert.equal(h.sync.hasUnsyncedChanges(A.id), false);
});

test('cambios sin guardar y el servidor los rechaza (422): manda el servidor', async () => {
  const h = makeHarness();
  serverSnapshotOfA(h, ['toma-decisiones'], '2026-12-22 10:00:00');
  registerLocal(h, A.id, A.firstName, A.whatsapp, ['toma-decisiones', 'creatividad']);
  h.unsavedAt = Date.parse('2026-12-22T10:05:00Z');
  h.rejectNextPuts(1);
  await h.sync.sync(tokenFor(A.id), A.id, A.contactKey);
  assert.deepEqual(h.state.progress.completedGames, ['toma-decisiones']);
  assert.equal(h.sync.isHydratedFor(A.id), true);
  assert.equal(h.sync.hasUnsyncedChanges(A.id), false);
});

test('sin versión del servidor, una marca de cambios de hace más de un día no se defiende', async () => {
  const h = makeHarness();
  serverSnapshotOfA(h, ['toma-decisiones'], '2026-12-20 10:00:00');
  registerLocal(h, A.id, A.firstName, A.whatsapp, ['toma-decisiones', 'creatividad']);
  h.unsavedAt = Date.parse('2026-12-21T10:00:00Z');
  await h.sync.sync(tokenFor(A.id), A.id, A.contactKey);
  assert.deepEqual(h.state.progress.completedGames, ['toma-decisiones']);
  assert.equal(h.puts.length, 0);
});

// ALTA 2 y MEDIA 3: versión base.

test('servidor sin versiones: el PUT va sin base_version y con el currículum, como antes', async () => {
  const h = makeHarness();
  serverSnapshotOfA(h, [], '2026-12-22 10:00:00');
  await syncA(h);
  finishGame(h, 'empatia');
  assert.equal(await uploadA(h), 'uploaded');
  answerScene(h, 'creatividad');
  assert.equal(await uploadA(h), 'uploaded');
  assert.deepEqual(h.puts.map((p) => [p.baseVersion, p.hasCv]), [[undefined, true], [undefined, true]]);
  assert.equal(h.syncBase, null, 'sin versión no se guarda base');
});

test('cada PUT lleva la versión vista en el último GET o PUT correcto', async () => {
  const { x } = twoDevices();
  (x.server.get(A.id) as ServerProgress).version = 5;
  await syncA(x);
  assert.equal(x.syncBase?.version, 5);
  assert.equal(x.syncBase?.accountId, A.id);
  finishGame(x, 'empatia');
  assert.equal(await uploadA(x), 'uploaded');
  answerScene(x, 'creatividad');
  assert.equal(await uploadA(x), 'uploaded');
  assert.deepEqual(x.puts.map((p) => p.baseVersion), [5, 6]);
  assert.equal(x.server.get(A.id)?.version, 7);
  assert.equal(x.syncBase?.version, 7);
});

test('el currículum no se repite en el PUT si la cuenta ya guarda ese mismo', async () => {
  const { x } = twoDevices();
  await syncA(x);
  x.dispatch(saveCV({ fileName: 'cv.pdf', fileContent: 'data:application/pdf;base64,AAAA' }));
  assert.equal(await uploadA(x), 'uploaded');
  answerScene(x, 'empatia');
  assert.equal(await uploadA(x), 'uploaded');
  answerScene(x, 'empatia');
  assert.equal(await uploadA(x), 'uploaded');
  assert.deepEqual(x.puts.map((p) => p.hasCv), [true, false, false]);
  assert.equal(x.server.get(A.id)?.cv?.cvFile?.fileContent, 'data:application/pdf;base64,AAAA', 'la cuenta lo conserva');
  // Otro documento sí viaja.
  x.dispatch(saveCV({ fileName: 'cv2.pdf', fileContent: 'data:application/pdf;base64,BBBB' }));
  assert.equal(await uploadA(x), 'uploaded');
  assert.equal(x.puts[x.puts.length - 1]?.hasCv, true);
  assert.equal(x.server.get(A.id)?.cv?.cvFile?.fileName, 'cv2.pdf');
});

test('tras cargar de la cuenta un currículum, tampoco se repite; si falta en la cuenta, sí se sube', async () => {
  const { x, y } = twoDevices();
  await syncA(x);
  x.dispatch(saveCV({ fileName: 'cv.pdf', fileContent: 'data:application/pdf;base64,AAAA' }));
  assert.equal(await uploadA(x), 'uploaded');
  await syncA(y);
  assert.equal(y.state.personal.cvFile?.fileName, 'cv.pdf');
  answerScene(y, 'empatia');
  assert.equal(await uploadA(y), 'uploaded');
  assert.equal(y.puts[y.puts.length - 1]?.hasCv, false);
  assert.equal(y.server.get(A.id)?.cv?.cvFile?.fileContent, 'data:application/pdf;base64,AAAA');
});

test('pestaña atrasada que solo abre una actividad no pisa lo hecho en la otra', async () => {
  const { x, y } = twoDevices();
  await syncA(x);
  await syncA(y);
  finishGame(y, 'empatia');
  assert.equal(await uploadA(y), 'uploaded');
  // X sigue con el estado viejo y solo cambia la actividad abierta.
  x.dispatch(updateGameProgress({ currentGameId: 'creatividad' }));
  assert.equal(await uploadA(x), 'uploaded');
  assert.deepEqual(serverGame(x).completedGames, ['empatia'], 'la cuenta conserva lo de la otra pestaña');
  assert.equal(serverGame(x).gameLogs?.['empatia']?.length, 2);
  assert.deepEqual(x.state.game.completedGames, ['empatia'], 'y esta pestaña lo recibe');
  assert.equal(x.state.game.currentGameId, 'creatividad');
  assert.equal(x.sync.hasUnsyncedChanges(A.id), false);
});

test('dos dispositivos avanzan por separado: el 409 funde actividad a actividad, en ambos órdenes', async () => {
  for (const order of ['x-primero', 'y-primero'] as const) {
    const { x, y } = twoDevices();
    await syncA(x);
    await syncA(y);
    finishGame(x, 'creatividad', 3);
    finishGame(y, 'empatia', 2);
    answerScene(y, 'liderazgo');
    const [first, second] = order === 'x-primero' ? [x, y] : [y, x];
    assert.equal(await uploadA(first), 'uploaded');
    assert.equal(await uploadA(second), 'uploaded', 'el atrasado funde y sube');
    assert.deepEqual([...(serverGame(x).completedGames ?? [])].sort(), ['creatividad', 'empatia'], order);
    assert.equal(serverGame(x).gameLogs?.['creatividad']?.length, 3);
    assert.equal(serverGame(x).gameLogs?.['empatia']?.length, 2);
    assert.equal(serverGame(x).gameLogs?.['liderazgo']?.length, 1);
    assert.deepEqual([...second.state.game.completedGames].sort(), ['creatividad', 'empatia']);
    // El primero lo recibe al resincronizar, sin subir nada.
    const putsBefore = first.puts.length;
    await syncA(first);
    assert.deepEqual([...first.state.game.completedGames].sort(), ['creatividad', 'empatia']);
    assert.equal(first.state.game.gameLogs['liderazgo']?.length, 1);
    assert.equal(first.puts.length, putsBefore);
    assert.equal(first.sync.hasUnsyncedChanges(A.id), false);
    assert.equal(second.sync.hasUnsyncedChanges(A.id), false);
  }
});

test('la misma actividad a medias en dos dispositivos: queda la más avanzada', async () => {
  const { x, y } = twoDevices();
  await syncA(x);
  await syncA(y);
  answerScene(x, 'empatia');
  answerScene(y, 'empatia');
  answerScene(y, 'empatia');
  answerScene(y, 'empatia');
  assert.equal(await uploadA(y), 'uploaded');
  assert.equal(await uploadA(x), 'uploaded');
  assert.equal(serverGame(x).gameLogs?.['empatia']?.length, 3);
  assert.equal(x.state.game.gameLogs['empatia']?.length, 3);
});

test('al fundir, los datos personales de la cuenta llegan si aquí no se tocaron', async () => {
  const { x, y } = twoDevices();
  await syncA(x);
  await syncA(y);
  y.dispatch(savePreferences({
    jobPreferences: 'Cocina', workMode: 'presencial', availability: 'tarde',
    startDate: 'inmediata', willingToRelocate: true, hasDisabilityCert: false,
  }));
  assert.equal(await uploadA(y), 'uploaded');
  finishGame(x, 'empatia');
  assert.equal(await uploadA(x), 'uploaded');
  assert.equal(x.state.personal.jobPreferences, 'Cocina');
  assert.equal(x.server.get(A.id)?.progress?.personal?.['jobPreferences'], 'Cocina');
  assert.deepEqual(serverGame(x).completedGames, ['empatia']);
});

test('resincronizar con cambios locales y la cuenta ya avanzada: se funde antes de subir', async () => {
  const { x, y } = twoDevices();
  await syncA(x);
  await syncA(y);
  finishGame(y, 'empatia');
  assert.equal(await uploadA(y), 'uploaded');
  finishGame(x, 'creatividad');
  // Volver a la pestaña X: GET, ve la cuenta avanzada y funde.
  await syncA(x);
  assert.deepEqual([...x.state.game.completedGames].sort(), ['creatividad', 'empatia']);
  assert.deepEqual([...(serverGame(x).completedGames ?? [])].sort(), ['creatividad', 'empatia']);
  assert.equal(x.puts.length, 1, 'un solo PUT, sin 409 previo');
  assert.equal(x.sync.hasUnsyncedChanges(A.id), false);
});

test('409 repetido: dos fusiones como máximo y fallo con reintento normal, sin bucle', async () => {
  const { x } = twoDevices();
  await syncA(x);
  finishGame(x, 'empatia');
  // Otro dispositivo guarda justo antes de cada intento.
  x.beforePut = () => {
    const row = x.server.get(A.id) as ServerProgress;
    row.version = (row.version ?? 0) + 1;
  };
  const fetchesBefore = x.fetchCalls;
  assert.equal(await uploadA(x), 'failed');
  assert.equal(x.putAttempts, 3, 'el PUT inicial y uno por fusión');
  assert.equal(x.fetchCalls - fetchesBefore, 2, 'un GET por fusión');
  assert.equal(x.puts.length, 0);
  assert.deepEqual(x.state.game.completedGames, ['empatia'], 'lo local no se pierde');
  assert.equal(x.sync.hasUnsyncedChanges(A.id), true);
  // Cuando el otro deja de guardar, el reintento sube.
  x.beforePut = null;
  assert.equal(await uploadA(x), 'uploaded');
  assert.deepEqual(serverGame(x).completedGames, ['empatia']);
});

test('409 y el GET de la fusión falla: fallo sin tocar lo local', async () => {
  const { x, y } = twoDevices();
  await syncA(x);
  await syncA(y);
  finishGame(y, 'empatia');
  assert.equal(await uploadA(y), 'uploaded');
  finishGame(x, 'creatividad');
  x.setFetchFails(true);
  assert.equal(await uploadA(x), 'failed');
  assert.deepEqual(x.state.game.completedGames, ['creatividad']);
  x.setFetchFails(false);
  assert.equal(await uploadA(x), 'uploaded');
  assert.deepEqual([...(serverGame(x).completedGames ?? [])].sort(), ['creatividad', 'empatia']);
});

// Primera sincronización tras recargar (o tras caducar la sesión): la
// base guardada con el estado decide, no el reloj.

test('recarga con respuestas sin subir y la cuenta en la misma versión: se suben', async () => {
  const { x } = twoDevices();
  await syncA(x);
  finishGame(x, 'empatia');
  // Se cierra antes de guardar. Reloj y marca no intervienen.
  const again = reload(x);
  again.unsavedAt = null;
  await syncA(again);
  assert.deepEqual(again.state.game.completedGames, ['empatia']);
  assert.deepEqual(serverGame(again).completedGames, ['empatia']);
  assert.deepEqual(again.puts.map((p) => p.baseVersion), [1]);
  assert.equal(again.sync.hasUnsyncedChanges(A.id), false);
});

test('recarga con respuestas sin subir y la cuenta avanzada por otro dispositivo: se funden', async () => {
  const { x, y } = twoDevices();
  await syncA(x);
  await syncA(y);
  finishGame(x, 'empatia');
  finishGame(y, 'creatividad');
  assert.equal(await uploadA(y), 'uploaded');
  const again = reload(x);
  await syncA(again);
  assert.deepEqual([...again.state.game.completedGames].sort(), ['creatividad', 'empatia']);
  assert.deepEqual([...(serverGame(again).completedGames ?? [])].sort(), ['creatividad', 'empatia']);
  assert.equal(again.sync.isHydratedFor(A.id), true);
  assert.equal(again.sync.hasUnsyncedChanges(A.id), false);
});

test('recarga habiendo cambiado solo la actividad abierta: manda la cuenta, sin subir nada', async () => {
  const { x, y } = twoDevices();
  await syncA(x);
  await syncA(y);
  x.dispatch(updateGameProgress({ currentGameId: 'liderazgo' }));
  finishGame(y, 'creatividad');
  assert.equal(await uploadA(y), 'uploaded');
  const again = reload(x);
  // Ni siquiera con una marca de cambios reciente.
  again.unsavedAt = Date.parse('2026-12-22T10:59:00Z');
  await syncA(again);
  assert.deepEqual(again.state.game.completedGames, ['creatividad']);
  assert.equal(again.puts.length, 0);
});

test('recarga sin cambios locales: carga lo de la cuenta y no sube', async () => {
  const { x, y } = twoDevices();
  await syncA(x);
  await syncA(y);
  finishGame(y, 'creatividad');
  assert.equal(await uploadA(y), 'uploaded');
  const again = reload(x);
  await syncA(again);
  assert.deepEqual(again.state.game.completedGames, ['creatividad']);
  assert.equal(again.puts.length, 0);
  assert.equal(again.syncBase?.version, 2);
});

test('recarga con respuestas sin subir y la subida falla: se conservan, la sesión abre y se reintenta', async () => {
  const { x, y } = twoDevices();
  await syncA(x);
  await syncA(y);
  finishGame(x, 'empatia');
  finishGame(y, 'creatividad');
  assert.equal(await uploadA(y), 'uploaded');
  const again = reload(x);
  again.failNextPuts(2);
  await syncA(again);
  assert.equal(again.state.game.completedGames.includes('empatia'), true, 'la respuesta local no se pierde');
  assert.equal(again.sync.isHydratedFor(A.id), true);
  assert.equal(again.sync.hasUnsyncedChanges(A.id), true);
  // Recarga otra vez con la subida aún pendiente: sigue ahí.
  const third = reload(again);
  third.failNextPuts(1);
  await syncA(third);
  assert.equal(third.state.game.completedGames.includes('empatia'), true);
  assert.equal(await uploadA(third), 'uploaded');
  assert.deepEqual([...(serverGame(third).completedGames ?? [])].sort(), ['creatividad', 'empatia']);
});

test('lo guardado con la sesión caducada no acaba en la cuenta de otra persona', async () => {
  const { x } = twoDevices();
  await syncA(x);
  finishGame(x, 'empatia');
  // La sesión de A caduca; en el mismo dispositivo entra C.
  const next = reload(x);
  seedServerAccount(next, C.id, {
    sessionId: C.id, contactKey: C.contactKey, firstName: C.firstName, lastName: 'E2E',
    email: '', whatsapp: C.whatsapp, jobPreferences: 'Cocina', completed: true,
  });
  (next.server.get(C.id) as ServerProgress).version = 1;
  const contactsC = { email: '', whatsapp: C.whatsapp };
  assert.equal(next.sync.dropForeignLocalState(C.id, C.contactKey, contactsC), true);
  await next.sync.sync(tokenFor(C.id), C.id, C.contactKey, contactsC);
  assert.equal(next.puts.length, 0, 'nada de A sube a la cuenta de C');
  assert.equal(next.state.personal.firstName, C.firstName);
  assert.deepEqual(next.state.game.completedGames, []);
  assert.equal(next.syncBase?.accountId, C.id);
  // Y la cuenta de A sigue como estaba.
  assert.deepEqual(serverGame(next).completedGames ?? [], []);
});

test('la base guardada de otra cuenta nunca se usa', async () => {
  const { x } = twoDevices();
  registerLocal(x, A.id, A.firstName, A.whatsapp);
  finishGame(x, 'empatia');
  x.syncBase = { accountId: C.id, version: 1, digests: { profile: '', preferences: '', cv: '', report: '', games: '' } };
  await syncA(x);
  // Sin base propia ni marca, manda la cuenta.
  assert.deepEqual(x.state.game.completedGames, []);
  assert.equal(x.puts.length, 0);
});

// BAJA 6: una sola cola de subidas.

test('las subidas van en serie: la segunda espera a la primera y sale con su versión', async () => {
  const { x } = twoDevices();
  await syncA(x);
  let release: () => void = () => {};
  x.setPutDelay(new Promise<void>((resolve) => { release = resolve; }));
  finishGame(x, 'empatia');
  const first = uploadA(x);
  await tick();
  finishGame(x, 'creatividad');
  const second = uploadA(x);
  // Y una resincronización con cambios locales también hace cola.
  answerScene(x, 'liderazgo');
  const third = syncA(x);
  let settled = false;
  void x.sync.settled().then(() => { settled = true; });
  await tick();
  assert.equal(x.putAttempts, 1, 'solo una subida en vuelo');
  assert.equal(settled, false);
  release();
  x.setPutDelay(null);
  assert.deepEqual([await first, await second], ['uploaded', 'uploaded']);
  await third;
  await x.sync.settled();
  assert.equal(settled, true);
  assert.deepEqual(x.puts.map((p) => p.baseVersion), [1, 2], 'en orden, sin 409, y sin subida repetida');
  assert.deepEqual(serverGame(x).completedGames, ['empatia', 'creatividad']);
  assert.equal(serverGame(x).gameLogs?.['liderazgo']?.length, 1);
  assert.equal(x.sync.hasUnsyncedChanges(A.id), false);
});

test('un GET que llega después de un guardado posterior no devuelve la evaluación al estado viejo', async () => {
  const { x } = twoDevices();
  await syncA(x);
  x.answerWithStateAtRequest = true;
  let release: () => void = () => {};
  x.setFetchDelay(new Promise<void>((resolve) => { release = resolve; }));
  const pending = syncA(x);
  await tick();
  // Mientras el GET está en vuelo, la persona responde y se guarda.
  finishGame(x, 'empatia');
  assert.equal(await uploadA(x), 'uploaded');
  x.setFetchDelay(null);
  release();
  await pending;
  assert.deepEqual(x.state.game.completedGames, ['empatia'], 'la respuesta sigue aquí');
  assert.deepEqual(serverGame(x).completedGames, ['empatia']);
  assert.equal(x.sync.hasUnsyncedChanges(A.id), false);
});

test('resincronizar sin novedades en ningún lado no toca el estado', async () => {
  const { x } = twoDevices();
  await syncA(x);
  finishGame(x, 'empatia');
  assert.equal(await uploadA(x), 'uploaded');
  const before = { personal: x.state.personal, game: x.state.game };
  await syncA(x);
  await syncA(x);
  assert.equal(x.state.personal, before.personal);
  assert.equal(x.state.game, before.game);
  assert.equal(x.puts.length, 1);
});

test('resincronizar trae lo de la otra pestaña sin cambiar la actividad abierta aquí', async () => {
  const { x, y } = twoDevices();
  await syncA(x);
  await syncA(y);
  x.dispatch(updateGameProgress({ currentGameId: 'empatia' }));
  assert.equal(await uploadA(x), 'uploaded');
  await syncA(y);
  finishGame(y, 'creatividad');
  assert.equal(await uploadA(y), 'uploaded');
  await syncA(x);
  assert.deepEqual(x.state.game.completedGames, ['creatividad']);
  assert.equal(x.state.game.currentGameId, 'empatia');
  assert.equal(x.sync.hasUnsyncedChanges(A.id), false);
});

test('cerrar sesión a media subida: la subida en vuelo no deja estado en el coordinador nuevo', async () => {
  const { x } = twoDevices();
  await syncA(x);
  let release: () => void = () => {};
  x.setPutDelay(new Promise<void>((resolve) => { release = resolve; }));
  finishGame(x, 'empatia');
  const upload = uploadA(x);
  await tick();
  x.sync.reset();
  release();
  x.setPutDelay(null);
  assert.equal(await upload, 'failed');
  assert.equal(x.sync.isHydratedFor(A.id), false);
  assert.equal(x.sync.isIdentityVerifiedFor(A.id), false);
});

test('noteServerVersion: adopta la versión que deja el análisis y el guardado siguiente no choca', async () => {
  const { x } = twoDevices();
  await syncA(x);
  finishGame(x, 'empatia');
  assert.equal(await uploadA(x), 'uploaded');
  // El servidor guarda el informe (POST /api/analyze) y sube la versión.
  const row = x.server.get(A.id) as ServerProgress;
  row.version = 3;
  row.report = { status: 'completado', report: { resumen: 'ok' }, generatedAt: '' };
  x.sync.noteServerVersion(A.id, 3);
  answerScene(x, 'creatividad');
  const fetchesBefore = x.fetchCalls;
  assert.equal(await uploadA(x), 'uploaded');
  assert.equal(x.fetchCalls, fetchesBefore, 'sin 409 ni GET de fusión');
  assert.equal(x.puts[x.puts.length - 1]?.baseVersion, 3);
  assert.equal(x.syncBase?.version, 4);
});

test('noteServerVersion: si no es la versión siguiente, otro guardó entre medias y se funde', async () => {
  const { x, y } = twoDevices();
  await syncA(x);
  await syncA(y);
  finishGame(y, 'empatia');
  assert.equal(await uploadA(y), 'uploaded');
  // X no ha visto la versión 2 de Y; el análisis deja la 3.
  (x.server.get(A.id) as ServerProgress).version = 3;
  x.sync.noteServerVersion(A.id, 3);
  // Valores que no son una versión, o de otra cuenta, se ignoran.
  x.sync.noteServerVersion(A.id, 2.5);
  x.sync.noteServerVersion(C.id, 2);
  finishGame(x, 'creatividad');
  assert.equal(await uploadA(x), 'uploaded');
  assert.deepEqual([...(serverGame(x).completedGames ?? [])].sort(), ['creatividad', 'empatia'], 'lo de Y no se pisa');
});
