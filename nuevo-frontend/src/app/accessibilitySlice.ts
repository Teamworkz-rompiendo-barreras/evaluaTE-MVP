// src/app/accessibilitySlice.ts
import { createSlice } from "@reduxjs/toolkit";

// Solo guarda lo que la aplicación ofrece de verdad: la lectura en
// voz alta. El contraste, el tamaño de letra y el resto los pone el
// propio navegador o el sistema, y la interfaz los respeta.
export interface AccessibilityState {
  audioAssistiveMode: boolean;
}

const initialState: AccessibilityState = {
  audioAssistiveMode: false,
};

export const accessibilitySlice = createSlice({
  name: 'accessibility',
  initialState,
  reducers: {
    toggleAudioAssistiveMode: (state) => {
      state.audioAssistiveMode = !state.audioAssistiveMode;
    },
  },
});

export const { toggleAudioAssistiveMode } = accessibilitySlice.actions;

export default accessibilitySlice.reducer;
