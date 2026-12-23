// src/features/progress/syncBaseSlice.ts
import { createSlice, PayloadAction } from '@reduxjs/toolkit';
import { resetPersonalState } from '../personal/personalSlice';

/** Huella de cada parte de la evaluación (ver utils/progressSync). */
export interface SectionDigests {
  profile: string;
  preferences: string;
  cv: string;
  report: string;
  games: string;
}

/**
 * Lo último que este dispositivo sabe que la cuenta guarda: de qué
 * cuenta, en qué versión del servidor y con qué contenido (huellas).
 *
 * Vive en el estado persistido, junto a la evaluación, y no en una
 * clave aparte: así cada pestaña guarda su estado y su base en la
 * misma escritura. Con una clave compartida, la base de una pestaña
 * al día podía acabar emparejada con el estado de otra atrasada, y
 * ese estado viejo se subía como si fueran cambios nuevos.
 */
export interface SyncBase {
  accountId: string;
  version: number;
  digests: SectionDigests;
}

export type SyncBaseState = SyncBase | null;

const DIGEST_KEYS = ['profile', 'preferences', 'cv', 'report', 'games'] as const;

/** Base válida, o null si lo guardado no tiene la forma esperada. */
export function parseSyncBase(value: unknown): SyncBaseState {
  if (!value || typeof value !== 'object') return null;
  const candidate = value as Record<string, unknown>;
  const digests = candidate['digests'];
  if (typeof candidate['accountId'] !== 'string' || !candidate['accountId']) return null;
  if (typeof candidate['version'] !== 'number' || !Number.isInteger(candidate['version'])) return null;
  if (!digests || typeof digests !== 'object') return null;
  const record = digests as Record<string, unknown>;
  if (!DIGEST_KEYS.every((key) => typeof record[key] === 'string')) return null;
  return {
    accountId: candidate['accountId'],
    version: candidate['version'],
    digests: {
      profile: record['profile'] as string,
      preferences: record['preferences'] as string,
      cv: record['cv'] as string,
      report: record['report'] as string,
      games: record['games'] as string,
    },
  };
}

const syncBaseSlice = createSlice({
  name: 'syncBase',
  initialState: null as SyncBaseState,
  reducers: {
    setSyncBase: (_state, action: PayloadAction<SyncBaseState>) => parseSyncBase(action.payload),
  },
  extraReducers: (builder) => {
    // Al reiniciar la evaluación (cerrar sesión, empezar de nuevo,
    // descartar lo ajeno) la base deja de describir lo que hay aquí.
    // Si sobreviviera, el estado vacío parecería un cambio local y
    // podría subirse encima de lo que guarda la cuenta.
    builder.addCase(resetPersonalState, () => null);
  },
});

export const { setSyncBase } = syncBaseSlice.actions;
export default syncBaseSlice.reducer;
