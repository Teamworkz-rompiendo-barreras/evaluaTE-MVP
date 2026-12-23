import { useRef, useState } from 'react';
import { RecoveryCodeSave } from './RecoveryCodePanel';
import { apiErrorMessage, apiFetch } from '../utils/api';
import { getStoredToken } from '../utils/session';

/**
 * El código de recuperación solo se enseña al crearlo. Quien no lo
 * apuntó puede pedir otro desde aquí; el anterior deja de servir.
 */
export default function NewRecoveryCode() {
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);

  const create = async () => {
    setError('');
    setWorking(true);
    try {
      const response = await apiFetch('/api/auth/recovery-code', { method: 'POST', token: getStoredToken() });
      if (!response.ok) {
        setError(await apiErrorMessage(response, 'No hemos podido crear el código. Inténtalo de nuevo.'));
        return;
      }
      setCode(String((await response.json()).recovery_code ?? ''));
    } catch {
      setError('No hemos podido conectar. Revisa tu conexión e inténtalo de nuevo.');
    } finally {
      setWorking(false);
    }
  };

  if (code) {
    return (
      <div className="w-full max-w-xl">
        <RecoveryCodeSave
          code={code}
          keepScroll
          onConfirmed={() => {
            setCode('');
            window.setTimeout(() => buttonRef.current?.focus(), 0);
          }}
          confirmLabel="Ya lo he guardado"
        />
      </div>
    );
  }

  return (
    <div>
      <button ref={buttonRef} type="button" className="btn-link" disabled={working} onClick={() => void create()}>
        {working ? 'Creando el código…' : 'Crear un código de recuperación nuevo'}
      </button>
      <p className="field-help">Sirve para entrar si no te llega el correo. El código anterior dejará de funcionar.</p>
      {error && <p className="alert alert-error" role="alert">{error}</p>}
    </div>
  );
}
