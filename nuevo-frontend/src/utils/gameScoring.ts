// Puntuación de una actividad a partir de las respuestas guardadas.
//
// La puntuación sale siempre de las respuestas (una por escena), no
// de un valor guardado aparte: así «Cambiar mi respuesta» cuenta de
// verdad, tanto si sube como si baja, y el servidor puede recalcular
// lo mismo con las mismas respuestas (backend/scoring_key.json).

import type { Game, GameLog } from '../types/game';

export interface GameScore {
  /** Media 0-100 de las situaciones puntuables respondidas. */
  score: number;
  /** Escenas puntuables con respuesta. */
  answered: number;
  /** Escenas puntuables de la actividad. */
  total: number;
}

export type GameAnswers = Record<string, Record<string, string>>;

const isScored = (scene: { id: string; practice?: boolean }) =>
  !scene.practice && scene.id !== 'game-complete';

/** Última respuesta de cada escena puntuable: { sceneId: optionId }. */
export function answersForGame(game: Game, logs: readonly GameLog[] | undefined): Record<string, string> {
  const scored = new Set(game.scenes.filter(isScored).map((s) => s.id));
  const answers: Record<string, string> = {};
  for (const log of logs ?? []) {
    if (log && scored.has(log.sceneId) && log.selectedOptionId) {
      answers[log.sceneId] = log.selectedOptionId;
    }
  }
  return answers;
}

export function scoreGame(game: Game, logs: readonly GameLog[] | undefined): GameScore {
  const answers = answersForGame(game, logs);
  const scoredScenes = game.scenes.filter(isScored);
  let sum = 0;
  let answered = 0;
  for (const scene of scoredScenes) {
    const optionId = answers[scene.id];
    if (!optionId) continue;
    answered += 1;
    const option = scene.options?.find((o) => o.id === optionId);
    sum += option?.score || 0;
  }
  return {
    score: scoredScenes.length > 0 ? Math.round(sum / scoredScenes.length) : 0,
    answered,
    total: scoredScenes.length,
  };
}

export function levelForScore(score: number): 'bajo' | 'medio' | 'alto' {
  if (score < 50) return 'bajo';
  if (score < 80) return 'medio';
  return 'alto';
}

/** Respuestas de todas las actividades terminadas, para el servidor. */
export function answersForCompletedGames(
  allGames: readonly Game[],
  completedGames: readonly string[] | undefined,
  gameLogs: Record<string, GameLog[]> | undefined,
): GameAnswers {
  const done = new Set(completedGames ?? []);
  const result: GameAnswers = {};
  for (const game of allGames) {
    if (!done.has(game.id)) continue;
    const answers = answersForGame(game, gameLogs?.[game.id]);
    if (Object.keys(answers).length > 0) result[game.id] = answers;
  }
  return result;
}

/**
 * Clave de puntuación que usa el servidor: por actividad, la
 * competencia y la evidencia (0-100) de cada opción de cada escena
 * puntuable. Se guarda en backend/scoring_key.json y un test
 * comprueba que coincide con las situaciones.
 */
export function buildScoringKey(allGames: readonly Game[]) {
  const key: Record<string, { skill: string; scenes: Record<string, Record<string, number>> }> = {};
  for (const game of allGames) {
    const scenes: Record<string, Record<string, number>> = {};
    for (const scene of game.scenes.filter(isScored)) {
      const options: Record<string, number> = {};
      for (const option of scene.options ?? []) options[option.id] = option.score || 0;
      scenes[scene.id] = options;
    }
    key[game.id] = { skill: game.softSkill, scenes };
  }
  return key;
}
