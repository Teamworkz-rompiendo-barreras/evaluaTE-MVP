import { createSlice } from '@reduxjs/toolkit';
import type { PayloadAction } from '@reduxjs/toolkit';
import type { GameLog, SoftSkill } from '../../types/game.ts';
import { restoreGameLogs } from './gameLogsRecovery.ts';

interface GameState {
  currentGameId: string | null;
  completedGames: string[];
  gameLogs: Record<string, GameLog[]>;
  softSkills: SoftSkill[];
  adaptations: string[];
}

const initialState: GameState = {
  currentGameId: null,
  completedGames: [],
  gameLogs: {},
  softSkills: [],
  adaptations: []
};

const gameSlice = createSlice({
  name: 'game',
  initialState,
  reducers: {
    // EV-15: hidrata el estado desde la cuenta (el servidor manda).
    hydrateGameState: (_state, action: PayloadAction<Partial<GameState>>) => {
      const hydrated = { ...initialState, ...action.payload };
      // Caso Aida (2026-12-23): si el snapshot trae la actividad
      // completada pero gameLogs vacío (borrado al reabrir con el
      // código anterior a la #188), las respuestas se restauran
      // desde la copia de softSkills y la siguiente sincronización
      // deja la cuenta reparada en la base de datos.
      hydrated.gameLogs = restoreGameLogs(hydrated);
      return hydrated;
    },

    updateGameProgress: (state, action: PayloadAction<{ currentGameId: string }>) => {
      state.currentGameId = action.payload.currentGameId;
    },

    addGameLog: (state, action: PayloadAction<{ gameId: string; log: GameLog }>) => {
      const { gameId, log } = action.payload;
      if (!state.gameLogs[gameId]) {
        state.gameLogs[gameId] = [];
      }
      state.gameLogs[gameId].push(log);
    },

    completeGame: (state, action: PayloadAction<{
      gameId: string;
      score: number;
      softSkill: SoftSkill
    }>) => {
      const { gameId, softSkill } = action.payload;

      // Marcar juego como completado
      if (!state.completedGames.includes(gameId)) {
        state.completedGames.push(gameId);
      }

      // Actualizar o agregar habilidad blanda
      const existingIndex = state.softSkills.findIndex(skill => skill.id === gameId);
      if (existingIndex >= 0) {
        state.softSkills[existingIndex] = softSkill;
      } else {
        state.softSkills.push(softSkill);
      }

      // Limpiar juego actual - ELIMINADO para evitar reset loop en GameScenePage
      // state.currentGameId = null;
    },

    addAdaptation: (state, action: PayloadAction<string>) => {
      if (!state.adaptations.includes(action.payload)) {
        state.adaptations.push(action.payload);
      }
    },

    resetGameState: (state) => {
      state.currentGameId = null;
      state.completedGames = [];
      state.gameLogs = {};
      state.softSkills = [];
      state.adaptations = [];
    },

    clearCurrentGame: (state) => {
      state.currentGameId = null;
    },

    // EV-06: respuesta reversible — retirar la última respuesta para
    // volver a responder esa escena.
    removeLastGameLog: (state, action: PayloadAction<string>) => {
      const logs = state.gameLogs[action.payload];
      if (logs && logs.length > 0) {
        logs.pop();
      }
      state.completedGames = state.completedGames.filter((id) => id !== action.payload);
      state.softSkills = state.softSkills.filter((s) => s.id !== action.payload);
    }
  }
});

export const {
  hydrateGameState,
  updateGameProgress,
  addGameLog,
  completeGame,
  addAdaptation,
  resetGameState,
  clearCurrentGame,
  removeLastGameLog
} = gameSlice.actions;

export default gameSlice.reducer; 