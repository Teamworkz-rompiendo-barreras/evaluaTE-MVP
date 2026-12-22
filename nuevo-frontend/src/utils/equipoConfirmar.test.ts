import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeConfirmCode, normalizeWhatsapp, validateEquipoForm, outcomeForResponse } from './equipoConfirmar.ts';

test('normalizeWhatsapp quita espacios y guiones', () => {
  assert.equal(normalizeWhatsapp(' +34 600-000 003 '), '+34600000003');
});

test('validateEquipoForm exige clave, WhatsApp válido y código de 6 dígitos', () => {
  const errors = validateEquipoForm('', '123', '123');
  assert.ok(errors.token);
  assert.ok(errors.whatsapp);
  assert.ok(errors.code);
});

test('validateEquipoForm acepta un formulario completo y válido', () => {
  assert.deepEqual(validateEquipoForm('clave-equipo', '+34 600 000 003', '449106'), {});
  assert.deepEqual(validateEquipoForm('clave-equipo', '600 000 003', '449106'), {});
});

test('EV-26 normalizeConfirmCode acepta acceso y registro y normaliza al pegar', () => {
  assert.equal(normalizeConfirmCode('449106'), '449106');
  assert.equal(normalizeConfirmCode(' 449 106 '), '449106');
  assert.equal(normalizeConfirmCode('EV-0SKUGJ'), 'EV-0SKUGJ');
  assert.equal(normalizeConfirmCode('ev-0skugj'), 'EV-0SKUGJ');
  assert.equal(normalizeConfirmCode('EV0SKUGJ'), 'EV-0SKUGJ');
  assert.equal(normalizeConfirmCode(' ev 0skugj '), 'EV-0SKUGJ');
});

test('EV-26 normalizeConfirmCode rechaza formatos no reconocidos', () => {
  assert.equal(normalizeConfirmCode(''), null);
  assert.equal(normalizeConfirmCode('123'), null);
  assert.equal(normalizeConfirmCode('1234567'), null);
  assert.equal(normalizeConfirmCode('EV-123'), null);
  assert.equal(normalizeConfirmCode('EV-0SKUGJX'), null);
  assert.equal(normalizeConfirmCode('ABCDEF'), null);
  assert.equal(normalizeConfirmCode('EV-0SKU!J'), null);
});

test('EV-26 validateEquipoForm acepta el código de registro EV- en minúsculas', () => {
  assert.deepEqual(validateEquipoForm('clave-equipo', '+34 600 000 004', 'ev-0skugj'), {});
  const errors = validateEquipoForm('clave-equipo', '+34 600 000 004', 'EV-123');
  assert.ok(errors.code);
  assert.match(errors.code ?? '', /EV-/);
});

test('outcomeForResponse traduce verificado, clave inválida y código caducado', () => {
  assert.equal(outcomeForResponse(200, { status: 'verificado' }).kind, 'verificado');
  assert.equal(outcomeForResponse(403, { detail: 'No autorizado.' }).kind, 'clave-invalida');
  const caducado = outcomeForResponse(401, {
    detail: { errors: { code: 'El código no es válido o ha caducado.' } },
  });
  assert.equal(caducado.kind, 'codigo-invalido');
  assert.match(caducado.message, /caducado/);
  assert.equal(outcomeForResponse(503, {}).kind, 'no-disponible');
});
