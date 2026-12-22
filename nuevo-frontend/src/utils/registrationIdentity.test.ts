import test from 'node:test';
import assert from 'node:assert/strict';
import { contactFormResetAction, isOwnSessionResubmit, shouldKeepLocalStateOnResubmit, shouldResetForNewIdentity, shouldShowPreviousSessionBanner, latchPreviousSessionBanner } from './registrationIdentity.ts';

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

test('EV-34 el reenvío propio conserva solo el estado cuyo contacto coincide', () => {
  // Estado propio de B (contacto en los campos): se conserva.
  assert.equal(shouldKeepLocalStateOnResubmit({
    ownSession: true, currentEmail: '', currentWhatsapp: '+34600000003',
    email: '', whatsapp: '+34600000003',
  }), true);
  // Estado sellado de A bajo la sesión de C: no se conserva,
  // aunque el reenvío sea con sesión propia de C.
  assert.equal(shouldKeepLocalStateOnResubmit({
    ownSession: true, currentEmail: '', currentWhatsapp: '+34600000002',
    email: 'prueba-tres@ejemplo.invalid', whatsapp: '+34600000004',
  }), false);
  // Sin sesión propia nunca se conserva.
  assert.equal(shouldKeepLocalStateOnResubmit({
    ownSession: false, currentEmail: '', currentWhatsapp: '+34600000003',
    email: '', whatsapp: '+34600000003',
  }), false);
  // Cuenta dual: coincidir en un canal sin contradecir conserva.
  assert.equal(shouldKeepLocalStateOnResubmit({
    ownSession: true, currentEmail: 'prueba-tres@ejemplo.invalid', currentWhatsapp: '+34600000004',
    email: '', whatsapp: '+34600000004',
  }), true);
});

test('EV-29 el aviso de sesión anterior nunca se ofrece con sesión de cuenta válida', () => {
  assert.equal(shouldShowPreviousSessionBanner({
    hasAccountToken: true, hasPreviousSessionData: true, dismissed: false, recoveryNeeded: false,
  }), false, 'con cuenta identificada no hay «Empezar de nuevo» que descarte su sesión');
  assert.equal(shouldShowPreviousSessionBanner({
    hasAccountToken: false, hasPreviousSessionData: true, dismissed: false, recoveryNeeded: false,
  }), true, 'sin sesión de cuenta el aviso protege el dispositivo compartido');
  assert.equal(shouldShowPreviousSessionBanner({
    hasAccountToken: false, hasPreviousSessionData: true, dismissed: true, recoveryNeeded: false,
  }), false);
  assert.equal(shouldShowPreviousSessionBanner({
    hasAccountToken: false, hasPreviousSessionData: false, dismissed: false, recoveryNeeded: false,
  }), false);
  assert.equal(shouldShowPreviousSessionBanner({
    hasAccountToken: false, hasPreviousSessionData: true, dismissed: false, recoveryNeeded: true,
  }), false, 'en recuperación manda el aviso de recuperación');
});

// EV-35: el formulario del paso 1 no se vacía cuando la
// identidad probada parpadea (un pase de sincronización sin
// verificar): lo escrito por la persona se conserva. Solo otra
// cuenta distinta probada sustituye los valores en pantalla.

test('EV-35 perder la identidad con el formulario tocado conserva lo escrito', () => {
  assert.equal(contactFormResetAction({ prevOwner: 'acc_c', nextOwner: null, isDirty: true }), 'keep');
  assert.equal(contactFormResetAction({ prevOwner: null, nextOwner: 'acc_c', isDirty: true }), 'keep',
    'recuperar la identidad tampoco pisa lo que la persona está escribiendo');
});

test('EV-35 sin tocar el formulario, ganar identidad prerrellena y perderla vacía', () => {
  assert.equal(contactFormResetAction({ prevOwner: null, nextOwner: 'acc_c', isDirty: false }), 'reset-prefill');
  assert.equal(contactFormResetAction({ prevOwner: 'acc_c', nextOwner: null, isDirty: false }), 'reset-empty');
});

test('EV-35 otra cuenta distinta probada sustituye los valores aunque esté tocado', () => {
  assert.equal(contactFormResetAction({ prevOwner: 'acc_a', nextOwner: 'acc_c', isDirty: true }), 'reset-prefill');
  assert.equal(contactFormResetAction({ prevOwner: 'acc_c', nextOwner: 'acc_c', isDirty: true }), 'keep');
});

test('la elección de sesión anterior no desaparece cuando la sincronización termina', () => {
  // Secuencia del feedback: estado previo en el dispositivo, la
  // ventana se muestra; la sync completa (descarta/hidrata el
  // estado local o verifica identidad) y la condición en vivo
  // pasa a false. La elección debe permanecer hasta elegir.
  let shown = latchPreviousSessionBanner(false, shouldShowPreviousSessionBanner({
    hasAccountToken: false, hasPreviousSessionData: true, dismissed: false, recoveryNeeded: false,
  }), false);
  assert.equal(shown, true, 'con estado previo se ofrece la elección');
  shown = latchPreviousSessionBanner(shown, shouldShowPreviousSessionBanner({
    hasAccountToken: true, hasPreviousSessionData: false, dismissed: false, recoveryNeeded: false,
  }), false);
  assert.equal(shown, true, 'la sync no desmonta la elección sin que la persona elija');
  shown = latchPreviousSessionBanner(shown, shouldShowPreviousSessionBanner({
    hasAccountToken: false, hasPreviousSessionData: false, dismissed: false, recoveryNeeded: true,
  }), false);
  assert.equal(shown, true, 'ni la recuperación la pisa una vez mostrada');
  shown = latchPreviousSessionBanner(shown, false, true);
  assert.equal(shown, false, 'solo desaparece cuando la persona elige');
});

test('sin estado previo la elección nunca aparece por el latch', () => {
  assert.equal(latchPreviousSessionBanner(false, false, false), false);
});
