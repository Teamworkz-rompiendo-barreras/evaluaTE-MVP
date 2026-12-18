// src/features/progress/progressSlice.ts
import { createSlice, PayloadAction } from '@reduxjs/toolkit'

interface ProgressState {
  completedGames: string[]
  cvFile: File | null
}

const initialState: ProgressState = {
  completedGames: [],
  cvFile: null,
}

const progressSlice = createSlice({
  name: 'progress',
  initialState,
  reducers: {
    // EV-15: hidrata desde la cuenta (el servidor manda).
    hydrateProgressState(state, action: PayloadAction<{ completedGames?: string[] }>) {
      state.completedGames = action.payload.completedGames ?? [];
    },
    markGameComplete(state, action: PayloadAction<string>) {
      if (!state.completedGames.includes(action.payload)) {
        state.completedGames.push(action.payload)
      }
    },
    saveCV(state, action: PayloadAction<File>) {
      state.cvFile = action.payload
    },
    // EV-01: nueva sesión = progreso vacío
    resetProgressState() {
      return initialState
    },
  },
})

export const {
  hydrateProgressState,
  markGameComplete,
  saveCV,
  resetProgressState
} = progressSlice.actions
export default progressSlice.reducer
