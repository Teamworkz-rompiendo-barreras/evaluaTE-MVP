// Sentry se descarga solo cuando la persona acepta el aviso de
// cookies. Antes se importaba al arrancar y sus ~240 KB se bajaban
// siempre, también para quien rechazaba. Hasta que se inicia, las
// funciones de este módulo no hacen nada.
import { scrubBreadcrumbMessage } from './utils/breadcrumbs';

type SentryModule = typeof import('@sentry/react');

let Sentry: SentryModule | null = null;
let loading: Promise<void> | null = null;

const sentryEnabled = import.meta.env['VITE_ENABLE_SENTRY_DEBUG'] === 'true' || import.meta.env.PROD;

/** Ejecuta `fn` con Sentry solo si ya está iniciado. */
export function withSentryLoaded(fn: (sentry: SentryModule) => void): void {
  if (Sentry) fn(Sentry);
}

// Inicializar Sentry (solo tras el consentimiento)
export function initSentry(): Promise<void> {
  const dsn = import.meta.env['VITE_SENTRY_DSN'];

  // Solo inicializar si hay DSN y está habilitado
  if (!dsn || !sentryEnabled) return Promise.resolve();
  if (loading) return loading;

  loading = import('@sentry/react')
    .then((sdk) => {
      sdk.init({
        dsn,
        // Ni IP ni cabeceras ni datos de la persona por defecto.
        sendDefaultPii: false,
        // Solo errores: ni grabación de la pantalla ni trazas de navegación.
        // La política de privacidad dice exactamente esto.
        tracesSampleRate: 0,

        beforeBreadcrumb(breadcrumb) {
          if (breadcrumb.category?.startsWith('ui.') && typeof breadcrumb.message === 'string') {
            breadcrumb.message = scrubBreadcrumbMessage(breadcrumb.message);
          }
          return breadcrumb;
        },

        beforeSend(event) {
          // Un trozo de la aplicación que no carga tras un despliegue
          // se resuelve recargando: no es un error que investigar.
          if (event.exception?.values?.[0]?.type === 'ChunkLoadError') return null;
          return event;
        },

        environment: import.meta.env.MODE,
        release: import.meta.env['VITE_APP_VERSION'] || '1.0.0',

        initialScope: {
          tags: {
            app: 'evaluate',
            version: import.meta.env['VITE_APP_VERSION'] || '1.0.0',
          },
        },
      });
      Sentry = sdk;
    })
    .catch((error) => {
      loading = null;
      console.error('Error al iniciar Sentry:', error);
    });
  return loading;
}

// Función para reportar errores manualmente
export function reportError(error: Error, context?: Record<string, unknown>) {
  if (!Sentry) return;
  try {
    Sentry.captureException(error, {
      extra: context,
      tags: {
        source: 'manual_report',
      },
    });
  } catch (e) {
    console.error('Error al reportar a Sentry:', e);
  }
}
