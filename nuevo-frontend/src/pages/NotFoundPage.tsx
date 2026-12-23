import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { usePageTitle } from '../hooks/usePageTitle';

/** Dirección que no existe: se explica y se ofrecen salidas claras. */
export default function NotFoundPage() {
  usePageTitle('Página no encontrada · EvalúaTE');

  // Que los buscadores no guarden direcciones que no existen.
  useEffect(() => {
    const meta = document.createElement('meta');
    meta.name = 'robots';
    meta.content = 'noindex';
    document.head.appendChild(meta);
    return () => meta.remove();
  }, []);

  return (
    <div className="mx-auto w-full max-w-xl px-4 py-8">
      <div className="card space-y-4">
        <h1>No encontramos esta página</h1>
        <p>La dirección no existe o ha cambiado. Tu evaluación no se ha perdido.</p>
        <div className="flex flex-col gap-3 sm:flex-row">
          <Link to="/games" className="btn btn-primary">Seguir con mi evaluación</Link>
          <Link to="/" className="btn btn-secondary">Ir al inicio</Link>
        </div>
      </div>
    </div>
  );
}
