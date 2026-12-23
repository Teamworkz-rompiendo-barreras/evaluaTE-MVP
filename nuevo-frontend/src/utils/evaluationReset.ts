/**
 * Borrado de la evaluación guardada en este dispositivo, en un solo
 * sitio. Antes lo repetían el cierre de sesión, el aviso entre
 * pestañas, el botón de borrar datos y el paso 1, cada uno con su
 * variante; tres de ellas dejaban la persistencia en pausa, y si la
 * página no se recargaba después, lo que la persona hacía a
 * continuación ya no se guardaba en el dispositivo.
 */
import type { UnknownAction } from '@reduxjs/toolkit';
import { resetPersonalState } from '../features/personal/personalSlice';
import { resetGameState } from '../features/games/gameSlice';
import { resetProgressState } from '../features/progress/progressSlice';
import { clearDeviceEvaluationData } from './session';

/** Lo que se usa del persistor de redux-persist. */
export interface PersistorLike {
  flush: () => Promise<unknown>;
  purge: () => Promise<unknown>;
  persist: () => void;
}

let activePersistor: PersistorLike | null = null;

/** La tienda registra aquí su persistor al crearse (ver app/store). */
export function registerPersistor(persistor: PersistorLike | null): void {
  activePersistor = persistor;
}

/** Devuelve a su estado inicial los datos de la evaluación en memoria. */
export function resetEvaluationState(dispatch: (action: UnknownAction) => unknown): void {
  dispatch(resetPersonalState());
  dispatch(resetGameState());
  dispatch(resetProgressState());
}

/**
 * Quita del dispositivo todo lo guardado de la evaluación (estado
 * persistido, sesión y marcas) y deja la persistencia funcionando.
 * Se llama después de `resetEvaluationState`: lo que quede en memoria
 * es lo que se volverá a guardar con el siguiente cambio.
 */
export async function wipeLocalEvaluation(): Promise<void> {
  const persistor = activePersistor;
  try {
    // Primero se vuelca lo pendiente (el estado ya reiniciado) para
    // que ninguna escritura atrasada llegue después del borrado.
    await persistor?.flush();
    await persistor?.purge();
  } catch { /* sin almacenamiento */ }
  clearDeviceEvaluationData();
  // Por si la persistencia estaba en pausa: vuelve a guardar.
  try { persistor?.persist(); } catch { /* sin almacenamiento */ }
}
