// src/features/progress/progressSlice.ts
import { createSlice, PayloadAction } from '@reduxjs/toolkit'

interface ProgressState {
  completedGames: string[]
}

const initialState: ProgressState = {
  completedGames: [],
}

const progressSlice = createSlice({
  name: 'progress',
  initialState,
  reducers: {
    // EV-15: hidrata desde la cuenta (el servidor manda).
    hydrateProgressState(state, action: PayloadAction<{ completedGames?: string[] }>) {
      state.completedGames = action.payload.completedGames ?? [];
    },
    // EV-01: nueva sesión = progreso vacío
    resetProgressState() {
      return initialState
    },
  },
})

export const {
  hydrateProgressState,
  resetProgressState
} = progressSlice.actions
export default progressSlice.reducer
