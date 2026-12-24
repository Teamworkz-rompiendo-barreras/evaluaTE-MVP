import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Download } from 'lucide-react';
import { usePageTitle } from '../hooks/usePageTitle';
import { apiErrorMessage, apiFetch } from '../utils/api';
import { getStoredToken } from '../utils/session';

interface Comentario {
  fecha: string;
  valoracion: string;
  comentario: string;
}

const day = (iso: string) => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? 'Sin fecha'
    : date.toLocaleDateString('es-ES', { day: 'numeric', month: 'long', year: 'numeric' });
};

/** Celda de CSV. Un texto que empieza como una fórmula no se ejecuta en la hoja de cálculo. */
const cell = (value: string) => `"${(/^[=+\-@\t\r]/.test(value) ? `'${value}` : value).replace(/"/g, '""')}"`;

function download(rows: Comentario[]) {
  const lines = [['Fecha', 'Valoración', 'Comentario'], ...rows.map((r) => [r.fecha.slice(0, 10), r.valoracion, r.comentario])];
  const csv = '\ufeff' + lines.map((line) => line.map(cell).join(';')).join('\r\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'valoraciones-evaluate.csv';
  link.click();
  URL.revokeObjectURL(url);
}

/** Valoraciones del informe, para el equipo de Teamworkz. */
export default function ComentariosPage() {
  usePageTitle('Valoraciones · EvalúaTE');
  const [rows, setRows] = useState<Comentario[] | null>(null);
  const [error, setError] = useState('');
  const token = getStoredToken();

  useEffect(() => {
    if (!token) return;
    let alive = true;
    void (async () => {
      try {
        const response = await apiFetch('/api/informe-ia/comentarios', { token });
        if (!response.ok) {
          const message = await apiErrorMessage(response, 'No hemos podido leer las valoraciones.');
          if (alive) setError(message);
          return;
        }
        const data = await response.json();
        if (alive) setRows(Array.isArray(data.comentarios) ? data.comentarios : []);
      } catch {
        if (alive) setError('No hemos podido conectar. Revisa tu conexión e inténtalo de nuevo.');
      }
    })();
    return () => { alive = false; };
  }, [token]);

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-8">
      <h1 className="mb-4 text-gray-900">Valoraciones del informe</h1>
      {!token ? (
        <div className="card space-y-4">
          <p>Para ver las valoraciones, entra con tu correo de Teamworkz.</p>
          <Link to="/acceso" state={{ from: { pathname: '/comentarios' } }} className="btn btn-primary">Entrar</Link>
        </div>
      ) : error ? (
        <p className="alert alert-error" role="alert">{error}</p>
      ) : rows === null ? (
        <p role="status">Cargando las valoraciones…</p>
      ) : rows.length === 0 ? (
        <p role="status">Todavía no hay ninguna valoración.</p>
      ) : (
        <>
          <p className="mb-4 text-gray-800">
            {rows.length === 1 ? '1 valoración' : `${rows.length} valoraciones`}, de la más nueva a la más antigua.
          </p>
          <button type="button" className="btn btn-secondary mb-6" onClick={() => download(rows)}>
            <Download aria-hidden="true" size={20} />
            Descargar en CSV
          </button>
          <ul className="list-none space-y-3 p-0">
            {rows.map((row, index) => (
              <li key={index} className="card card-compact">
                <p className="text-sm text-gray-700">{day(row.fecha)}</p>
                <p className="font-bold text-gray-900">¿Te ha servido? {row.valoracion}</p>
                <p className="whitespace-pre-wrap break-words text-gray-800">{row.comentario || 'Sin comentario.'}</p>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
