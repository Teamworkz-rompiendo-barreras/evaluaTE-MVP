import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import logo from '../assets/logo-teamworkz.webp';
import { useAuth } from '../context/AuthContext';

const HELP_EMAIL = 'hola@teamworkz.co';
/** Al cambiar de pantalla: arriba del todo y foco en su título, o en el ancla. */
function RouteFocus() {
  const { pathname, hash } = useLocation();
  const first = useRef(true);
  useEffect(() => {
    // En la primera carga solo se actúa si la dirección trae un ancla.
    if (first.current) {
      first.current = false;
      if (!hash) return;
    }
    const anchor = hash ? decodeURIComponent(hash.slice(1)) : '';
    if (!anchor) window.scrollTo(0, 0);
    // El destino puede tardar un instante si la pantalla se descarga ahora.
    let tries = 0;
    let frame = 0;
    const focusTarget = () => {
      const waiting = tries < 90;
      const target =
        (anchor ? document.getElementById(anchor) : null) ??
        (anchor && waiting ? null : document.querySelector<HTMLElement>('#contenido h1')) ??
        (waiting ? null : document.getElementById('contenido'));
      if (!target) {
        tries += 1;
        frame = window.requestAnimationFrame(focusTarget);
        return;
      }
      target.setAttribute('tabindex', '-1');
      target.focus({ preventScroll: true });
      if (anchor && target.id === anchor) target.scrollIntoView();
    };
    frame = window.requestAnimationFrame(focusTarget);
    return () => window.cancelAnimationFrame(frame);
  }, [pathname, hash]);
  return null;
}

function AppHeader() {
  const { account, legacy, signOut } = useAuth();
  const signedIn = Boolean(account || legacy);
  const [unsaved, setUnsaved] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const signOutRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);


  const leave = async (force: boolean) => {
    setLeaving(true);
    const done = await signOut({ force });
    setLeaving(false);
    // Si quedan respuestas sin subir a la cuenta, se pregunta antes.
    setUnsaved(!done);
  };

  const stay = () => {
    setUnsaved(false);
    signOutRef.current?.focus();
  };

  // El aviso recibe el foco al aparecer (así se lee entero). Mientras
  // está abierto, Escape equivale a «Seguir aquí» y el tabulador no sale de él.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!unsaved || !dialog) return;
    dialog.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setUnsaved(false);
        signOutRef.current?.focus();
        return;
      }
      if (event.key !== 'Tab') return;
      const buttons = Array.from(dialog.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
      const firstButton = buttons[0];
      const lastButton = buttons[buttons.length - 1];
      if (!firstButton || !lastButton) return;
      const active = document.activeElement;
      if (!dialog.contains(active) || (event.shiftKey && (active === firstButton || active === dialog))) {
        event.preventDefault();
        (event.shiftKey ? lastButton : firstButton).focus();
      } else if (!event.shiftKey && active === lastButton) {
        event.preventDefault();
        firstButton.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [unsaved]);

  return (
    <header className="bg-teamworkz-navy text-white print:hidden">
      <div className="relative mx-auto flex w-full max-w-5xl flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3">
        <Link to="/" className="flex min-h-[44px] items-center gap-3 rounded-lg text-white no-underline" aria-label="EvalúaTE, de Teamworkz. Ir al inicio">
          <img src={logo} alt="" width={480} height={123} className="h-[min(2.25rem,13vw)] w-auto sm:h-11" decoding="async" />
          <span aria-hidden="true" className="hidden font-heading text-lg font-bold sm:inline">EvalúaTE</span>
        </Link>
        {signedIn && (
          <nav aria-label="Tu evaluación" className="flex w-full flex-wrap items-center gap-2 border-t border-white/20 pt-2 text-base sm:w-auto sm:border-0 sm:pt-0">
            <Link to="/games" className="inline-flex min-h-[44px] items-center rounded px-2 font-semibold text-white">
              Mis actividades
            </Link>
            <button
              ref={signOutRef}
              type="button"
              disabled={leaving}
              onClick={() => void leave(false)}
              className="inline-flex items-center rounded px-2 font-semibold text-white underline decoration-2 underline-offset-4"
            >
              Cerrar sesión
            </button>
          </nav>
        )}
      </div>
      {unsaved && (
        <div className="bg-white text-gray-900">
          <div
            ref={dialogRef}
            tabIndex={-1}
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="salir-titulo"
            aria-describedby="salir-texto"
            className="mx-auto w-full max-w-5xl px-4 py-4"
          >
            <p id="salir-titulo" className="font-bold">Hay respuestas sin guardar en tu cuenta</p>
            <p id="salir-texto" className="mb-3">
              Están en este dispositivo, pero todavía no hemos podido subirlas. Si cierras sesión ahora, se perderán.
            </p>
            <div className="flex flex-col gap-3 sm:flex-row">
              <button type="button" className="btn btn-primary" onClick={stay}>
                Seguir aquí
              </button>
              <button type="button" className="btn btn-secondary" disabled={leaving} onClick={() => void leave(true)}>
                Cerrar sesión de todos modos
              </button>
            </div>
          </div>
        </div>
      )}
    </header>
  );
}

function AppFooter() {
  const link = 'inline-flex min-h-[44px] max-w-full items-center rounded px-1 font-semibold text-white [overflow-wrap:anywhere]';
  return (
    <footer className="mt-auto bg-teamworkz-navy text-white print:hidden">
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-x-6 gap-y-1 px-4 py-5 text-base sm:flex-row sm:items-center sm:justify-between">
        <p>EvalúaTE es de Teamworkz</p>
        <nav aria-label="Información" className="flex flex-wrap items-center gap-x-4">
          <Link to="/privacidad" className={link}>Privacidad</Link>
          <Link to="/accesibilidad" className={link}>Accesibilidad</Link>
          <a href={`mailto:${HELP_EMAIL}`} className={link}>Ayuda: {HELP_EMAIL}</a>
        </nav>
      </div>
    </footer>
  );
}

/** Mientras se descarga una pantalla. */
export function LoadingScreen({ label = 'Cargando…' }: { label?: string }) {
  return (
    <div role="status" className="flex min-h-[50vh] flex-col items-center justify-center gap-4 px-4 py-16 text-center">
      <span className="spinner" aria-hidden="true" />
      <p className="text-lg font-semibold">{label}</p>
    </div>
  );
}

/** Armazón común: saltar al contenido, cabecera, contenido y pie. */
export default function AppShell({ children, banner }: { children: ReactNode; banner?: ReactNode }) {
  const { leaving } = useAuth();
  return (
    <div className="flex min-h-screen flex-col">
      <a
        href="#contenido"
        className="skip-link"
        onClick={(event) => {
          event.preventDefault();
          document.getElementById('contenido')?.focus();
        }}
      >
        Saltar al contenido
      </a>
      <RouteFocus />
      {banner}
      <AppHeader />
      <main id="contenido" tabIndex={-1} className="flex-1">
        {leaving ? <LoadingScreen label={leaving} /> : children}
      </main>
      <AppFooter />
    </div>
  );
}
