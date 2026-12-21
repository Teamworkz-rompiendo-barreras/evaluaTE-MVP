import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SYNC_DEADLINE_MS, SYNC_MAX_PASSES, checkStreakDeadline, emptyStreak,
  isSessionUnresolved, markUnresolved, recordUnresolvedPass, recordVerified,
  resetStreakForRetry, shouldScheduleSyncRetry, streakForSub,
} from './syncRetry.ts';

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
  // Identidad sin verificar con sesión de cuenta: sin resolver.
  assert.equal(isSessionUnresolved({ isAccountSession: true, identityVerified: false, accountMatches: true }), true);
  // Cuenta aún sin cargar o de otra cuenta: sin resolver.
  assert.equal(isSessionUnresolved({ isAccountSession: true, identityVerified: true, accountMatches: false }), true);
  // Verificada con su cuenta: resuelta.
  assert.equal(isSessionUnresolved({ isAccountSession: true, identityVerified: true, accountMatches: true }), false);
  // Sin sesión de cuenta no hay racha.
  assert.equal(isSessionUnresolved({ isAccountSession: false, identityVerified: false, accountMatches: false }), false);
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
