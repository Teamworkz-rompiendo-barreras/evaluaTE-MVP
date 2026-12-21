import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SYNC_MAX_ATTEMPTS, isSyncRetryExhausted, shouldScheduleSyncRetry,
} from './syncRetry.ts';

// EV-35: la sesión siempre resuelve. Mientras esté pendiente se
// reintenta; agotados los intentos, estado terminal honesto con
// reintento manual, nunca «Comprobando tu sesión…» eterno.

test('EV-35 pendiente sin agotar intentos: se programa reintento', () => {
  assert.equal(shouldScheduleSyncRetry({ pending: true, failed: false, attempts: 0 }), true);
  assert.equal(shouldScheduleSyncRetry({ pending: true, failed: false, attempts: SYNC_MAX_ATTEMPTS - 1 }), true);
});

test('EV-35 intentos agotados: no se programa más y la racha está agotada', () => {
  const state = { pending: true, failed: false, attempts: SYNC_MAX_ATTEMPTS };
  assert.equal(shouldScheduleSyncRetry(state), false);
  assert.equal(isSyncRetryExhausted(state), true);
});

test('EV-35 sesión verificada o ya fallida: no se programa reintento automático', () => {
  assert.equal(shouldScheduleSyncRetry({ pending: false, failed: false, attempts: 0 }), false);
  assert.equal(shouldScheduleSyncRetry({ pending: true, failed: true, attempts: 0 }), false);
  assert.equal(isSyncRetryExhausted({ pending: false, failed: false, attempts: SYNC_MAX_ATTEMPTS }), false);
});
