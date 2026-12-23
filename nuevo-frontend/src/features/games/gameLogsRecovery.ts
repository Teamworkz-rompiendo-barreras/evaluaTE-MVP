import type { GameLog, SoftSkill } from '../../types/game.ts';

/**
 * Recuperación de respuestas (feedback 2026-12-23, caso Aida):
 * el código anterior a la PR #188 borraba `gameLogs` al reabrir
 * una actividad y la sincronización subía ese vacío a la cuenta,
 * pero la copia guardada al completar dentro de
 * `softSkills[].logs` sobrevivía. Estas funciones restauran las
 * respuestas desde esa copia cuando faltan, sin pisar nunca las
 * que ya estén en `gameLogs`.
 */
export interface GameLogsSource {
  gameLogs?: Record<string, GameLog[]> | null;
  softSkills?: SoftSkill[] | null;
}

function validLogs(logs: unknown): GameLog[] {
  if (!Array.isArray(logs)) return [];
  return logs.filter(
    (log): log is GameLog =>
      Boolean(log) && typeof log === 'object' &&
      typeof (log as GameLog).sceneId === 'string',
  );
}

/** Respuestas de una actividad: gameLogs y, si faltan, la copia de softSkills. */
export function logsForGame(state: GameLogsSource, gameId: string): GameLog[] {
  const own = validLogs(state.gameLogs?.[gameId]);
  if (own.length > 0) return own;
  const skill = (state.softSkills ?? []).find(
    (s) => s && (s.id === gameId || s.gameId === gameId),
  );
  return validLogs(skill?.logs);
}

/**
 * gameLogs completado con las copias de softSkills donde falten.
 * Al hidratar con esto, la siguiente sincronización deja la base
 * de datos coherente y la cuenta queda reparada al entrar.
 */
export function restoreGameLogs(state: GameLogsSource): Record<string, GameLog[]> {
  const restored: Record<string, GameLog[]> = { ...(state.gameLogs ?? {}) };
  for (const skill of state.softSkills ?? []) {
    const gameId = skill?.gameId || skill?.id;
    if (!gameId) continue;
    if (validLogs(restored[gameId]).length === 0) {
      const copy = validLogs(skill.logs);
      if (copy.length > 0) restored[gameId] = copy;
    }
  }
  return restored;
}
