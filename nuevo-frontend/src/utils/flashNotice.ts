/**
 * Aviso de un solo uso que sobrevive a una recarga de la página: lo
 * deja la pantalla que se va y lo recoge la que llega. Guarda solo una
 * palabra clave, nunca datos de la persona.
 */
const KEY = 'evaluate-aviso';

export type FlashNotice = 'datos-borrados' | 'borrado-local';

export function setFlashNotice(notice: FlashNotice): void {
  try { sessionStorage.setItem(KEY, notice); } catch { /* almacenamiento no disponible */ }
}

/** Lo lee sin quitarlo; `clearFlashNotice` lo retira una vez pintado. */
export function readFlashNotice(): FlashNotice | null {
  try {
    const value = sessionStorage.getItem(KEY);
    return value === 'datos-borrados' || value === 'borrado-local' ? value : null;
  } catch {
    return null;
  }
}

export function clearFlashNotice(): void {
  try { sessionStorage.removeItem(KEY); } catch { /* almacenamiento no disponible */ }
}
