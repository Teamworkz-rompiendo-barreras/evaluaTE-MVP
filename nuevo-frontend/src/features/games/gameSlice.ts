import { restoreGameLogs } from './gameLogsRecovery';
import { createSlice, PayloadAction } from '@reduxjs/toolkit';
import { GameLog, SoftSkill } from '../../types/game';

export interface GameState {
  currentGameId: string | null;
  completedGames: string[];
  gameLogs: Record<string, GameLog[]>;
  softSkills: SoftSkill[];
}

const initialState: GameState = {
  currentGameId: null,
  completedGames: [],
  gameLogs: {},
  softSkills: [],
};

const gameSlice = createSlice({
  name: 'game',
  initialState,
  reducers: {
    // EV-15: hidrata el estado desde la cuenta (el servidor manda).
    // Solo entran los campos que existen hoy y con su forma: lo
    // guardado por versiones anteriores puede traer otros.
    hydrateGameState: (_state, action: PayloadAction<Partial<GameState>>) => {
      const p = action.payload ?? {};
      return {
        currentGameId: typeof p.currentGameId === 'string' ? p.currentGameId : null,
        completedGames: Array.isArray(p.completedGames) ? p.completedGames : [],
        // Si la cuenta trae una actividad hecha con sus respuestas vacías,
        // se recuperan de la copia que guarda cada competencia.
        gameLogs: restoreGameLogs({
          gameLogs: p.gameLogs && typeof p.gameLogs === 'object' && !Array.isArray(p.gameLogs) ? p.gameLogs : {},
          softSkills: Array.isArray(p.softSkills) ? p.softSkills : [],
        }),
        softSkills: Array.isArray(p.softSkills) ? p.softSkills : [],
      };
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

    completeGame: (state, action: PayloadAction<{ gameId: string; softSkill: SoftSkill }>) => {
      const { gameId, softSkill } = action.payload;

      if (!state.completedGames.includes(gameId)) {
        state.completedGames.push(gameId);
      }

      const existingIndex = state.softSkills.findIndex(skill => skill.id === gameId);
      if (existingIndex >= 0) {
        state.softSkills[existingIndex] = softSkill;
      } else {
        state.softSkills.push(softSkill);
      }
      // El juego actual no se limpia aquí: hacerlo reiniciaba la
      // pantalla de la actividad en bucle.
    },

    resetGameState: () => initialState,

    clearCurrentGame: (state) => {
      state.currentGameId = null;
    },

    // EV-06: respuesta reversible — retirar la última respuesta para
    // volver a responder esa escena. El informe que hubiera deja de
    // valer (lo retira personalSlice al ver esta misma acción).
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
  resetGameState,
  clearCurrentGame,
  removeLastGameLog
} = gameSlice.actions;

export default gameSlice.reducer;
