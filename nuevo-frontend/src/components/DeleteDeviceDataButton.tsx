import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAppDispatch } from '../app/hooks';
import { resetPersonalState } from '../features/personal/personalSlice';
import { resetGameState } from '../features/games/gameSlice';
import { resetProgressState } from '../features/progress/progressSlice';
import { persistor } from '../app/store';
import { clearDeviceEvaluationData, clearToken, getStoredToken, getTokenInfo } from '../utils/session';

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
  const [confirming, setConfirming] = useState(false);

  const handleDelete = async () => {
    // EV-15: con cuenta, el borrado alcanza también al servidor
    // (progreso, CV e informe de la cuenta; la cuenta queda vacía).
    const token = getStoredToken();
    if (token && getTokenInfo(token)?.isAccount) {
      try {
        await fetch('/api/account/data', {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` },
        });
      } catch { /* el borrado local continúa igualmente */ }
    }
    dispatch(resetPersonalState());
    dispatch(resetGameState());
    dispatch(resetProgressState());
    clearDeviceEvaluationData();
    // EV-25: la salida es completa también en memoria: sin token,
    // el contexto de sesión deja de mostrar la cuenta borrada.
    clearToken();
    try { await persistor.purge(); } catch { /* ignore */ }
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
        Borrar mis datos de este dispositivo
      </button>
    );
  }

  return (
    <div className="border border-red-300 dark:border-red-700 bg-red-50 dark:bg-slate-900 rounded-lg p-4" role="alert">
      <p className="text-sm text-red-900 dark:text-red-100 mb-3">
        Se borrarán tu borrador, tu progreso, tu CV y tu informe, tanto en este dispositivo
        como en tu cuenta. Esta acción no se puede deshacer.
      </p>
      <div className="flex flex-wrap gap-3">
        <button
          type="button"
          onClick={handleDelete}
          className="bg-red-700 hover:bg-red-800 text-white font-semibold py-2 px-4 rounded focus:outline-none focus:ring-4 focus:ring-red-300 min-h-[44px]"
        >
          Sí, borrar mis datos
        </button>
        <button
          type="button"
          onClick={() => setConfirming(false)}
          className="border border-gray-300 dark:border-gray-500 font-semibold py-2 px-4 rounded focus:outline-none focus:ring-4 focus:ring-blue-300 dark:text-gray-100 min-h-[44px]"
        >
          Cancelar
        </button>
      </div>
    </div>
  );
}
