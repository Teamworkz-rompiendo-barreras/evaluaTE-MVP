import test from 'node:test';
import assert from 'node:assert/strict';
import {
  knownAccountForToken, parseKnownAccount, serializeKnownAccount,
} from './accountSession.ts';

// EV-39 (recuperación doble canal, E2E 2026-12-22): C completó
// el paso 1 solo por WhatsApp y preferencias quedó en terminal
// también tras recargar. La cuenta confirmada por el registro
// se adopta y persiste junto al token: la puerta no depende de
// que /me responda en la ráfaga del paso 1 ni tras recargar.

const C = {
  id: 'acc_c',
  email: 'prueba-tres@ejemplo.invalid',
  whatsapp: '+34600000004',
  firstName: 'Prueba Tres',
  lastName: 'E2E',
};

test('EV-39 la cuenta dual confirmada persiste y se recupera para su token', () => {
  const restored = parseKnownAccount(serializeKnownAccount(C));
  assert.deepEqual(restored, C);
  assert.deepEqual(knownAccountForToken(restored, 'acc_c'), C);
});

test('EV-39 una cuenta persistida de otra persona nunca sirve para este token', () => {
  const restored = parseKnownAccount(serializeKnownAccount(C));
  assert.equal(knownAccountForToken(restored, 'acc_a'), null);
  assert.equal(knownAccountForToken(restored, null), null);
  assert.equal(knownAccountForToken(null, 'acc_c'), null);
});

test('EV-39 datos persistidos corruptos o sin id de cuenta se ignoran', () => {
  assert.equal(parseKnownAccount(null), null);
  assert.equal(parseKnownAccount('no-json'), null);
  assert.equal(parseKnownAccount('{"id":"usr_123"}'), null);
  assert.equal(parseKnownAccount('{"email":"a@b.c"}'), null);
});
