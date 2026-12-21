import test from 'node:test';
import assert from 'node:assert/strict';
import { hasRegistrationContact, registrationResumePath } from './registrationResume.ts';

// EV-25: con sesión y contacto guardado, la reanudación del
// registro incompleto es el paso 2, no el paso 1.

test('EV-25 con contacto guardado la reanudación es el paso 2', () => {
  assert.equal(
    registrationResumePath({ firstName: 'Prueba', lastName: 'Dos' }),
    '/register/preferences',
  );
});

test('EV-25 sin contacto guardado la reanudación es el paso 1', () => {
  assert.equal(registrationResumePath({ firstName: '', lastName: '' }), '/register/contact');
  assert.equal(registrationResumePath({}), '/register/contact');
  assert.equal(registrationResumePath({ firstName: 'Prueba' }), '/register/contact');
});

test('EV-25 hasRegistrationContact exige nombre y apellidos no vacíos', () => {
  assert.equal(hasRegistrationContact({ firstName: 'Ana', lastName: 'Prueba' }), true);
  assert.equal(hasRegistrationContact({ firstName: '  ', lastName: 'Prueba' }), false);
  assert.equal(hasRegistrationContact({ firstName: 'Ana', lastName: '' }), false);
});
