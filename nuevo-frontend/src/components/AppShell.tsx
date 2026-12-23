import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Minus, Moon, Plus, Sun, Volume2 } from 'lucide-react';
import logo from '../assets/logo-teamworkz.webp';
import { useAppDispatch, useAppSelector } from '../app/hooks';
import { toggleAudioAssistiveMode } from '../app/accessibilitySlice';
import { persistor } from '../app/store';
import { useAuth } from '../context/AuthContext';
import { canSpeak, speak, stopSpeaking } from '../utils/speech';

const HELP_EMAIL = 'hola@teamworkz.co';
const ZOOM_MIN = 80;
const ZOOM_MAX = 200;

function readStored(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}
function store(key: string, value: string): void {
  try { localStorage.setItem(key, value); } catch { /* almacenamiento no disponible */ }
}

/** Al cambiar de pantalla: arriba del todo y foco en su título. */
function RouteFocus() {
  const { pathname } = useLocation();
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    window.scrollTo(0, 0);
    // El título puede tardar un instante si la pantalla se descarga ahora.
    const focusTitle = () => {
      const target = document.querySelector<HTMLElement>('#contenido h1') ?? document.getElementById('contenido');
      if (!target) return;
      target.setAttribute('tabindex', '-1');
      target.focus({ preventScroll: true });
    };
    const frame = window.requestAnimationFrame(focusTitle);
    return () => window.cancelAnimationFrame(frame);
  }, [pathname]);
  return null;
}

const controlClass =
  'inline-flex h-11 w-11 items-center justify-center rounded-lg border border-white/40 text-white hover:bg-white/15 aria-pressed:bg-teamworkz-yellow aria-pressed:text-teamworkz-navy aria-expanded:bg-teamworkz-yellow aria-expanded:text-teamworkz-navy';

/** Tamaño de letra, lectura en voz alta y modo oscuro. */
function AccessibilityControls() {
  const dispatch = useAppDispatch();
  const audio = useAppSelector((state) => state.accessibility.audioAssistiveMode);
  const [dark, setDark] = useState<boolean>(() => {
    const saved = readStored('prefers-dark');
    if (saved === '1' || saved === '0') return saved === '1';
    return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: dark)').matches;
  });
  const [zoom, setZoom] = useState<number>(() => {
    const saved = Number(readStored('ui-zoom') || 100);
    return Number.isFinite(saved) ? Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, saved)) : 100;
  });
  const [zoomOpen, setZoomOpen] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    store('prefers-dark', dark ? '1' : '0');
  }, [dark]);

  useEffect(() => {
    document.documentElement.style.fontSize = `${zoom}%`;
    store('ui-zoom', String(zoom));
  }, [zoom]);

  // El panel de tamaño se cierra con Escape o al pulsar fuera.
  useEffect(() => {
    if (!zoomOpen) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setZoomOpen(false); };
    const onClick = (event: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(event.target as Node)) setZoomOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onClick);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onClick);
    };
  }, [zoomOpen]);

  const toggleAudio = () => {
    if (audio) stopSpeaking();
    else speak('Lectura en voz alta activada. En las actividades verás botones para escuchar cada texto.');
    dispatch(toggleAudioAssistiveMode());
    // Se guarda al momento: recargar justo después no pierde el ajuste.
    void persistor.flush();
  };

  return (
    <div role="group" aria-label="Opciones de accesibilidad" className="flex items-center gap-2 print:hidden">
      <div ref={panelRef} className="relative">
        <button
          type="button"
          className={controlClass}
          aria-expanded={zoomOpen}
          aria-controls="panel-tamano-texto"
          aria-label="Tamaño del texto"
          title="Tamaño del texto"
          onClick={() => setZoomOpen((open) => !open)}
        >
          <span aria-hidden="true" className="text-base font-bold">Aa</span>
        </button>
        {zoomOpen && (
          <div
            id="panel-tamano-texto"
            className="absolute right-0 top-full z-50 mt-2 flex items-center gap-2 rounded-lg border border-gray-300 bg-white p-2 text-gray-900 shadow-md"
          >
            <button
              type="button"
              className="btn btn-secondary px-3"
              aria-label="Texto más pequeño"
              disabled={zoom <= ZOOM_MIN}
              onClick={() => setZoom((value) => Math.max(ZOOM_MIN, value - 10))}
            >
              <Minus aria-hidden="true" size={20} />
            </button>
            <span role="status" className="min-w-[4.5rem] text-center text-base font-bold">
              {zoom} %
            </span>
            <button
              type="button"
              className="btn btn-secondary px-3"
              aria-label="Texto más grande"
              disabled={zoom >= ZOOM_MAX}
              onClick={() => setZoom((value) => Math.min(ZOOM_MAX, value + 10))}
            >
              <Plus aria-hidden="true" size={20} />
            </button>
          </div>
        )}
      </div>

      {canSpeak() && (
        <button
          type="button"
          className={controlClass}
          aria-pressed={audio}
          aria-label="Lectura en voz alta"
          title={audio ? 'Quitar la lectura en voz alta' : 'Leer en voz alta'}
          onClick={toggleAudio}
        >
          <Volume2 aria-hidden="true" size={22} />
        </button>
      )}

      <button
        type="button"
        className={controlClass}
        aria-pressed={dark}
        aria-label="Modo oscuro"
        title={dark ? 'Pasar a modo claro' : 'Pasar a modo oscuro'}
        onClick={() => setDark((value) => !value)}
      >
        {dark ? <Sun aria-hidden="true" size={22} /> : <Moon aria-hidden="true" size={22} />}
      </button>
    </div>
  );
}

function AppHeader() {
  const { account, legacy, signOut } = useAuth();
  const signedIn = Boolean(account || legacy);
  const [unsaved, setUnsaved] = useState(false);
  const [leaving, setLeaving] = useState(false);

  const leave = async (force: boolean) => {
    setLeaving(true);
    const done = await signOut({ force });
    setLeaving(false);
    // Si quedan respuestas sin subir a la cuenta, se pregunta antes.
    setUnsaved(!done);
  };

  return (
    <header className="bg-teamworkz-navy text-white print:hidden">
      <div className="mx-auto flex w-full max-w-5xl flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3">
        <Link to="/" className="flex items-center gap-3 rounded-lg text-white no-underline" aria-label="EvalúaTE, de Teamworkz. Ir al inicio">
          <img src={logo} alt="" width={480} height={123} className="h-9 w-auto sm:h-11" decoding="async" />
          <span aria-hidden="true" className="hidden font-heading text-lg font-bold sm:inline">EvalúaTE</span>
        </Link>
        <AccessibilityControls />
        {signedIn && (
          <nav aria-label="Tu evaluación" className="flex w-full items-center gap-2 border-t border-white/20 pt-2 text-base sm:w-auto sm:border-0 sm:pt-0">
            <Link to="/games" className="inline-flex min-h-[44px] items-center rounded px-2 font-semibold text-white">
              Mis actividades
            </Link>
            <button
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
          <div role="alertdialog" aria-labelledby="salir-titulo" aria-describedby="salir-texto" className="mx-auto w-full max-w-5xl px-4 py-4">
            <p id="salir-titulo" className="font-bold">Hay respuestas sin guardar en tu cuenta</p>
            <p id="salir-texto" className="mb-3">
              Están en este dispositivo, pero todavía no hemos podido subirlas. Si cierras sesión ahora, se perderán.
            </p>
            <div className="flex flex-col gap-3 sm:flex-row">
              <button type="button" className="btn btn-primary" onClick={() => setUnsaved(false)}>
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
  const link = 'inline-flex min-h-[44px] items-center rounded px-1 font-semibold text-white';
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
        {children}
      </main>
      <AppFooter />
    </div>
  );
}
