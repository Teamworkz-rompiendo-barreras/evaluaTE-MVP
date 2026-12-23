import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SYNC_DEADLINE_MS, SYNC_MAX_PASSES, checkStreakDeadline, emptyStreak,
  isGateBlocked, markUnresolved, uploadRetryDelay, parsePersistedStreak,
  recordUnresolvedPass, recordVerified, resetStreakForRetry, restoreStreak,
  serializeStreak, shouldScheduleSyncRetry, streakForSub,
} from './syncRetry.ts';
import { createAccountSync } from './accountSync.ts';
import {
  personalSlice, resetPersonalState, startSession,
} from '../features/personal/personalSlice.ts';
import gameReducer, { resetGameState } from '../features/games/gameSlice.ts';
import progressReducer, { resetProgressState } from '../features/progress/progressSlice.ts';

// EV-35: la sesión siempre resuelve. Mientras esté pendiente se
// reintenta; agotados los intentos, estado terminal honesto con
// reintento manual, nunca «Comprobando tu sesión…» eterno.
//
// EV-36: contar ticks no garantiza el terminal (throttling de
// pestaña en segundo plano: ~1 tick/min) y el contador se
// reiniciaba con parpadeos de syncPending. La racha cuenta pases
// completados y un plazo de reloj, y solo la reinician la
// verificación, el reintento manual o el cambio de cuenta.

test('EV-36 sesión sin resolver: la puerta bloqueada entra en reintentos aunque syncPending sea false', () => {
  const open = { loading: false, syncPending: false };
  // Identidad sin verificar con sesión de cuenta: sin resolver.
  assert.equal(isGateBlocked({ ...open, isAccountSession: true, identityVerified: false, accountMatches: true }), true);
  // Cuenta aún sin cargar o de otra cuenta: sin resolver.
  assert.equal(isGateBlocked({ ...open, isAccountSession: true, identityVerified: true, accountMatches: false }), true);
  // Verificada con su cuenta: resuelta.
  assert.equal(isGateBlocked({ ...open, isAccountSession: true, identityVerified: true, accountMatches: true }), false);
  // Sin sesión de cuenta no hay racha.
  assert.equal(isGateBlocked({ ...open, isAccountSession: false, identityVerified: false, accountMatches: false }), false);
});

test('EV-36 pases completados sin verificar agotan la racha', () => {
  let streak = markUnresolved(emptyStreak(), 'acc_a', 1000);
  for (let i = 0; i < SYNC_MAX_PASSES - 1; i += 1) {
    streak = recordUnresolvedPass(streak, 'acc_a', 1000 + i);
    assert.equal(streak.failed, false);
  }
  streak = recordUnresolvedPass(streak, 'acc_a', 2000);
  assert.equal(streak.passes, SYNC_MAX_PASSES);
  assert.equal(streak.failed, true);
});

test('EV-36 el plazo de reloj agota la racha aunque lleguen pocos pases (throttling)', () => {
  // Pestaña en segundo plano: ticks cada ~60 s, pases escasos.
  let streak = markUnresolved(emptyStreak(), 'acc_a', 0);
  streak = recordUnresolvedPass(streak, 'acc_a', 60000);
  assert.equal(streak.passes, 1);
  assert.equal(streak.failed, true);
  assert.ok(60000 >= SYNC_DEADLINE_MS);
});

test('EV-36 el plazo se comprueba sin pase nuevo (tick o vuelta a visible)', () => {
  const streak = markUnresolved(emptyStreak(), 'acc_a', 0);
  assert.equal(checkStreakDeadline(streak, SYNC_DEADLINE_MS - 1).failed, false);
  assert.equal(checkStreakDeadline(streak, SYNC_DEADLINE_MS).failed, true);
  // Sin racha marcada no hay plazo que cumplir.
  assert.equal(checkStreakDeadline(emptyStreak(), SYNC_DEADLINE_MS * 10).failed, false);
});

test('EV-36 la racha no se reinicia por parpadeos: solo verificación, reintento manual o cambio de cuenta', () => {
  let streak = markUnresolved(emptyStreak(), 'acc_a', 0);
  streak = recordUnresolvedPass(streak, 'acc_a', 4000);
  streak = recordUnresolvedPass(streak, 'acc_a', 8000);
  // Marcar de nuevo (p. ej. otra load) no reinicia ni el plazo ni los pases.
  streak = markUnresolved(streak, 'acc_a', 12000);
  assert.equal(streak.unresolvedSince, 0);
  assert.equal(streak.passes, 2);
  // La misma cuenta conserva la racha.
  assert.equal(streakForSub(streak, 'acc_a'), streak);
  // Otra cuenta empieza su propia racha.
  const other = streakForSub(streak, 'acc_c');
  assert.equal(other.passes, 0);
  assert.equal(other.unresolvedSince, null);
  // Verificar cierra la racha.
  const verified = recordVerified(streak, 'acc_a');
  assert.equal(verified.passes, 0);
  assert.equal(verified.unresolvedSince, null);
  assert.equal(verified.failed, false);
  // El reintento manual abre una racha nueva con plazo desde ahora.
  const retry = resetStreakForRetry('acc_a', 99999);
  assert.equal(retry.passes, 0);
  assert.equal(retry.unresolvedSince, 99999);
  assert.equal(retry.failed, false);
});

test('EV-36 se programa reintento solo con sesión sin resolver y racha viva', () => {
  const streak = markUnresolved(emptyStreak(), 'acc_a', 0);
  assert.equal(shouldScheduleSyncRetry(streak, true), true);
  assert.equal(shouldScheduleSyncRetry(streak, false), false);
  assert.equal(shouldScheduleSyncRetry({ ...streak, failed: true }, true), false);
});

// EV-37 (segunda cuenta colgada, E2E 2026-12-22): la primera
// cuenta entra y la segunda se queda en «Comprobando tu
// sesión…» sin estado terminal, ni tras recargar. Dos agujeros:
// la puerta bloqueaba por estados fuera de la maquinaria
// (loading/syncPending con identidad verificada) y la recarga
// reiniciaba el plazo desde cero.

test('EV-37 todo estado que bloquea la puerta entra en la maquinaria', () => {
  const base = {
    isAccountSession: true, loading: false, syncPending: false,
    identityVerified: true, accountMatches: true,
  };
  assert.equal(isGateBlocked(base), false);
  // syncPending con identidad verificada: antes fuera de la racha.
  assert.equal(isGateBlocked({ ...base, syncPending: true }), true);
  // loading con todo lo demás resuelto: antes fuera de la racha.
  assert.equal(isGateBlocked({ ...base, loading: true }), true);
  assert.equal(isGateBlocked({ ...base, identityVerified: false }), true);
  assert.equal(isGateBlocked({ ...base, accountMatches: false }), true);
  // Sin sesión de cuenta la puerta no bloquea por sesión.
  assert.equal(isGateBlocked({ ...base, isAccountSession: false, syncPending: true }), false);
});

test('EV-37 el plazo sobrevive a la recarga: no empieza de cero', () => {
  const streak = markUnresolved(emptyStreak(), 'acc_c', 1000);
  const persisted = parsePersistedStreak(serializeStreak(streak));
  // Recarga a los 30 s: la racha restaurada conserva el inicio.
  const restored = restoreStreak(persisted, 'acc_c', 31000);
  assert.equal(restored.unresolvedSince, 1000);
  assert.equal(restored.failed, false);
  // Recarga tras el plazo: terminal en la primera comprobación.
  const late = restoreStreak(persisted, 'acc_c', 1000 + SYNC_DEADLINE_MS);
  assert.equal(late.failed, true);
  // Otra cuenta no hereda el plazo.
  const other = restoreStreak(persisted, 'acc_a', 31000);
  assert.equal(other.unresolvedSince, 31000);
  // Un inicio caducado (sesión de otro día) no se restaura.
  const stale = restoreStreak(persisted, 'acc_c', 1000 + 11 * 60 * 1000);
  assert.equal(stale.unresolvedSince, 1000 + 11 * 60 * 1000);
  assert.equal(stale.failed, false);
  // Sin persistido o corrupto: racha nueva.
  assert.equal(restoreStreak(null, 'acc_c', 5000).unresolvedSince, 5000);
  assert.equal(parsePersistedStreak('no-json'), null);
  assert.equal(serializeStreak(emptyStreak()), null);
});

test('EV-37 secuencia dos cuentas: la segunda resuelve o llega al terminal, también tras recargar', async () => {
  const state = {
    personal: personalSlice.getInitialState(),
    game: gameReducer(undefined, { type: '@@init' }),
    progress: progressReducer(undefined, { type: '@@init' }),
  };
  const dispatch = (action: { type: string; payload?: unknown }) => {
    const slice = action.type.split('/')[0];
    if (slice === 'personal') state.personal = personalSlice.reducer(state.personal, action as never);
    if (slice === 'game') state.game = gameReducer(state.game as never, action as never);
    if (slice === 'progress') state.progress = progressReducer(state.progress, action as never);
    return action;
  };
  const snapshotFor = (accountId: string, firstName: string, whatsapp: string) => ({
    progress: {
      personal: {
        sessionId: accountId, firstName, lastName: 'E2E', email: '', whatsapp,
        contactKey: `whatsapp:${whatsapp}`, jobPreferences: { areas: ['Administración'] },
        completed: true,
      },
      game: { currentGameId: null, completedGames: [], gameLogs: {}, softSkills: [], adaptations: [] },
      completedGames: [],
    },
    cv: { cvFile: null, cvAnalysis: null },
    report: null,
    updated_at: null,
  });
  const server = new Map([
    ['acc_a', snapshotFor('acc_a', 'Prueba Login', '+34600000002')],
    ['acc_c', snapshotFor('acc_c', 'Prueba Tres', '+34600000004')],
  ]);
  let fetchFails = false;
  const sync = createAccountSync({
    fetchProgress: async (token) => {
      if (fetchFails) return null;
      return server.get(token.replace('tok-', '')) ?? null;
    },
    putProgress: async () => ({ status: 'ok', version: null }),
    dispatch: dispatch as never,
    getState: () => state as never,
    resetLocalEvaluation: () => {
      dispatch(resetPersonalState());
      dispatch(resetGameState());
      dispatch(resetProgressState());
    },
    adoptLocalIdentity: (accountId) => {
      dispatch(startSession({ sessionId: accountId, contactKey: '' }));
    },
    logIncident: () => {},
  });

  // Primera cuenta (A): entra y verifica.
  await sync.sync('tok-acc_a', 'acc_a', 'whatsapp:+34600000002', { email: '', whatsapp: '+34600000002' });
  assert.equal(sync.isIdentityVerifiedFor('acc_a'), true);
  assert.equal(state.personal.firstName, 'Prueba Login');

  // Cierre de sesión y segunda cuenta (C) con el servidor sin
  // resolver: la puerta bloquea y la racha corre desde la entrada.
  sync.reset();
  dispatch(resetPersonalState());
  dispatch(resetGameState());
  dispatch(resetProgressState());
  fetchFails = true;
  let streak = restoreStreak(null, 'acc_c', 0);
  await sync.sync('tok-acc_c', 'acc_c', 'whatsapp:+34600000004', { email: '', whatsapp: '+34600000004' });
  assert.equal(sync.isIdentityVerifiedFor('acc_c'), false);
  assert.equal(state.personal.firstName, '');
  streak = recordUnresolvedPass(streak, 'acc_c', 4000);
  assert.equal(streak.failed, false);

  // Recarga durante la espera: el plazo continúa, no se reinicia.
  const persisted = parsePersistedStreak(serializeStreak(streak));
  streak = restoreStreak(persisted, 'acc_c', 30000);
  assert.equal(streak.unresolvedSince, 0);
  await sync.sync('tok-acc_c', 'acc_c', 'whatsapp:+34600000004', { email: '', whatsapp: '+34600000004' });
  streak = recordUnresolvedPass(streak, 'acc_c', SYNC_DEADLINE_MS);
  assert.equal(streak.failed, true);

  // El servidor vuelve y el reintento manual entra con solo sus datos.
  fetchFails = false;
  streak = resetStreakForRetry('acc_c', SYNC_DEADLINE_MS + 1000);
  await sync.sync('tok-acc_c', 'acc_c', 'whatsapp:+34600000004', { email: '', whatsapp: '+34600000004' });
  assert.equal(sync.isIdentityVerifiedFor('acc_c'), true);
  assert.equal(state.personal.firstName, 'Prueba Tres');
  assert.equal(state.personal.whatsapp, '+34600000004');
  assert.equal(isGateBlocked({
    isAccountSession: true, loading: false, syncPending: false,
    identityVerified: true, accountMatches: true,
  }), false);
});

test('reintentos de guardado: la espera crece y tiene tope', () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 50].map(uploadRetryDelay), [5000, 10000, 20000, 40000, 60000, 60000, 60000]);
  // Un contador raro no da una espera nula ni negativa.
  assert.equal(uploadRetryDelay(0), 5000);
  assert.equal(uploadRetryDelay(-3), 5000);
});
