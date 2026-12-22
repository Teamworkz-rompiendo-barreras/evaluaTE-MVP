// src/main.tsx
import React from 'react';
import ReactDOM from 'react-dom/client';
import { Provider } from 'react-redux';
import { store, persistor } from './app/store';
import { PersistGate } from 'redux-persist/integration/react';
import { BrowserRouter, Routes, Route } from 'react-router-dom';

import { AuthProvider } from './context/AuthContext';

import DatosPersonalesPage from './pages/DatosPersonalesPage';
import LandingPage from './pages/LandingPage';
import LoginPage from './pages/LoginPage';
import PreferencesStep from './features/personal/PreferencesStep';

// Lazy-load heavy pages so their chunks are only fetched when the user reaches them.
// lazyWithRetry: on chunk load failure (e.g. after a Vercel deploy that changed the hash),
// reload the page once to pick up the new HTML/manifest, preventing a stale-chunk 404.
const lazyWithRetry = (importFn: () => Promise<{ default: React.ComponentType<any> }>) =>
  React.lazy(async () => {
    try {
      return await importFn();
    } catch {
      const key = 'lazy-chunk-refresh';
      if (!sessionStorage.getItem(key)) {
        sessionStorage.setItem(key, '1');
        window.location.reload();
        return new Promise<never>(() => {}); // page is reloading, never resolve
      }
      sessionStorage.removeItem(key);
      throw new Error('Failed to fetch dynamically imported module after reload');
    }
  });

// Las actividades (con todas sus escenas) y la política de privacidad
// se descargan al entrar en ellas, no con la portada.
const GameDashboardPage = lazyWithRetry(() => import('./pages/GameDashboardPage'));
const GameScenePage = lazyWithRetry(() => import('./pages/GameScenePage'));
const GameAnswersPage = lazyWithRetry(() => import('./pages/GameAnswersPage'));
const PrivacidadPage = lazyWithRetry(() => import('./pages/PrivacidadPage'));
const AccesibilidadPage = lazyWithRetry(() => import('./pages/AccesibilidadPage'));
const NotFoundPage = lazyWithRetry(() => import('./pages/NotFoundPage'));
const UploadCVPage = lazyWithRetry(() => import('./pages/UploadCVPage'));
const ResultadosPage = lazyWithRetry(() => import('./pages/ResultadosPage'));

import ProtectedRoute from './components/ProtectedRoute';
import ErrorBoundary from './components/ErrorBoundary';
import CookieConsent from './components/CookieConsent';

// EV-08: Atkinson Hyperlegible autoalojada (Fontsource, OFL) — sin CDN.
import '@fontsource/atkinson-hyperlegible/400.css';
import '@fontsource/atkinson-hyperlegible/700.css';
// Epilogue, la tipografía de titulares de teamworkz.co, autoalojada: no
// se carga de Google Fonts, que recibiría la IP de cada visitante.
import '@fontsource/epilogue/400.css';
import '@fontsource/epilogue/700.css';
import '@fontsource/epilogue/800.css';
import './index.css';
import { useAppDispatch, useAppSelector } from './app/hooks';
import { toggleAudioAssistiveMode } from './app/accessibilitySlice';
import { canSpeak, speak, stopSpeaking } from './utils/speech';

// Widget compacto accesibilidad — tamaños en px para no crecer con zoom de app ni de navegador
function DarkZoomWidget() {
  const [dark, setDark] = React.useState<boolean>(() => {
    try { return localStorage.getItem('prefers-dark') === '1'; } catch { return false }
  });
  const [zoom, setZoom] = React.useState<number>(() => {
    try { return Number(localStorage.getItem('ui-zoom') || 100); } catch { return 100 }
  });
  const [zoomOpen, setZoomOpen] = React.useState(false);
  // Lectura en voz alta: activa los botones «Escuchar» de las actividades.
  const dispatch = useAppDispatch();
  const audio = useAppSelector((state) => state.accessibility.audioAssistiveMode);
  const toggleAudio = () => {
    if (audio) stopSpeaking();
    else speak('Lectura en voz alta activada. En las actividades verás botones para escuchar cada texto.');
    dispatch(toggleAudioAssistiveMode());
  };
  const [browserScale, setBrowserScale] = React.useState(1);

  React.useEffect(() => {
    try { localStorage.setItem('prefers-dark', dark ? '1' : '0'); } catch { /* ignore */ }
    if (dark) document.documentElement.classList.add('dark');
    else document.documentElement.classList.remove('dark');
  }, [dark]);

  React.useEffect(() => {
    try { localStorage.setItem('ui-zoom', String(zoom)); } catch { /* ignore */ }
    document.documentElement.style.fontSize = `${Math.max(80, Math.min(160, zoom))}%`;
  }, [zoom]);

  React.useEffect(() => {
    const baseDpr = window.devicePixelRatio || 1;
  
    const updateBrowserScale = () => {
      const currentDpr = window.devicePixelRatio || 1;
      const scale = baseDpr / currentDpr;
      setBrowserScale(Math.min(1, scale));
    };
  
    updateBrowserScale();
  
    window.addEventListener('resize', updateBrowserScale);
  
    return () => {
      window.removeEventListener('resize', updateBrowserScale);
    };
  }, []);

  const S = {
    wrap: { position: 'fixed', bottom: 10, right: 10, zIndex: 50, display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 6, fontSize: 12, transform: `scale(${browserScale})`, transformOrigin: 'bottom right' } as React.CSSProperties,
    btn: (bg: string, border: string, color: string): React.CSSProperties => ({
      width: 30, height: 30, borderRadius: '50%', background: bg, border: `1px solid ${border}`,
      boxShadow: '0 1px 4px rgba(0,0,0,.15)', display: 'flex', alignItems: 'center',
      justifyContent: 'center', cursor: 'pointer', color, flexShrink: 0,
    }),
    panel: { display: 'flex', alignItems: 'center', gap: 4, background: dark ? '#1e293b' : '#fff', border: `1px solid ${dark ? '#475569' : '#d1d5db'}`, borderRadius: 99, padding: '4px 8px', boxShadow: '0 1px 4px rgba(0,0,0,.12)' } as React.CSSProperties,
  };
  const bg = dark ? '#1e293b' : '#fff';
  const border = dark ? '#475569' : '#d1d5db';
  const color = dark ? '#e2e8f0' : '#374151';

  return (
    <div style={S.wrap} className="print-hidden">
      {zoomOpen && (
        <div style={S.panel}>
          <button style={{ ...S.btn(bg, border, color), width: 28, height: 28 }} onClick={() => setZoom(z => Math.max(80, z - 10))} title="Reducir texto" aria-label="Reducir tamaño de texto">−</button>
          <span style={{ fontSize: 11, width: 32, textAlign: 'center', color, fontWeight: 600 }}>{zoom}%</span>
          <button style={{ ...S.btn(bg, border, color), width: 28, height: 28 }} onClick={() => setZoom(z => Math.min(160, z + 10))} title="Aumentar texto" aria-label="Aumentar tamaño de texto">+</button>
        </div>
      )}
      <button style={S.btn(bg, border, color)} onClick={() => setZoomOpen(o => !o)} title="Tamaño de texto" aria-label="Ajustar tamaño de texto" aria-pressed={zoomOpen}>
        <span style={{ fontWeight: 700, fontSize: 13, letterSpacing: '-0.5px' }}>Aa</span>
      </button>

      {canSpeak() && (
        <button
          style={{ ...S.btn(audio ? '#5137e4' : bg, audio ? '#5137e4' : border, audio ? '#fff' : color), fontSize: 15 }}
          onClick={toggleAudio}
          title={audio ? 'Quitar la lectura en voz alta' : 'Leer en voz alta'}
          aria-label="Lectura en voz alta"
          aria-pressed={audio}
        >
          <span aria-hidden="true">🔊</span>
        </button>
      )}

      <button
        style={{...S.btn(bg, border, color),fontSize: 18,fontWeight: 700}} onClick={() => setDark(d => !d)} title={dark ? 'Modo claro' : 'Modo oscuro'} aria-label={dark ? 'Activar modo claro' : 'Activar modo oscuro'}>
        {dark 
          ? '☀️' : '🌙'
        }
      </button>
    </div>
  );
}
// Sentry (registro de errores) se inicializa solo tras el consentimiento
// de cookies: ver CookieConsent (EV-03).

const rootElement = document.getElementById('root');
if (!rootElement) throw new Error('No se encontró el elemento root');
const root = ReactDOM.createRoot(rootElement);

root.render(
  <React.StrictMode>
    <ErrorBoundary>
      <Provider store={store}>
        <PersistGate loading={null} persistor={persistor}>
          <AuthProvider>
            <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
              <div className="min-h-screen bg-gray-50 text-gray-900 dark:bg-gray-900 dark:text-gray-100 transition-colors">
                <React.Suspense fallback={<div className="flex items-center justify-center min-h-screen"><div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600" /></div>}>
                <Routes>
                  {/* 1) Inicio → registro: datos personales */}
                  <Route path="/" element={<LandingPage />} />
                  <Route path="/register/contact" element={<DatosPersonalesPage />} />

                  {/* EV-15: acceso sin contraseña por código */}
                  <Route path="/acceso" element={<LoginPage />} />

                  {/* Sin WhatsApp (2026-12-22): la antigua página del
                      equipo ya no existe; /equipo/confirmar cae en la
                      ruta comodín hacia el registro. */}

                  {/* Política de privacidad */}
                  <Route path="/privacidad" element={<PrivacidadPage />} />
                  <Route path="/accesibilidad" element={<AccesibilidadPage />} />

                  {/* 2) Registro: preferencias */}
                  <Route
                    path="/register/preferences"
                    element={
                      <ProtectedRoute step="preferences">
                        <PreferencesStep />
                      </ProtectedRoute>
                    }
                  />

                  {/* 3) Dashboard de minijuegos */}
                  <Route
                    path="/games"
                    element={
                      <ProtectedRoute step="games">
                        <GameDashboardPage />
                      </ProtectedRoute>
                    }
                  />

                  {/* 4) Minijuego individual */}
                  <Route
                    path="/games/:id"
                    element={
                      <ProtectedRoute step="games">
                        <GameScenePage />
                      </ProtectedRoute>
                    }
                  />

                  {/* 4b) Respuestas de una actividad en modo lectura */}
                  <Route
                    path="/games/:id/respuestas"
                    element={
                      <ProtectedRoute step="games">
                        <GameAnswersPage />
                      </ProtectedRoute>
                    }
                  />

                  {/* 5) Subida de CV (medallero → CV) */}
                  <Route
                    path="/upload-cv"
                    element={
                      <ProtectedRoute step="uploadCV">
                        <UploadCVPage />
                      </ProtectedRoute>
                    }
                  />

                  {/* 6) Resultados finales e informe */}
                  <Route
                    path="/resultados"
                    element={
                      <ProtectedRoute step="resultados">
                        <ResultadosPage />
                      </ProtectedRoute>
                    }
                  />

                  {/* Cualquier otra ruta → vuelta al registro */}
                  <Route path="*" element={<NotFoundPage />} />
                </Routes>
                </React.Suspense>

                {/* Aviso de cookies - aparece en todas las pantallas */}
                <CookieConsent />
                {/* Controles de accesibilidad (modo oscuro + zoom) */}
                <DarkZoomWidget />
              </div>
            </BrowserRouter>
          </AuthProvider>
        </PersistGate>
      </Provider>
    </ErrorBoundary>
  </React.StrictMode>
);
