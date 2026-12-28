import React from 'react';
import ReactDOM from 'react-dom/client';
import { Provider } from 'react-redux';
import { PersistGate } from 'redux-persist/integration/react';
import { BrowserRouter, Routes, Route } from 'react-router-dom';

import { store, persistor } from './app/store';
import { AuthProvider } from './context/AuthContext';
import AppShell, { LoadingScreen } from './components/AppShell';
import CookieConsent from './components/CookieConsent';
import ErrorBoundary from './components/ErrorBoundary';
import ProtectedRoute from './components/ProtectedRoute';
import LandingPage from './pages/LandingPage';
import { applySystemTheme } from './utils/theme';

// Tipografías de teamworkz.co servidas desde la propia web (sin Google
// Fonts, que recibiría la IP de cada visitante).
import '@fontsource/atkinson-hyperlegible/400.css';
import '@fontsource/atkinson-hyperlegible/700.css';
import '@fontsource/epilogue/700.css';
import '@fontsource/epilogue/800.css';
import './index.css';

// Antes de pintar la aplicación: claro si el sistema está en claro,
// oscuro solo si el sistema pide oscuro.
applySystemTheme();

const CHUNK_RELOAD_KEY = 'lazy-chunk-refresh';

// Cada pantalla se descarga al entrar en ella. Si falla porque hay una
// versión nueva publicada (los nombres de fichero cambian), se recarga
// la página una sola vez para coger la versión actual.
const lazyPage = (load: () => Promise<{ default: React.ComponentType }>) =>
  React.lazy(async () => {
    try {
      const page = await load();
      sessionStorage.removeItem(CHUNK_RELOAD_KEY);
      return page;
    } catch (error) {
      if (!sessionStorage.getItem(CHUNK_RELOAD_KEY)) {
        sessionStorage.setItem(CHUNK_RELOAD_KEY, '1');
        window.location.reload();
        return new Promise<never>(() => {});
      }
      sessionStorage.removeItem(CHUNK_RELOAD_KEY);
      throw error;
    }
  });

const DatosPersonalesPage = lazyPage(() => import('./pages/DatosPersonalesPage'));
const LoginPage = lazyPage(() => import('./pages/LoginPage'));
const PreferencesStep = lazyPage(() => import('./features/personal/PreferencesStep'));
const GameDashboardPage = lazyPage(() => import('./pages/GameDashboardPage'));
const GameScenePage = lazyPage(() => import('./pages/GameScenePage'));
const GameAnswersPage = lazyPage(() => import('./pages/GameAnswersPage'));
const UploadCVPage = lazyPage(() => import('./pages/UploadCVPage'));
const ResultadosPage = lazyPage(() => import('./pages/ResultadosPage'));
const PrivacidadPage = lazyPage(() => import('./pages/PrivacidadPage'));
const AccesibilidadPage = lazyPage(() => import('./pages/AccesibilidadPage'));
const ComentariosPage = lazyPage(() => import('./pages/ComentariosPage'));
const NotFoundPage = lazyPage(() => import('./pages/NotFoundPage'));

const rootElement = document.getElementById('root');
if (!rootElement) throw new Error('No se encontró el elemento root');

ReactDOM.createRoot(rootElement).render(
  <React.StrictMode>
    <ErrorBoundary>
      <Provider store={store}>
        <PersistGate loading={null} persistor={persistor}>
          <AuthProvider>
            <BrowserRouter>
              <AppShell banner={<CookieConsent />}>
                <React.Suspense fallback={<LoadingScreen />}>
                  <Routes>
                    <Route path="/" element={<LandingPage />} />
                    <Route path="/acceso" element={<LoginPage />} />
                    <Route path="/privacidad" element={<PrivacidadPage />} />
                    <Route path="/accesibilidad" element={<AccesibilidadPage />} />

                    {/* Registro: datos de contacto y preferencias */}
                    <Route path="/register/contact" element={<DatosPersonalesPage />} />
                    <Route
                      path="/register/preferences"
                      element={<ProtectedRoute step="preferences"><PreferencesStep /></ProtectedRoute>}
                    />

                    {/* Actividades */}
                    <Route path="/games" element={<ProtectedRoute step="games"><GameDashboardPage /></ProtectedRoute>} />
                    <Route path="/games/:id" element={<ProtectedRoute step="games"><GameScenePage /></ProtectedRoute>} />
                    <Route
                      path="/games/:id/respuestas"
                      element={<ProtectedRoute step="games"><GameAnswersPage /></ProtectedRoute>}
                    />

                    {/* Currículum e informe */}
                    <Route path="/upload-cv" element={<ProtectedRoute step="uploadCV"><UploadCVPage /></ProtectedRoute>} />
                    <Route path="/resultados" element={<ProtectedRoute step="resultados"><ResultadosPage /></ProtectedRoute>} />

                    <Route path="/comentarios" element={<ComentariosPage />} />
                    <Route path="*" element={<NotFoundPage />} />
                  </Routes>
                </React.Suspense>
              </AppShell>
            </BrowserRouter>
          </AuthProvider>
        </PersistGate>
      </Provider>
    </ErrorBoundary>
  </React.StrictMode>,
);
