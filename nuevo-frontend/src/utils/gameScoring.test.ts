import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { games } from '../data/games.ts';
import { answersForCompletedGames, answersForGame, buildScoringKey, scoreGame } from './gameScoring.ts';
import type { Game, GameLog } from '../types/game.ts';

const KEY_PATH = fileURLToPath(new URL('../../../backend/scoring_key.json', import.meta.url));

const log = (sceneId: string, selectedOptionId?: string): GameLog => ({
  sceneId, selectedOptionId, timeSpent: 0, helpUsed: false, adaptations: [], timestamp: new Date(0),
});

const first = games[0] as Game;
const scored = first.scenes.filter((s) => !s.practice && s.id !== 'game-complete');
const best = (sceneIndex: number) => {
  const scene = scored[sceneIndex]!;
  return [...(scene.options ?? [])].sort((a, b) => b.score - a.score)[0]!.id;
};
const worst = (sceneIndex: number) => {
  const scene = scored[sceneIndex]!;
  return [...(scene.options ?? [])].sort((a, b) => a.score - b.score)[0]!.id;
};

test('la práctica y la pantalla final no puntúan', () => {
  const practice = first.scenes.find((s) => s.practice);
  const logs = [
    ...(practice ? [log(practice.id, practice.options?.[0]?.id)] : []),
    ...scored.map((s, i) => log(s.id, best(i))),
    log('game-complete', 'volver'),
  ];
  const result = scoreGame(first, logs);
  assert.equal(result.answered, scored.length);
  assert.equal(result.total, scored.length);
  assert.equal(result.score, 100);
});

test('cambiar una respuesta puede bajar la puntuación: cuenta la última', () => {
  const allBest = scored.map((s, i) => log(s.id, best(i)));
  const changed = [...allBest, log(scored[0]!.id, worst(0))];
  assert.ok(scoreGame(first, changed).score < scoreGame(first, allBest).score);
  assert.equal(answersForGame(first, changed)[scored[0]!.id], worst(0));
});

test('una opción que no es de la escena vale 0 y no rompe el cálculo', () => {
  const logs = scored.map((s) => log(s.id, 'opcion-de-otra-escena'));
  assert.equal(scoreGame(first, logs).score, 0);
});

test('sin respuestas no hay puntuación', () => {
  assert.deepEqual(scoreGame(first, []), { score: 0, answered: 0, total: scored.length });
  assert.deepEqual(scoreGame(first, undefined), { score: 0, answered: 0, total: scored.length });
});

test('solo se envían al servidor las actividades terminadas', () => {
  const logs = { [first.id]: scored.map((s, i) => log(s.id, best(i))) };
  assert.deepEqual(answersForCompletedGames(games, [], logs), {});
  const sent = answersForCompletedGames(games, [first.id], logs);
  assert.deepEqual(Object.keys(sent), [first.id]);
  assert.equal(Object.keys(sent[first.id]!).length, scored.length);
});

test('la clave de puntuación del servidor coincide con las situaciones', () => {
  const expected = JSON.stringify(buildScoringKey(games), null, 2) + '\n';
  if (process.env['UPDATE_SCORING_KEY'] === '1') {
    writeFileSync(KEY_PATH, expected);
  }
  const stored = readFileSync(KEY_PATH, 'utf8');
  assert.equal(
    stored, expected,
    'backend/scoring_key.json no coincide con data/games.ts. Regenera con: UPDATE_SCORING_KEY=1 npx tsx --test src/utils/gameScoring.test.ts',
  );
});

test('en cada escena puntuable hay una opción de máxima evidencia', () => {
  for (const game of games) {
    for (const scene of game.scenes.filter((s) => !s.practice && s.id !== 'game-complete')) {
      const scores = (scene.options ?? []).map((o) => o.score);
      assert.ok(scores.includes(100), `${game.id}/${scene.id} sin opción de máxima evidencia`);
    }
  }
});
