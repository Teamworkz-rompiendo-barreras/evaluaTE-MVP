import { useCallback, useEffect } from 'react';
import { Square, Volume2 } from 'lucide-react';
import { screenText, speak, stopSpeaking } from '../utils/speech';

const content = () => document.getElementById('contenido');
const titles = () =>
  Array.from(content()?.querySelectorAll('h1, h2') ?? [], (title) => title.textContent).join('|');

/**
 * Con la lectura en voz alta activada: lee cada pantalla al llegar y
 * ofrece volver a oírla o parar.
 */
export default function ScreenReader() {
  const read = useCallback(() => speak(screenText(content())), []);

  useEffect(() => {
    const main = content();
    if (!main) return;
    let last = '';
    let timer = 0;
    // Pantalla nueva = títulos nuevos. Escribir en un campo no relee.
    const check = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const now = titles();
        if (!now || now === last) return;
        last = now;
        read();
      }, 600);
    };
    check();
    const observer = new MutationObserver(check);
    observer.observe(main, { childList: true, subtree: true, characterData: true });
    return () => {
      observer.disconnect();
      window.clearTimeout(timer);
      stopSpeaking();
    };
  }, [read]);

  return (
    <div role="group" aria-label="Lectura en voz alta de la pantalla" data-no-read className="mx-auto flex w-full max-w-5xl flex-wrap justify-center gap-3 px-4 pt-4 print:hidden">
      <button type="button" className="btn btn-secondary" onClick={read}>
        <Volume2 aria-hidden="true" size={20} />
        Escuchar esta pantalla
      </button>
      <button type="button" className="btn btn-secondary" onClick={stopSpeaking}>
        <Square aria-hidden="true" size={18} />
        Parar la lectura
      </button>
    </div>
  );
}
