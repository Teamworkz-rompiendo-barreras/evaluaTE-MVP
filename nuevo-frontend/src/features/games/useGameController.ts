// nuevo-frontend/src/features/games/useGameController.ts

import { useCallback, useMemo } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { GameLog, SoftSkill } from '../../types/game';
import { games, getGameById } from '../../data/games';
import { RootState } from '../../app/store';
import { updateGameProgress, addGameLog, completeGame } from './gameSlice';
import { saveSoftSkills } from '../personal/personalSlice';

export const useGameController = () => {
  const dispatch = useDispatch();
  const gameState = useSelector((state: RootState) => state.game);
  const accessibility = useSelector((state: RootState) => state.accessibility);

  // currentGame y currentScene ahora se obtienen de Redux
  const currentGame = gameState.currentGameId ? getGameById(gameState.currentGameId) : null;
  const currentSceneIndex = gameState.currentGameId && currentGame ? (gameState.gameLogs[currentGame.id]?.length || 0) : 0;
  const currentScene = currentGame && currentSceneIndex < currentGame.scenes.length ? currentGame.scenes[currentSceneIndex] : null;
  
  const gameLogs = useMemo(() => currentGame ? (gameState.gameLogs[currentGame.id] || []) : [], [currentGame, gameState.gameLogs]);

  // Inicializar un juego. Feedback 2026-12-22: abrir una actividad
  // no debe borrar sus respuestas. Antes se limpiaban los logs al
  // entrar, así que una actividad completada se reiniciaba en
  // silencio y no había modo lectura posible (y pausar y volver
  // también perdía lo respondido). La posición se deriva de los
  // logs guardados: se retoma donde se dejó.
  const startGame = useCallback((gameId: string) => {
    const game = getGameById(gameId);
    if (game) {
      dispatch(updateGameProgress({ currentGameId: gameId }));
    }
  }, [dispatch]);

  // Completar el juego actual
  const handleCompleteGame = useCallback(() => {
    if (!currentGame) return;
    // Calcular puntuación del juego
    // La práctica y la pantalla final no puntúan: la media es solo de
    // las 5 escenas puntuables (en las 10 competencias, evidencia 0-2
    // por escena, máximo 10, expresada internamente como score 0-100;
    // en el informe solo se muestra la banda de evidencia).
    const scoredLogs = gameLogs.filter(log => {
      const scene = currentGame.scenes.find(s => s.id === log.sceneId);
      return scene && !scene.practice && scene.id !== 'game-complete';
    });
    const totalScore = scoredLogs.reduce((sum, log) => {
      const scene = currentGame.scenes.find(s => s.id === log.sceneId);
      const option = scene?.options?.find(o => o.id === log.selectedOptionId);
      return sum + (option?.score || 0);
    }, 0);
    const averageScore = scoredLogs.length > 0 ? totalScore / scoredLogs.length : 0;
    // Calcular confianza como porcentaje (0-100)
    const confidence = Math.round(averageScore); // Si averageScore ya es 0-100
    // Helper para tipado estricto
    // Nivel interno alineado con las bandas de evidencia:
    // inicial 0-4, funcional 5-7, sólida 8-10 (score interno x10).
    function getLevel(score: number): 'bajo' | 'medio' | 'alto' {
      if (score < 50) return 'bajo';
      if (score < 80) return 'medio';
      return 'alto';
    }
    const score = Math.round(averageScore); // 0-100
    const softSkillResult = {
      skill: currentGame.softSkill,
      score,
      level: getLevel(averageScore),
      confidence: score,
    };
    dispatch(saveSoftSkills([softSkillResult]));
    // Crear la habilidad blanda evaluada
    const softSkill: SoftSkill = {
      id: currentGame.id,
      name: currentGame.softSkill,
      description: currentGame.description,
      icon: currentGame.icon,
      color: currentGame.color,
      gameId: currentGame.id,
      level: getLevel(averageScore),
      score: averageScore,
      confidence: confidence / 100, // Si otros lugares esperan 0-1
      logs: gameLogs
    };
    dispatch(completeGame({ 
      gameId: currentGame.id,
      score: averageScore,
      softSkill 
    }));
  }, [currentGame, gameLogs, dispatch]);

  // Completar una escena
  const completeScene = useCallback((log: GameLog) => {
    if (!currentGame) return;
    dispatch(addGameLog({ gameId: currentGame.id, log }));
    
    // Solo marcar como completo cuando se llega a la escena game-complete
    const currentScene = currentGame.scenes[currentSceneIndex];
    const isGameComplete = currentScene?.id === 'game-complete';
    
    if (isGameComplete) {
      handleCompleteGame();
    }
  }, [currentGame, currentSceneIndex, dispatch, handleCompleteGame]);

  // Ir a una escena específica
  const goToScene = useCallback((_sceneId: string) => {
    // No es necesario con el nuevo enfoque, ya que el avance es secuencial
  }, []);

  // Obtener progreso del juego
  const getGameProgress = useCallback(() => {
    if (!currentGame) return { current: 0, total: 0, percentage: 0 };
    return {
      current: currentSceneIndex + 1,
      total: currentGame.scenes.length,
      percentage: ((currentSceneIndex + 1) / currentGame.scenes.length) * 100
    };
  }, [currentGame, currentSceneIndex]);

  // Obtener siguiente juego disponible
  const getNextAvailableGame = useCallback(() => {
    if (!currentGame) return null;
    const currentIndex = games.findIndex(game => game.id === currentGame.id);
    if (currentIndex === -1 || currentIndex >= games.length - 1) {
      return null;
    }
    return games[currentIndex + 1];
  }, [currentGame]);

  // Verificar si un juego está disponible
  const isGameAvailable = useCallback((gameId: string) => {
    const gameIndex = games.findIndex(game => game.id === gameId);
    if (gameIndex === 0) return true;
    const previousGame = games[gameIndex - 1];
    if (!previousGame) return false;
    const completedGames = gameState?.completedGames || [];
    return completedGames.includes(previousGame.id);
  }, [gameState?.completedGames]);

  return {
    currentGame,
    currentScene,
    gameProgress: getGameProgress(),
    gameLogs,
    accessibility,
    startGame,
    completeScene,
    goToScene,
    completeGame: handleCompleteGame,
    getNextAvailableGame,
    isGameAvailable,
    allGames: games,
    getGameById
  };
};