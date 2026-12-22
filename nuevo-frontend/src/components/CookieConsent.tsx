import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { initSentry } from '../sentry';

const CONSENT_KEY = 'cookieConsentChoice';
const LEGACY_KEY = 'cookieConsentGiven';

type Choice = 'accepted' | 'rejected';

/**
 * EV-03: aviso de cookies con rechazo al mismo nivel que la aceptación.
 * Texto coherente con la política de privacidad (§10): solo cookies y
 * almacenamiento técnico; sin publicidad ni seguimiento. El registro de
 * errores (Sentry) solo se activa si la persona acepta.
 */
export default function CookieConsent() {
  const [visible, setVisible] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    try {
      const choice = localStorage.getItem(CONSENT_KEY) as Choice | null;
      const legacy = localStorage.getItem(LEGACY_KEY);
      if (choice === 'accepted') {
        initSentry();
        return;
      }
      if (choice === 'rejected') return;
      if (legacy === 'true') {
        // Consentimiento antiguo (solo existía «Aceptar»): se respeta,
        // pero se migra al nuevo formato para poder cambiarlo.
        localStorage.setItem(CONSENT_KEY, 'accepted');
        initSentry();
        return;
      }
      previousFocusRef.current = document.activeElement as HTMLElement | null;
      setVisible(true);
    } catch {
      setVisible(true);
    }
  }, []);

  const close = useCallback((choice: Choice) => {
    try {
      localStorage.setItem(CONSENT_KEY, choice);
      localStorage.removeItem(LEGACY_KEY);
    } catch { /* almacenamiento no disponible */ }
    if (choice === 'accepted') initSentry();
    setVisible(false);
    previousFocusRef.current?.focus?.();
  }, []);

  // Foco atrapado dentro del modal mientras está abierto.
  useEffect(() => {
    if (!visible) return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    const focusables = () =>
      Array.from(dialog.querySelectorAll<HTMLElement>('button, a[href], [tabindex]:not([tabindex="-1"])'))
        .filter((el) => !el.hasAttribute('disabled'));
    const first = focusables()[0];
    first?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return;
      const items = focusables();
      if (items.length === 0) return;
      const firstEl = items[0]!;
      const lastEl = items[items.length - 1]!;
      if (event.shiftKey && document.activeElement === firstEl) {
        event.preventDefault();
        lastEl.focus();
      } else if (!event.shiftKey && document.activeElement === lastEl) {
        event.preventDefault();
        firstEl.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [visible]);

  if (!visible) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black bg-opacity-50 p-4">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="cookie-title"
        aria-describedby="cookie-desc"
        className="bg-white dark:bg-slate-800 rounded-lg shadow-xl p-8 max-w-md w-full mx-auto"
      >
        <h2 id="cookie-title" className="text-2xl font-bold text-gray-800 dark:text-gray-100 mb-3">
          Cookies y almacenamiento técnico
        </h2>
        <div id="cookie-desc" className="text-gray-700 dark:text-gray-300 mb-6 text-sm leading-relaxed space-y-3">
          <p>
            Usamos solo cookies y almacenamiento técnico necesarios para que la aplicación funcione:
            tu sesión, tus preferencias de accesibilidad y tu progreso en la evaluación.
          </p>
          <p>
            No usamos cookies de publicidad ni de seguimiento. Si aceptas, activaremos también el
            registro técnico de errores (Sentry), que nos ayuda a corregir fallos y oculta los textos
            y las imágenes de tu pantalla antes de enviarlos. Si rechazas, la aplicación
            seguirá funcionando con lo imprescindible.
          </p>
          <p>
            Puedes leer el detalle en nuestra{' '}
            <Link to="/privacidad" className="text-blue-700 dark:text-blue-300 underline focus:outline-none focus:ring-2 focus:ring-blue-500 rounded">
              política de privacidad
            </Link>{' '}
            (apartado 10).
          </p>
        </div>

        <div className="flex flex-col sm:flex-row gap-3">
          <button
            type="button"
            onClick={() => close('accepted')}
            className="flex-1 bg-blue-700 text-white px-6 py-3 rounded-lg font-semibold hover:bg-blue-800 focus:outline-none focus:ring-4 focus:ring-blue-300 transition-colors"
          >
            Aceptar
          </button>
          <button
            type="button"
            onClick={() => close('rejected')}
            className="flex-1 bg-white dark:bg-slate-800 text-blue-800 dark:text-blue-200 border-2 border-blue-700 dark:border-blue-300 px-6 py-3 rounded-lg font-semibold hover:bg-blue-50 dark:hover:bg-slate-700 focus:outline-none focus:ring-4 focus:ring-blue-300 transition-colors"
          >
            Rechazar
          </button>
        </div>
      </div>
    </div>
  );
}
