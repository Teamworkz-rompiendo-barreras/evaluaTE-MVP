import React from 'react';
import { reportError } from '../sentry';

interface State { hasError: boolean; error?: Error }

/** Un fallo al pintar una pantalla no deja la página en blanco. */
class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  override state: State = { hasError: false };

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  override componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    reportError(error, { componentStack: errorInfo.componentStack });
  }

  override render() {
    if (!this.state.hasError) return this.props.children;
    return <ErrorScreen outdated={isChunkLoadError(this.state.error)} />;
  }
}

/** La app se actualizó mientras estaba abierta y falta un archivo antiguo. */
const isChunkLoadError = (error?: Error): boolean =>
  Boolean(
    error &&
      (error.name === 'ChunkLoadError' ||
        error.message?.includes('Failed to fetch dynamically imported module') ||
        error.message?.includes('Importing a module script failed')),
  );

function ErrorScreen({ outdated }: { outdated: boolean }) {
  return (
    <main className="mx-auto w-full max-w-xl px-4 py-8">
      <div className="card space-y-4" role="alert">
        <h1>{outdated ? 'Hay una versión nueva' : 'Algo ha fallado'}</h1>
        <p>
          {outdated
            ? 'Hemos actualizado EvalúaTE mientras la tenías abierta. Vuelve a cargar la página para seguir. Tus respuestas están guardadas.'
            : 'No hemos podido mostrar esta pantalla. Tus respuestas están guardadas. Vuelve a cargar la página.'}
        </p>
        <button type="button" onClick={() => window.location.reload()} className="btn btn-primary">
          Volver a cargar la página
        </button>
        {!outdated && (
          <p>
            Si sigue igual, escríbenos a <a href="mailto:hola@teamworkz.co">hola@teamworkz.co</a>.
          </p>
        )}
      </div>
    </main>
  );
}

export default ErrorBoundary;
