import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { initSentry } from '../sentry';

const CONSENT_KEY = 'cookieConsentChoice';
const LEGACY_KEY = 'cookieConsentGiven';

type Choice = 'accepted' | 'rejected';

/**
 * Aviso de cookies: una banda al pie que no bloquea la página, con
 * «Rechazar» al mismo nivel que «Aceptar». Va justo después de «Saltar al contenido»
 * en el orden de lectura y de tabulación. El registro de errores (Sentry) solo se
 * descarga si la persona acepta.
 */
export default function CookieConsent() {
  const [visible, setVisible] = useState(false);
  const bandRef = useRef<HTMLElement>(null);

  useEffect(() => {
    try {
      const choice = localStorage.getItem(CONSENT_KEY) as Choice | null;
      if (choice === 'accepted' || localStorage.getItem(LEGACY_KEY) === 'true') {
        localStorage.setItem(CONSENT_KEY, 'accepted');
        localStorage.removeItem(LEGACY_KEY);
        void initSentry();
        return;
      }
      if (choice === 'rejected') return;
    } catch { /* almacenamiento no disponible: se pregunta */ }
    setVisible(true);
  }, []);

  // La banda es fija: se reserva su altura para que nunca tape el
  // elemento que tiene el foco ni el final de la página.
  useEffect(() => {
    if (!visible || !bandRef.current) return;
    const band = bandRef.current;
    const root = document.documentElement;
    const reserve = () => {
      // Con la letra muy grande o la pantalla baja, una banda fija taparía
      // la página: entonces va en su sitio, antes de la cabecera.
      band.style.position = '';
      band.style.maxHeight = '';
      const tall = band.offsetHeight > window.innerHeight * 0.45;
      band.style.position = tall ? 'static' : '';
      band.style.maxHeight = tall ? 'none' : '';
      const height = tall ? '0px' : `${band.offsetHeight}px`;
      root.style.scrollPaddingBottom = height;
      document.body.style.paddingBottom = height;
    };
    reserve();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(reserve) : null;
    observer?.observe(band);
    window.addEventListener('resize', reserve);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', reserve);
      root.style.scrollPaddingBottom = '';
      document.body.style.paddingBottom = '';
    };
  }, [visible]);

  const choose = useCallback((choice: Choice) => {
    try {
      localStorage.setItem(CONSENT_KEY, choice);
    } catch { /* almacenamiento no disponible */ }
    if (choice === 'accepted') void initSentry();
    setVisible(false);
    document.getElementById('contenido')?.focus();
  }, []);

  if (!visible) return null;

  return (
    <section
      ref={bandRef}
      aria-labelledby="cookies-titulo"
      className="fixed inset-x-0 bottom-0 z-40 max-h-[80vh] overflow-y-auto border-t-2 border-teamworkz-navy bg-white dark:border-slate-400 text-gray-900 print:hidden"
    >
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-3 px-4 py-4 lg:flex-row lg:items-center lg:gap-6">
        <div className="text-base">
          <p id="cookies-titulo" className="mb-1 font-heading text-lg font-bold">Cookies</p>
          <p>
            Guardamos en tu dispositivo solo lo necesario para que EvalúaTE funcione. No hay publicidad
            ni seguimiento. Si aceptas, registramos además los errores para arreglarlos.{' '}
            <Link to="/privacidad#cookies">Más detalle en la política de privacidad</Link>.
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap gap-3">
          <button type="button" className="btn btn-secondary flex-1" onClick={() => choose('rejected')}>
            Rechazar
          </button>
          <button type="button" className="btn btn-secondary flex-1" onClick={() => choose('accepted')}>
            Aceptar
          </button>
        </div>
      </div>
    </section>
  );
}
