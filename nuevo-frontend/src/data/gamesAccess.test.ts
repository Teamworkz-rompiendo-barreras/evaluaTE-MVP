import test from 'node:test';
import assert from 'node:assert/strict';
import { canOpenGame, games } from './games.ts';
import { GAME_IDS, GAME_NAME_MAP, allGamesCompleted } from '../config/gameNames.ts';

const ids = games.map((game) => game.id);

test('canOpenGame: sin nada hecho solo se abre la primera actividad', () => {
  assert.equal(canOpenGame(ids[0] ?? '', []), true);
  for (const id of ids.slice(1)) assert.equal(canOpenGame(id, []), false, id);
});

test('canOpenGame: cada actividad se abre al terminar la anterior', () => {
  const done = ids.slice(0, 3);
  assert.equal(canOpenGame(ids[3] ?? '', done), true);
  assert.equal(canOpenGame(ids[4] ?? '', done), false);
});

test('canOpenGame: una actividad terminada se puede volver a abrir aunque la anterior se haya reabierto', () => {
  // Se cambió una respuesta de la segunda: deja de estar terminada.
  const done = [ids[0] ?? '', ids[2] ?? ''];
  assert.equal(canOpenGame(ids[2] ?? '', done), true);
  assert.equal(canOpenGame(ids[1] ?? '', done), true);
  assert.equal(canOpenGame(ids[3] ?? '', done), true);
});

test('canOpenGame: una actividad que no existe no se abre', () => {
  assert.equal(canOpenGame('no-existe', ids), false);
  assert.equal(canOpenGame('', ids), false);
});

test('la lista ligera de actividades coincide con las actividades reales y con sus nombres', () => {
  assert.deepEqual([...GAME_IDS], ids);
  for (const id of ids) assert.ok(GAME_NAME_MAP[id], `falta el nombre de ${id}`);
  assert.equal(allGamesCompleted(ids), true);
  assert.equal(allGamesCompleted(ids.slice(1)), false);
  assert.equal(allGamesCompleted([...ids.slice(1), 'otra', 'otra']), false, 'contar no basta: tienen que ser las diez');
});
