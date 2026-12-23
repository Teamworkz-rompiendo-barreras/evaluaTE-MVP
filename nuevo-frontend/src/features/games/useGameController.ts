// nuevo-frontend/src/features/games/useGameController.ts

import { useCallback, useMemo } from 'react';
import type { GameLog, SoftSkill } from '../../types/game';
import { getGameById } from '../../data/games';
import { useAppDispatch, useAppSelector } from '../../app/hooks';
import { updateGameProgress, addGameLog, completeGame } from './gameSlice';
import { saveSoftSkills } from '../personal/personalSlice';
import { levelForScore, scoreGame } from '../../utils/gameScoring';

const COMPLETE_SCENE_ID = 'game-complete';

export const useGameController = () => {
  const dispatch = useAppDispatch();
  const currentGameId = useAppSelector((state) => state.game.currentGameId);
  const allLogs = useAppSelector((state) => state.game.gameLogs);

  // La actividad y la escena actuales salen del estado guardado: la
  // posición es el número de respuestas dadas, así se retoma donde
  // se dejó y abrir una actividad nunca borra lo respondido.
  const currentGame = currentGameId ? getGameById(currentGameId) ?? null : null;
  const gameLogs = useMemo(
    () => (currentGame ? allLogs[currentGame.id] ?? [] : []),
    [currentGame, allLogs],
  );
  const currentSceneIndex = gameLogs.length;
  const currentScene = currentGame?.scenes[currentSceneIndex] ?? null;

  const startGame = useCallback((gameId: string) => {
    if (getGameById(gameId)) {
      dispatch(updateGameProgress({ currentGameId: gameId }));
    }
  }, [dispatch]);

  // Da la actividad por terminada. La puntuación sale de las
  // respuestas guardadas (una por escena puntuable; la práctica y la
  // pantalla final no cuentan): evidencia 0-2 por escena, máximo 10,
  // expresada internamente como 0-100. En el informe solo se muestra
  // la banda.
  const handleCompleteGame = useCallback(() => {
    if (!currentGame) return;
    const score = scoreGame(currentGame, gameLogs).score;
    const level = levelForScore(score);
    dispatch(saveSoftSkills([{ skill: currentGame.softSkill, score, level, confidence: score }]));
    const softSkill: SoftSkill = {
      id: currentGame.id,
      name: currentGame.softSkill,
      description: currentGame.description,
      icon: currentGame.icon,
      color: currentGame.color,
      gameId: currentGame.id,
      level,
      score,
      confidence: score / 100,
      logs: gameLogs,
    };
    dispatch(completeGame({ gameId: currentGame.id, softSkill }));
  }, [currentGame, gameLogs, dispatch]);

  // Guarda la respuesta de la escena actual.
  const completeScene = useCallback((log: GameLog) => {
    if (!currentGame) return;
    dispatch(addGameLog({ gameId: currentGame.id, log }));
    if (currentGame.scenes[currentSceneIndex]?.id === COMPLETE_SCENE_ID) {
      handleCompleteGame();
    }
  }, [currentGame, currentSceneIndex, dispatch, handleCompleteGame]);

  return {
    currentGame,
    currentScene,
    startGame,
    completeScene,
    completeGame: handleCompleteGame,
  };
};
