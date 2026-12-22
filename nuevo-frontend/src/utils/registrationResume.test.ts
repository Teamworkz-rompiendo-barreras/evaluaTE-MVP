import test from 'node:test';
import assert from 'node:assert/strict';
import { accountContactToSeed, hasRegistrationContact, registrationResumePath } from './registrationResume.ts';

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

// EV-41: con sesión verificada y estado local vacío, el contacto
// guardado en la cuenta siembra el paso 1 en vez de pedirlo otra vez.

test('EV-41 estado local vacío se completa desde la cuenta', () => {
  assert.deepEqual(
    accountContactToSeed(
      { firstName: '', lastName: '', email: '', whatsapp: '' },
      { firstName: 'Ana', lastName: 'Prueba', email: 'ana@correo.com', whatsapp: null },
    ),
    { firstName: 'Ana', lastName: 'Prueba', email: 'ana@correo.com', whatsapp: '' },
  );
});

test('EV-41 no se pisa un contacto local ya completo', () => {
  assert.equal(
    accountContactToSeed(
      { firstName: 'Ana', lastName: 'Prueba', email: 'ana@correo.com', whatsapp: '' },
      { firstName: 'Ana', lastName: 'Prueba', email: 'ana@correo.com', whatsapp: null },
    ),
    null,
  );
});

test('EV-41 un correo local que contradice el de la cuenta no se mezcla', () => {
  assert.equal(
    accountContactToSeed(
      { firstName: '', lastName: '', email: 'otra@correo.com', whatsapp: '' },
      { firstName: 'Ana', lastName: 'Prueba', email: 'ana@correo.com', whatsapp: null },
    ),
    null,
  );
});

test('EV-41 cuenta antigua solo-WhatsApp siembra nombre y teléfono, correo en blanco', () => {
  assert.deepEqual(
    accountContactToSeed(
      {},
      { firstName: 'Ana', lastName: 'Prueba', email: null, whatsapp: '+34600000003' },
    ),
    { firstName: 'Ana', lastName: 'Prueba', email: '', whatsapp: '+34600000003' },
  );
});
