import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAppDispatch } from '../app/hooks';
import { resetPersonalState } from '../features/personal/personalSlice';
import { resetGameState } from '../features/games/gameSlice';
import { resetProgressState } from '../features/progress/progressSlice';
import { persistor } from '../app/store';
import { clearDeviceEvaluationData, clearToken, getStoredToken, getTokenInfo } from '../utils/session';
import { useAuth } from '../context/AuthContext';

/**
 * EV-01: «Borrar mis datos de este dispositivo».
 * Elimina borrador, progreso, CV e informe guardados localmente y
 * vuelve al registro con estado vacío. Pide confirmación en línea.
 * EV-25: también se ofrece en /register/contact con sesión activa
 * (salida siempre alcanzable); `onDeleted` permite a la página
 * limpiar su formulario cuando el borrado ocurre sin cambiar de ruta.
 */
export default function DeleteDeviceDataButton({ onDeleted }: { onDeleted?: () => void }) {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const { invalidateSyncToken } = useAuth();
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');

  const handleDelete = async () => {
    setDeleteError('');
    setDeleting(true);
    // EV-15: con cuenta, el borrado alcanza también al servidor
    // (progreso, CV e informe de la cuenta; la cuenta queda vacía).
    // EV-32: la respuesta se comprueba. Antes un DELETE fallido se
    // ignoraba y la limpieza local seguía: la cuenta conservaba su
    // snapshot en el servidor y al volver renacía en falsa
    // recuperación. Si el servidor no borra, no se limpia nada y
    // la persona lo ve con opción de reintentar.
    const token = getStoredToken();
    if (token && getTokenInfo(token)?.isAccount) {
      let deleted = false;
      try {
        const resp = await fetch('/api/account/data', {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` },
        });
        deleted = resp.ok;
      } catch { deleted = false; }
      if (!deleted) {
        setDeleting(false);
        setDeleteError('No hemos podido borrar tus datos de tu cuenta. Inténtalo de nuevo: no se ha borrado nada todavía.');
        return;
      }
      // EV-32: barrera de sincronización. El token borrado queda
      // invalidado antes de limpiar el estado: ninguna subida con
      // debounce ni sincronización en vuelo recrea el snapshot.
      invalidateSyncToken(token);
    }
    dispatch(resetPersonalState());
    dispatch(resetGameState());
    dispatch(resetProgressState());
    clearDeviceEvaluationData();
    // EV-25: la salida es completa también en memoria: sin token,
    // el contexto de sesión deja de mostrar la cuenta borrada.
    clearToken();
    try { await persistor.purge(); persistor.pause(); } catch { /* ignore */ }
    setDeleting(false);
    onDeleted?.();
    navigate('/register/contact');
  };

  if (!confirming) {
    return (
      <button
        type="button"
        onClick={() => setConfirming(true)}
        className="text-sm font-semibold text-red-700 dark:text-red-300 underline focus:outline-none focus:ring-4 focus:ring-red-300 rounded px-2 py-2 min-h-[44px]"
      >
        Borrar todos mis datos
      </button>
    );
  }

  return (
    <div className="border border-red-300 dark:border-red-700 bg-red-50 dark:bg-slate-900 rounded-lg p-4" role="alert">
      <p className="text-sm text-red-900 dark:text-red-100 mb-3">
        Se borrarán tu nombre, tu progreso, tu CV y tu informe, en este dispositivo y en
        nuestro servidor. Solo guardaremos tu correo, por si quieres volver a entrar.
        Esta acción no se puede deshacer.
      </p>
      {deleteError && (
        <p className="text-sm font-medium text-red-800 dark:text-red-200 mb-3">{deleteError}</p>
      )}
      <div className="flex flex-wrap gap-3">
        <button
          type="button"
          onClick={handleDelete}
          disabled={deleting}
          aria-busy={deleting}
          className="bg-red-700 hover:bg-red-800 disabled:opacity-60 text-white font-semibold py-2 px-4 rounded focus:outline-none focus:ring-4 focus:ring-red-300 min-h-[44px]"
        >
          {deleting ? 'Borrando…' : 'Sí, borrar mis datos'}
        </button>
        <button
          type="button"
          onClick={() => setConfirming(false)}
          disabled={deleting}
          className="border border-gray-300 dark:border-gray-500 font-semibold py-2 px-4 rounded focus:outline-none focus:ring-4 focus:ring-blue-300 dark:text-gray-100 min-h-[44px]"
        >
          Cancelar
        </button>
      </div>
    </div>
  );
}
