import test from 'node:test';
import assert from 'node:assert/strict';
import { logsForGame, restoreGameLogs } from './gameLogsRecovery.ts';
import gameReducer, { hydrateGameState, addGameLog, completeGame } from './gameSlice.ts';

// Caso Aida (2026-12-23): actividad completada, gameLogs borrado
// al reabrir con el código anterior a la #188 y vacío subido a la
// cuenta; la copia en softSkills[].logs sobrevive y debe
// restaurar las respuestas al hidratar y en el modo lectura.

const log = (sceneId: string, selectedOptionId: string) => ({
  sceneId,
  selectedOptionId,
  timeSpent: 1000,
  helpUsed: false,
  adaptations: [],
  timestamp: new Date('2026-12-22T16:00:00Z'),
});

const copia = [
  log('practica', 'practica-a'),
  log('prueba-1', 'a'),
  log('prueba-2', 'b'),
  log('prueba-3', 'c'),
  log('prueba-4', 'd'),
  log('prueba-5', 'a'),
];

const skill = {
  id: 'decision-making',
  name: 'Toma de decisiones',
  description: '',
  icon: '',
  color: '',
  gameId: 'decision-making',
  level: 'medio' as const,
  score: 60,
  confidence: 0.6,
  logs: copia,
};

test('completada con gameLogs borrado: respuestas recuperadas desde softSkills', () => {
  const state = gameReducer(
    undefined,
    hydrateGameState({
      completedGames: ['decision-making'],
      gameLogs: {},
      softSkills: [skill],
    } as never),
  );
  assert.equal(state.gameLogs['decision-making']?.length, 6);
  assert.equal(state.gameLogs['decision-making']?.[1]?.selectedOptionId, 'a');
  // El modo lectura lee lo mismo aunque el estado local no se hidrate.
  assert.equal(
    logsForGame({ gameLogs: {}, softSkills: [skill] }, 'decision-making').length,
    6,
  );
});

test('gameLogs presente manda: la copia no pisa respuestas actuales', () => {
  const actuales = [log('practica', 'otra')];
  const restored = restoreGameLogs({
    gameLogs: { 'decision-making': actuales },
    softSkills: [skill],
  });
  assert.deepEqual(restored['decision-making'], actuales);
});

test('completar → recargar (hidratar el snapshot) → modo lectura con respuestas', () => {
  let state = gameReducer(undefined, { type: '@@init' } as never);
  for (const entry of copia) {
    state = gameReducer(state, addGameLog({ gameId: 'decision-making', log: entry }));
  }
  state = gameReducer(
    state,
    completeGame({ gameId: 'decision-making', score: 60, softSkill: skill }),
  );
  // Snapshot tal como se sube a la cuenta y vuelve al entrar.
  const snapshot = JSON.parse(JSON.stringify(state));
  const reloaded = gameReducer(undefined, hydrateGameState(snapshot));
  assert.deepEqual(reloaded.completedGames, ['decision-making']);
  assert.equal(logsForGame(reloaded, 'decision-making').length, 6);
  assert.equal(logsForGame(reloaded, 'decision-making')[5]?.sceneId, 'prueba-5');
});

test('sin copia ni logs: vacío honesto, sin inventar respuestas', () => {
  assert.deepEqual(logsForGame({ gameLogs: {}, softSkills: [] }, 'empathy'), []);
  assert.deepEqual(restoreGameLogs({ gameLogs: {}, softSkills: [] }), {});
});
