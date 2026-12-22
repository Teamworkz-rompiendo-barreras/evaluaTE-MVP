import { useEffect, useRef, useState } from 'react';
import logo from '../assets/Logo_teamworkz.png';
import {
  normalizeConfirmCode,
  normalizeWhatsapp,
  outcomeForResponse,
  validateEquipoForm,
  type EquipoErrors,
} from '../utils/equipoConfirmar';

// EV-24: página interna del equipo para confirmar códigos de acceso por
// WhatsApp. EV-26: también los códigos de registro «EV-XXXXXX».
// Reutiliza POST /api/auth/whatsapp-confirm (EV-15); sustituye el
// pegado de comandos en la consola del navegador usado durante las pruebas.
// La clave del equipo vive solo en memoria de esta pestaña: no se guarda en
// almacenamiento del navegador, no viaja en la URL y desaparece al recargar
// o cerrar la pestaña.

export default function EquipoConfirmarPage() {
  const [token, setToken] = useState('');
  const [whatsapp, setWhatsapp] = useState('');
  const [code, setCode] = useState('');
  const [errors, setErrors] = useState<EquipoErrors>({});
  const [serverError, setServerError] = useState('');
  const [success, setSuccess] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const summaryRef = useRef<HTMLDivElement>(null);
  const successRef = useRef<HTMLParagraphElement>(null);
  const tokenRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    document.title = 'EvaluaTE · Confirmación del equipo | Teamworkz';
    const meta = document.createElement('meta');
    meta.name = 'robots';
    meta.content = 'noindex, nofollow';
    document.head.appendChild(meta);
    return () => {
      document.head.removeChild(meta);
    };
  }, []);

  const focusSummary = () => {
    window.setTimeout(() => summaryRef.current?.focus(), 0);
  };

  const clearToken = () => {
    setToken('');
    setSuccess('');
    setServerError('');
    window.setTimeout(() => tokenRef.current?.focus(), 0);
  };

  const confirm = async () => {
    const errs = validateEquipoForm(token, whatsapp, code);
    setServerError('');
    setSuccess('');
    if (Object.keys(errs).length > 0) {
      setErrors(errs);
      focusSummary();
      return;
    }
    setErrors({});
    setSubmitting(true);
    try {
      const resp = await fetch('/api/auth/whatsapp-confirm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Admin-Token': token.trim() },
        body: JSON.stringify({ whatsapp: normalizeWhatsapp(whatsapp), code: normalizeConfirmCode(code) ?? code.trim() }),
      });
      const payload = await resp.json().catch(() => ({}));
      const outcome = outcomeForResponse(resp.status, payload);
      if (outcome.kind === 'verificado') {
        setSuccess(outcome.message);
        setCode('');
        window.setTimeout(() => successRef.current?.focus(), 0);
      } else if (outcome.kind === 'codigo-invalido') {
        setErrors({ code: outcome.message });
        focusSummary();
      } else {
        setServerError(outcome.message);
        focusSummary();
      }
    } catch {
      setServerError('No hay conexión con el servidor. Revisa tu acceso a internet e inténtalo de nuevo.');
      focusSummary();
    } finally {
      setSubmitting(false);
    }
  };

  const errorEntries = Object.entries(errors) as Array<[keyof EquipoErrors, string]>;
  const fieldLabels: Record<keyof EquipoErrors, string> = {
    token: 'Clave del equipo',
    whatsapp: 'WhatsApp de la persona',
    code: 'Código del mensaje',
  };

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-900 flex items-center justify-center p-4">
      <main className="max-w-md w-full bg-white dark:bg-gray-800 rounded-lg shadow-lg p-8 space-y-6">
        <div className="flex justify-center">
          <img src={logo} alt="Teamworkz" className="h-16 bg-teamworkz-navy rounded px-3 py-2" />
        </div>
        <h1 className="text-2xl font-bold text-center dark:text-gray-100">
          Confirmación de códigos del equipo
        </h1>
        <p className="text-sm text-gray-600 dark:text-gray-400">
          Página interna de Teamworkz. Cuando una persona envíe su código por
          WhatsApp —de acceso (6 números) o de registro (EV-…)—, escribe aquí
          su número y el código de su mensaje para confirmarlo. El código
          caduca en 10 minutos.
        </p>

        {(errorEntries.length > 0 || serverError) && (
          <div
            ref={summaryRef}
            tabIndex={-1}
            role="alert"
            className="border-l-4 border-red-500 bg-red-50 dark:bg-slate-900 p-4 rounded focus:outline-none focus:ring-2 focus:ring-red-400"
          >
            <h2 className="font-bold text-red-800 dark:text-red-200 mb-2">Hay un problema</h2>
            {serverError && <p className="text-sm text-red-700 dark:text-red-300 mb-2">{serverError}</p>}
            <ul className="list-disc list-inside text-sm space-y-1">
              {errorEntries.map(([field, msg]) => (
                <li key={field}>
                  <a href={`#${field}`} className="text-red-700 dark:text-red-300 underline">
                    {fieldLabels[field]}: {msg}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        )}

        {success && (
          <p
            ref={successRef}
            tabIndex={-1}
            className="text-sm text-green-800 dark:text-green-200 bg-green-50 dark:bg-slate-900 border border-green-300 dark:border-green-700 rounded-lg p-3 focus:outline-none focus:ring-2 focus:ring-green-400"
            role="status"
            aria-live="polite"
          >
            {success}
          </p>
        )}

        <form
          noValidate
          onSubmit={(e) => { e.preventDefault(); void confirm(); }}
          className="space-y-5"
        >
          <div>
            <label htmlFor="token" className="block font-medium dark:text-gray-200">
              Clave del equipo
            </label>
            <input
              ref={tokenRef}
              id="token"
              type="password"
              autoComplete="current-password"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              className={`input mt-1 w-full dark:bg-gray-700 dark:border-gray-600 dark:text-white ${errors.token ? 'border-red-500' : ''}`}
              aria-invalid={errors.token ? 'true' : 'false'}
              aria-describedby={errors.token ? 'token-error' : 'token-help'}
            />
            <p id="token-help" className="text-sm text-gray-600 dark:text-gray-400 mt-1">
              Se queda solo en esta pestaña mientras no la cierres ni la
              recargues. No la compartas por chat ni por correo.
            </p>
            {errors.token && (
              <p id="token-error" className="text-red-600 dark:text-red-400 mt-1 text-sm font-medium">
                {errors.token}
              </p>
            )}
          </div>

          <div>
            <label htmlFor="whatsapp" className="block font-medium dark:text-gray-200">
              WhatsApp de la persona (+34 por defecto)
            </label>
            <input
              id="whatsapp"
              type="tel"
              autoComplete="off"
              inputMode="tel"
              placeholder="600 000 000"
              value={whatsapp}
              onChange={(e) => setWhatsapp(e.target.value)}
              className={`input mt-1 w-full dark:bg-gray-700 dark:border-gray-600 dark:text-white ${errors.whatsapp ? 'border-red-500' : ''}`}
              aria-invalid={errors.whatsapp ? 'true' : 'false'}
              aria-describedby={errors.whatsapp ? 'whatsapp-error' : 'whatsapp-help'}
            />
            <p id="whatsapp-help" className="text-sm text-gray-600 dark:text-gray-400 mt-1">
              El número desde el que envió el mensaje. Escribe los 9 dígitos; si es de otro país, añade el prefijo.
            </p>
            {errors.whatsapp && (
              <p id="whatsapp-error" className="text-red-600 dark:text-red-400 mt-1 text-sm font-medium">
                {errors.whatsapp}
              </p>
            )}
          </div>

          <div>
            <label htmlFor="code" className="block font-medium dark:text-gray-200">
              Código del mensaje
            </label>
            <input
              id="code"
              type="text"
              inputMode="text"
              autoComplete="off"
              autoCapitalize="characters"
              maxLength={12}
              placeholder="123456 o EV-ABC123"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              className={`input mt-1 w-full text-center text-2xl tracking-widest uppercase dark:bg-gray-700 dark:border-gray-600 dark:text-white ${errors.code ? 'border-red-500' : ''}`}
              aria-invalid={errors.code ? 'true' : 'false'}
              aria-describedby={errors.code ? 'code-error' : 'code-help'}
            />
            <p id="code-help" className="text-sm text-gray-600 dark:text-gray-400 mt-1">
              Código de acceso (6 números) o código de registro (EV-…), tal
              como aparece en el mensaje de WhatsApp recibido. Puedes pegarlo
              tal cual: aceptamos espacios y minúsculas.
            </p>
            {errors.code && (
              <p id="code-error" className="text-red-600 dark:text-red-400 mt-1 text-sm font-medium">
                {errors.code}
              </p>
            )}
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="w-full bg-teamworkz-violet text-white font-semibold py-3 px-4 rounded-lg min-h-[44px] disabled:opacity-60 focus:outline-none focus:ring-4 focus:ring-violet-300"
          >
            {submitting ? 'Confirmando…' : 'Confirmar código'}
          </button>
        </form>

        <div className="text-center">
          <button
            type="button"
            onClick={clearToken}
            className="font-semibold underline py-2 min-h-[44px] dark:text-gray-100 focus:outline-none focus:ring-4 focus:ring-violet-300 rounded px-2"
          >
            Borrar la clave de esta pantalla
          </button>
          <p className="text-sm text-gray-600 dark:text-gray-400 mt-2">
            Si el código ha caducado, pide a la persona que solicite uno
            nuevo en su pantalla de acceso o de registro y te envíe el nuevo.
          </p>
        </div>
      </main>
    </div>
  );
}
