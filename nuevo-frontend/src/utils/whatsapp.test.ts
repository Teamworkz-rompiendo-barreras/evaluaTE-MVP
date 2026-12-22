import test from 'node:test';
import assert from 'node:assert/strict';
import { isValidWhatsapp, normalizeWhatsapp } from './whatsapp.ts';

test('9 dígitos españoles sin prefijo se normalizan a +34', () => {
  assert.equal(normalizeWhatsapp('600000000'), '+34600000000');
  assert.equal(normalizeWhatsapp('600 000 000'), '+34600000000');
  assert.equal(normalizeWhatsapp(' 612-34-56-78 '), '+34612345678');
  assert.ok(isValidWhatsapp('600000000'));
});

test('con +34 y con 0034 da el mismo número canónico', () => {
  assert.equal(normalizeWhatsapp('+34 600 000 000'), '+34600000000');
  assert.equal(normalizeWhatsapp('0034 600 000 000'), '+34600000000');
  assert.equal(normalizeWhatsapp('34600000000'), '+34600000000');
});

test('otro prefijo internacional se respeta', () => {
  assert.equal(normalizeWhatsapp('+351 912 345 678'), '+351912345678');
  assert.equal(normalizeWhatsapp('00351 912345678'), '+351912345678');
  assert.ok(isValidWhatsapp('+351912345678'));
});

test('rechaza números incompletos o no reconocidos', () => {
  assert.equal(isValidWhatsapp('60000'), false);
  assert.equal(isValidWhatsapp('123456789'), false);
  assert.equal(isValidWhatsapp(''), false);
  assert.equal(normalizeWhatsapp(''), '');
});
