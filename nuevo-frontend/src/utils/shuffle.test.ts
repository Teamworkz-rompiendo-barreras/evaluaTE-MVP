import test from 'node:test';
import assert from 'node:assert/strict';
import { seededShuffle } from './shuffle.ts';

const items = ['a', 'b', 'c', 'd', 'e', 'f'];

test('seededShuffle: la misma semilla da siempre el mismo orden', () => {
  assert.deepEqual(seededShuffle(items, 'juego:escena'), seededShuffle(items, 'juego:escena'));
});

test('seededShuffle no toca la lista original y conserva todos los elementos', () => {
  const copy = items.slice();
  const shuffled = seededShuffle(items, 'semilla');
  assert.deepEqual(items, copy);
  assert.deepEqual(shuffled.slice().sort(), copy);
});

test('seededShuffle: semillas distintas no dan todas el orden original', () => {
  const orders = new Set<string>();
  for (let i = 0; i < 40; i += 1) orders.add(seededShuffle(items, `escena-${i}`).join(''));
  assert.ok(orders.size > 10, 'se esperan muchos órdenes distintos');
  // Con cuatro opciones, la primera no se queda siempre la primera.
  const firsts = new Set<string>();
  for (let i = 0; i < 40; i += 1) firsts.add(seededShuffle(['a', 'b', 'c', 'd'], `prueba-${i}`)[0] ?? '');
  assert.equal(firsts.size, 4);
});

test('seededShuffle acepta listas vacías y de un elemento', () => {
  assert.deepEqual(seededShuffle([], 'x'), []);
  assert.deepEqual(seededShuffle(['solo'], 'x'), ['solo']);
});
