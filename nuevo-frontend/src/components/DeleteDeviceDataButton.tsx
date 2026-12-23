import { useEffect, useRef, useState } from 'react';
import { useAppDispatch } from '../app/hooks';
import { resetEvaluationState, wipeLocalEvaluation } from '../utils/evaluationReset';
import { apiFetch } from '../utils/api';
import { setFlashNotice } from '../utils/flashNotice';
import { clearToken, getStoredToken, getTokenInfo } from '../utils/session';
import { useAuth } from '../context/AuthContext';

/**
 * «Borrar todos mis datos»: borra la evaluación en este dispositivo y
 * en la cuenta (queda solo el correo, para poder volver a entrar).
 * Pide confirmación en la propia página. `onDeleted` deja que la
 * página limpie su formulario cuando el borrado no cambia de ruta.
 */
export default function DeleteDeviceDataButton({ onDeleted }: { onDeleted?: () => void }) {
  const dispatch = useAppDispatch();
  const { invalidateSyncToken, beginLeaving } = useAuth();
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const openRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const wasConfirming = useRef(false);

  // El foco sigue a lo que aparece: al panel al abrirlo y al botón al cancelar.
  useEffect(() => {
    if (confirming) panelRef.current?.focus();
    else if (wasConfirming.current) openRef.current?.focus();
    wasConfirming.current = confirming;
  }, [confirming]);

  const cancel = () => setConfirming(false);

  // Se sale recargando la página, como al cerrar sesión: no queda nada
  // de la evaluación en memoria y ninguna redirección de la ruta
  // protegida, que acaba de quedarse sin sesión, puede adelantarse.
  const leaveTo = (path: string, notice: 'datos-borrados' | 'borrado-local') => {
    setFlashNotice(notice);
    window.location.assign(path);
  };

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
      let expired = false;
      try {
        const resp = await apiFetch('/api/account/data', { method: 'DELETE', token });
        deleted = resp.ok;
        expired = resp.status === 401;
      } catch { deleted = false; }
      if (expired) {
        // Sesión caducada: reintentar daría siempre el mismo error. Se
        // borra lo de este dispositivo y se explica cómo borrar el resto.
        beginLeaving('Borrando tus datos…');
        resetEvaluationState(dispatch);
        clearToken();
        await wipeLocalEvaluation();
        onDeleted?.();
        leaveTo('/acceso', 'borrado-local');
        return;
      }
      if (!deleted) {
        setDeleting(false);
        setDeleteError('No hemos podido borrar tus datos. No se ha borrado nada. Inténtalo de nuevo.');
        return;
      }
      // EV-32: barrera de sincronización. El token borrado queda
      // invalidado antes de limpiar el estado: ninguna subida con
      // debounce ni sincronización en vuelo recrea el snapshot.
      invalidateSyncToken(token);
    }
    beginLeaving('Borrando tus datos…');
    resetEvaluationState(dispatch);
    // La salida es completa también en memoria: sin token, el
    // contexto de sesión deja de mostrar la cuenta borrada.
    clearToken();
    onDeleted?.();
    await wipeLocalEvaluation();
    leaveTo('/register/contact', 'datos-borrados');
  };

  if (!confirming) {
    return (
      <button ref={openRef} type="button" onClick={() => setConfirming(true)} className="btn-link is-danger">
        Borrar todos mis datos
      </button>
    );
  }

  return (
    <div
      ref={panelRef}
      tabIndex={-1}
      role="group"
      aria-labelledby="borrar-titulo"
      className="alert alert-error space-y-3 text-left"
    >
      <h2 id="borrar-titulo" className="text-lg">¿Borrar todos tus datos?</h2>
      <p>
        Se borran tu nombre, tus respuestas, tu currículum (CV) y tu informe, en este dispositivo y en nuestro
        servidor. Solo guardamos tu correo, por si quieres volver a entrar. No se puede deshacer.
      </p>
      {deleteError && <p className="font-semibold" role="alert">{deleteError}</p>}
      <div className="flex flex-col gap-3 sm:flex-row">
        <button type="button" onClick={() => void handleDelete()} disabled={deleting} aria-busy={deleting} className="btn btn-danger">
          {deleting ? 'Borrando…' : 'Sí, borrar mis datos'}
        </button>
        <button type="button" onClick={cancel} disabled={deleting} className="btn btn-secondary">
          No, conservarlos
        </button>
      </div>
    </div>
  );
}
