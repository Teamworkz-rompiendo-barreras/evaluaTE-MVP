import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeWhatsapp, validateEquipoForm, outcomeForResponse } from './equipoConfirmar.ts';

test('normalizeWhatsapp quita espacios y guiones', () => {
  assert.equal(normalizeWhatsapp(' +34 600-000 003 '), '+34600000003');
});

test('validateEquipoForm exige clave, WhatsApp internacional y código de 6 dígitos', () => {
  const errors = validateEquipoForm('', '600000003', '123');
  assert.ok(errors.token);
  assert.ok(errors.whatsapp);
  assert.ok(errors.code);
});

test('validateEquipoForm acepta un formulario completo y válido', () => {
  assert.deepEqual(validateEquipoForm('clave-equipo', '+34 600 000 003', '449106'), {});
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
