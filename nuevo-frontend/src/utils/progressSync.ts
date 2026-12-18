/**
 * EV-15: sincronización del progreso con la cuenta.
 *
 * El servidor guarda {progress, cv, report} por cuenta. Al acceder,
 * el servidor manda si tiene datos; los cambios locales se guardan
 * con PUT /api/progress (debounce en AuthContext).
 */
import type { AppDispatch, RootState } from '../app/store';
import { hydratePersonalState } from '../features/personal/personalSlice';
import { hydrateGameState } from '../features/games/gameSlice';
import { hydrateProgressState } from '../features/progress/progressSlice';

export interface ServerProgress {
  progress: {
    personal?: Record<string, unknown>;
    game?: Record<string, unknown>;
    completedGames?: string[];
  } | null;
  cv: {
    cvFile?: { fileName: string; fileContent: string } | null;
    cvAnalysis?: unknown;
  } | null;
  report: unknown;
  updated_at: string | null;
}

const MAX_PAYLOAD_BYTES = 900_000;

export function buildSnapshot(state: RootState) {
  const personal = state.personal as unknown as Record<string, unknown>;
  const { cvFile, cvAnalysis, report, ...personalRest } = personal;
  const snapshot = {
    progress: {
      personal: personalRest,
      game: state.game,
      completedGames: state.progress.completedGames,
    },
    cv: {
      cvFile: (cvFile as { fileName: string; fileContent: string } | null) ?? null,
      cvAnalysis: cvAnalysis ?? null,
    },
    report: report ?? null,
  };
  // El servidor admite 1 MB: si el CV en base64 no cabe, se guarda solo
  // su nombre (la persona podrá volver a subirlo; el análisis se conserva).
  if (JSON.stringify(snapshot).length > MAX_PAYLOAD_BYTES && snapshot.cv.cvFile) {
    snapshot.cv.cvFile = { fileName: snapshot.cv.cvFile.fileName, fileContent: '' };
  }
  return snapshot;
}

export function hasMeaningfulLocalData(state: RootState): boolean {
  return Boolean(
    state.personal.firstName ||
    state.game.completedGames.length > 0 ||
    state.personal.report,
  );
}

export function hydrateFromServer(dispatch: AppDispatch, data: ServerProgress): void {
  if (!data.progress) return;
  const personal = (data.progress.personal ?? {}) as Record<string, unknown>;
  dispatch(hydratePersonalState({
    ...personal,
    cvFile: data.cv?.cvFile ?? null,
    cvAnalysis: (data.cv?.cvAnalysis as never) ?? undefined,
    report: (data.report as never) ?? undefined,
  } as never));
  if (data.progress.game) {
    dispatch(hydrateGameState(data.progress.game as never));
  }
  dispatch(hydrateProgressState({ completedGames: data.progress.completedGames ?? [] }));
}
