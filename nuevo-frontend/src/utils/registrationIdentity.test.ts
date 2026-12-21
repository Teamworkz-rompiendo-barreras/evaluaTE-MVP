import test from 'node:test';
import assert from 'node:assert/strict';
import { isOwnSessionResubmit, shouldResetForNewIdentity } from './registrationIdentity.ts';

// EV-25: el reenvío del paso 1 con sesión propia no reinicia el
// estado, aunque el sessionId local sea legacy o contaminado.

test('EV-25 isOwnSessionResubmit reconoce la sesión de la misma cuenta', () => {
  assert.equal(isOwnSessionResubmit('acc_b', { user_id: 'acc_b', access_token: 'tok' }), true);
  assert.equal(isOwnSessionResubmit('acc_a', { user_id: 'acc_b', access_token: 'tok' }), false);
  assert.equal(isOwnSessionResubmit('acc_b', { user_id: 'acc_b', access_token: null }), false);
  assert.equal(isOwnSessionResubmit(undefined, { user_id: 'acc_b', access_token: 'tok' }), false);
  assert.equal(isOwnSessionResubmit('acc_b', {}), false);
});

test('EV-25 sesión propia con sessionId contaminado no reinicia', () => {
  assert.equal(shouldResetForNewIdentity({
    currentSessionId: 'sesion-temporal-anterior',
    currentContactKey: 'whatsapp:+34600000002',
    newUserId: 'acc_b',
    contactKey: 'whatsapp:+34600000003',
    ownSession: true,
    hasLegacyDataWithoutSession: false,
  }), false);
});

test('EV-25 otra identidad sin sesión propia sí reinicia (EV-23 intacto)', () => {
  assert.equal(shouldResetForNewIdentity({
    currentSessionId: 'acc_a',
    currentContactKey: 'whatsapp:+34600000002',
    newUserId: 'acc_b',
    contactKey: 'whatsapp:+34600000003',
    ownSession: false,
    hasLegacyDataWithoutSession: false,
  }), true);
});

test('EV-25 datos legacy sin sesión reinician solo sin sesión propia', () => {
  assert.equal(shouldResetForNewIdentity({
    currentSessionId: undefined,
    currentContactKey: undefined,
    newUserId: 'acc_b',
    contactKey: 'whatsapp:+34600000003',
    ownSession: false,
    hasLegacyDataWithoutSession: true,
  }), true);
});

test('EV-25 reenvío limpio de la misma identidad no reinicia', () => {
  assert.equal(shouldResetForNewIdentity({
    currentSessionId: 'acc_b',
    currentContactKey: 'whatsapp:+34600000003',
    newUserId: 'acc_b',
    contactKey: 'whatsapp:+34600000003',
    ownSession: false,
    hasLegacyDataWithoutSession: false,
  }), false);
});
