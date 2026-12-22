import test from 'node:test';
import assert from 'node:assert/strict';
import { shouldStartGame } from './gameNavigation.ts';

// EV-42: «Siguiente actividad» avanza a la primera: si la ruta ya
// es la actividad siguiente pero en pantalla sigue la anterior,
// hay que arrancar la de la ruta.

test('EV-42 ruta de la siguiente actividad con la anterior en pantalla arranca la nueva', () => {
  assert.equal(shouldStartGame('actividad-5', 'actividad-4'), true);
});

test('EV-42 sin actividad en pantalla arranca la de la ruta', () => {
  assert.equal(shouldStartGame('actividad-5', null), true);
  assert.equal(shouldStartGame('actividad-5', undefined), true);
});

test('EV-42 la actividad de la ruta ya en pantalla no se reinicia', () => {
  assert.equal(shouldStartGame('actividad-5', 'actividad-5'), false);
});

test('EV-42 sin ruta no se arranca nada', () => {
  assert.equal(shouldStartGame(undefined, 'actividad-4'), false);
  assert.equal(shouldStartGame(undefined, null), false);
});
