import { useState } from 'react';
import { getStoredToken } from '../utils/session';

/**
 * Código de recuperación personal (sin WhatsApp, auditoría
 * 2026-12-22). Sustituye a la confirmación por WhatsApp: la persona
 * guarda su código y puede volver con correo + código si no le
 * llega el correo. En servidor solo queda su hash; regenerar
 * invalida el anterior y usarlo lo rota.
 */
export function RecoveryCodeSave({
  code,
  onConfirmed,
  confirmLabel = 'Continuar',
}: {
  code: string;
  onConfirmed: () => void;
  confirmLabel?: string;
}) {
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  const download = () => {
    const blob = new Blob(
      [
        'Tu código de recuperación de EvaluaTE\n\n' +
          `${code}\n\n` +
          'Guárdalo en un lugar seguro. Te permite volver a tu evaluación\n' +
          'con tu correo si no te llega el código por correo.\n' +
          'No lo compartas: quien lo tenga podría entrar en tu cuenta.\n' +
          'Al usarlo, EvaluaTE te dará uno nuevo.\n',
      ],
      { type: 'text/plain;charset=utf-8' },
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'codigo-recuperacion-evaluate.txt';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="border border-blue-300 dark:border-blue-600 bg-blue-50 dark:bg-slate-900 rounded-lg p-4 space-y-3">
      <h2 className="font-semibold dark:text-gray-100">Guarda tu código de recuperación</h2>
      <p className="text-sm text-gray-700 dark:text-gray-300">
        Este código te permite volver a tu evaluación con tu correo si no te
        llega el código por correo. Guárdalo en un lugar seguro. No lo
        compartas: quien lo tenga podría entrar en tu cuenta. Puedes copiarlo
        o descargarlo. Si lo pierdes, podremos ayudarte a recuperar el acceso,
        pero tardará más.
      </p>
      <p
        className="text-center text-xl font-bold tracking-widest bg-white dark:bg-gray-800 rounded-lg py-3 px-2 break-all"
        aria-label={`Tu código de recuperación es ${code.split('').join(' ')}`}
      >
        {code}
      </p>
      <div className="flex flex-wrap gap-3">
        <button
          type="button"
          onClick={() => void copy()}
          className="border border-blue-700 dark:border-blue-300 text-blue-900 dark:text-blue-100 font-semibold py-2 px-4 rounded min-h-[44px] focus:outline-none focus:ring-4 focus:ring-blue-300"
        >
          {copied ? 'Copiado' : 'Copiar el código'}
        </button>
        <button
          type="button"
          onClick={download}
          className="border border-blue-700 dark:border-blue-300 text-blue-900 dark:text-blue-100 font-semibold py-2 px-4 rounded min-h-[44px] focus:outline-none focus:ring-4 focus:ring-blue-300"
        >
          Descargar el código
        </button>
      </div>
      <div className="flex items-start gap-2">
        <input
          id="recovery-saved"
          type="checkbox"
          checked={saved}
          onChange={(e) => setSaved(e.target.checked)}
          className="mt-1 w-6 h-6 min-w-6"
        />
        <label htmlFor="recovery-saved" className="text-sm dark:text-gray-200 min-h-[44px]">
          He guardado mi código de recuperación y entiendo que debo mantenerlo en secreto.
        </label>
      </div>
      <button
        type="button"
        disabled={!saved}
        onClick={onConfirmed}
        className="w-full bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white font-semibold py-3 px-4 rounded min-h-[44px] focus:outline-none focus:ring-4 focus:ring-blue-300"
      >
        {confirmLabel}
      </button>
    </div>
  );
}

export default function RecoveryCodePanel({ hasRecoveryCode }: { hasRecoveryCode?: boolean }) {
  const [code, setCode] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const regenerate = async () => {
    setBusy(true);
    setError('');
    try {
      const token = getStoredToken();
      const resp = await fetch('/api/auth/recovery-code', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: '{}',
      });
      const payload = await resp.json().catch(() => ({}));
      if (!resp.ok || !payload.recovery_code) {
        setError('No hemos podido crear tu código de recuperación ahora. Puedes seguir con tu evaluación e intentarlo más tarde.');
        return;
      }
      setCode(payload.recovery_code);
    } catch {
      setError('No hemos podido crear tu código de recuperación ahora. Revisa tu conexión e inténtalo de nuevo.');
    } finally {
      setBusy(false);
    }
  };

  if (code) {
    return <RecoveryCodeSave code={code} onConfirmed={() => setCode(null)} confirmLabel="Ya lo he guardado" />;
  }

  return (
    <div className="border border-gray-200 dark:border-gray-600 rounded-lg p-4 space-y-3">
      <h2 className="font-semibold dark:text-gray-100">Tu código de recuperación</h2>
      <p className="text-sm text-gray-600 dark:text-gray-400">
        {hasRecoveryCode
          ? 'Ya tienes un código de recuperación guardado por ti. Si lo has perdido, crea uno nuevo: el anterior dejará de servir.'
          : 'Crea tu código de recuperación y guárdalo: te permitirá volver a tu evaluación con tu correo si no te llega el código por correo.'}{' '}
        Ya no usamos WhatsApp para acceder ni confirmar tu cuenta, para proteger tus datos.
      </p>
      {error && (
        <p className="text-sm text-red-700 dark:text-red-300" role="alert">{error}</p>
      )}
      <button
        type="button"
        disabled={busy}
        onClick={() => void regenerate()}
        className="border border-blue-700 dark:border-blue-300 text-blue-900 dark:text-blue-100 font-semibold py-2 px-4 rounded min-h-[44px] disabled:opacity-50 focus:outline-none focus:ring-4 focus:ring-blue-300"
      >
        {busy ? 'Creando…' : hasRecoveryCode ? 'Crear un código nuevo' : 'Crear mi código de recuperación'}
      </button>
    </div>
  );
}
