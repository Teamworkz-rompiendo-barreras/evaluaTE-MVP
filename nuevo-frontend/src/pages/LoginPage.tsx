import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuth, type Account } from '../context/AuthContext';
import logo from '../assets/Logo_teamworkz.png';
import { RecoveryCodeSave } from '../components/RecoveryCodePanel';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

type Errors = Partial<Record<'email' | 'code' | 'recovery_code' | 'contact', string>>;

/**
 * Acceso solo por correo + código de recuperación (sin WhatsApp,
 * auditoría de protección de datos 2026-12-22).
 */
export default function LoginPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const { signIn, expired } = useAuth();
  const [step, setStep] = useState<'contact' | 'code' | 'recovery' | 'recovery-saved'>('contact');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [recoveryCode, setRecoveryCode] = useState('');
  const [newRecoveryCode, setNewRecoveryCode] = useState('');
  const [recoveryNotice, setRecoveryNotice] = useState('');
  const [pendingSession, setPendingSession] = useState<{ token: string; account: Account } | null>(null);
  const [errors, setErrors] = useState<Errors>({});
  const [serverError, setServerError] = useState('');
  const [notice, setNotice] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [resendIn, setResendIn] = useState(0);
  const summaryRef = useRef<HTMLDivElement>(null);
  const codeRef = useRef<HTMLInputElement>(null);

  const from = (location.state as { from?: { pathname?: string } } | null)?.from?.pathname;
  const destination = from && from !== '/acceso' ? from : '/games';

  useEffect(() => {
    document.title = 'EvaluaTE · Accede a tu evaluación | Teamworkz';
  }, []);

  useEffect(() => {
    if (resendIn <= 0) return;
    const t = window.setTimeout(() => setResendIn((s) => s - 1), 1000);
    return () => window.clearTimeout(t);
  }, [resendIn]);

  const focusSummary = () => {
    window.setTimeout(() => summaryRef.current?.focus(), 0);
  };

  const applyServerErrors = (payload: unknown): boolean => {
    const errs = (payload as { detail?: { errors?: Errors } })?.detail?.errors;
    if (errs && typeof errs === 'object') {
      setErrors(errs);
      focusSummary();
      return true;
    }
    return false;
  };

  const validateEmail = (): boolean => {
    const e = email.trim();
    if (!e) {
      setErrors({ email: 'Escribe tu correo electrónico para acceder.' });
      focusSummary();
      return false;
    }
    if (!EMAIL_PATTERN.test(e)) {
      setErrors({ email: 'Escribe un correo válido, por ejemplo nombre@correo.com.' });
      focusSummary();
      return false;
    }
    setErrors({});
    return true;
  };

  const requestCode = async () => {
    setServerError('');
    setNotice('');
    if (!validateEmail()) return;
    setSubmitting(true);
    try {
      const resp = await fetch('/api/auth/request-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim() }),
      });
      const payload = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        if (!applyServerErrors(payload)) {
          setServerError(
            typeof payload?.detail === 'string'
              ? payload.detail
              : 'No hemos podido enviar el código. Inténtalo de nuevo.',
          );
          focusSummary();
        }
        return;
      }
      setStep('code');
      setResendIn(60);
      setNotice('Te hemos enviado un código de 6 dígitos a tu correo. Revisa también la carpeta de correo no deseado.');
      window.setTimeout(() => codeRef.current?.focus(), 0);
    } catch {
      setServerError('No hay conexión con el servidor. Revisa tu acceso a internet e inténtalo de nuevo.');
      focusSummary();
    } finally {
      setSubmitting(false);
    }
  };

  const verifyCode = async () => {
    setServerError('');
    if (!/^\d{6}$/.test(code.trim())) {
      setErrors({ code: 'Escribe el código de 6 dígitos que te hemos enviado.' });
      focusSummary();
      return;
    }
    setErrors({});
    setSubmitting(true);
    try {
      const resp = await fetch('/api/auth/verify-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim(), code: code.trim() }),
      });
      const payload = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        if (!applyServerErrors(payload)) {
          setServerError('El código no es válido o ha caducado. Pide uno nuevo e inténtalo otra vez.');
          focusSummary();
        }
        return;
      }
      // La primera vez que se entra con el código del correo, el
      // servidor cambia el código de recuperación: el del registro
      // deja de servir y hay que guardar el nuevo antes de entrar.
      if (payload.recovery_code) {
        setPendingSession({ token: payload.access_token, account: payload.account });
        setNewRecoveryCode(payload.recovery_code);
        setRecoveryNotice('Hemos comprobado tu correo. Por seguridad, tu código de recuperación ha cambiado y el anterior ya no sirve. Guarda este nuevo antes de continuar.');
        setStep('recovery-saved');
        return;
      }
      await signIn(payload.access_token, payload.account);
      navigate(destination, { replace: true });
    } catch {
      setServerError('No hay conexión con el servidor. Revisa tu acceso a internet e inténtalo de nuevo.');
      focusSummary();
    } finally {
      setSubmitting(false);
    }
  };

  const recoveryLogin = async () => {
    setServerError('');
    setNotice('');
    if (!validateEmail()) return;
    if (!recoveryCode.trim()) {
      setErrors({ recovery_code: 'Escribe tu código de recuperación.' });
      focusSummary();
      return;
    }
    setSubmitting(true);
    try {
      const resp = await fetch('/api/auth/recovery-login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim(), recovery_code: recoveryCode.trim() }),
      });
      const payload = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        if (!applyServerErrors(payload)) {
          setServerError('El código de recuperación no es válido. Revisa que lo has escrito bien o pide un código por correo.');
          focusSummary();
        }
        return;
      }
      // El código usado se rota: hay que guardar el nuevo antes de entrar.
      setPendingSession({ token: payload.access_token, account: payload.account });
      setNewRecoveryCode(payload.recovery_code ?? '');
      setRecoveryNotice('Has entrado con tu código de recuperación. Ese código ya no sirve. Guarda este nuevo antes de continuar.');
      setStep('recovery-saved');
    } catch {
      setServerError('No hay conexión con el servidor. Revisa tu acceso a internet e inténtalo de nuevo.');
      focusSummary();
    } finally {
      setSubmitting(false);
    }
  };

  const enterAfterRecovery = async () => {
    if (!pendingSession) return;
    await signIn(pendingSession.token, pendingSession.account);
    navigate(destination, { replace: true });
  };

  const errorEntries = Object.entries(errors) as Array<[keyof Errors, string]>;
  const fieldLabels: Record<string, string> = {
    email: 'Correo electrónico',
    code: 'Código',
    recovery_code: 'Código de recuperación',
    contact: 'Acceso',
  };

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-900 flex items-center justify-center p-4">
      <main className="max-w-md w-full bg-white dark:bg-gray-800 rounded-lg shadow-lg p-8 space-y-6">
        <div className="flex justify-center">
          <img src={logo} alt="Teamworkz" className="h-16 bg-teamworkz-navy rounded px-3 py-2" />
        </div>
        <h1 className="text-2xl font-bold text-center dark:text-gray-100">Accede a tu evaluación</h1>
        <p className="text-center text-sm text-gray-600 dark:text-gray-400">
          Sin contraseña: te enviamos un código de 6 dígitos a tu correo
          y recuperas tu evaluación donde la dejaste.
        </p>

        {expired && step === 'contact' && (
          <p className="text-sm text-amber-800 dark:text-amber-200 bg-amber-50 dark:bg-slate-900 border border-amber-300 dark:border-amber-600 rounded-lg p-3" role="alert">
            Tu sesión ha caducado. Pide un código para volver a tu evaluación.
          </p>
        )}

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

        {notice && (
          <p className="text-sm text-green-800 dark:text-green-200 bg-green-50 dark:bg-slate-900 border border-green-300 dark:border-green-700 rounded-lg p-3" role="status" aria-live="polite">
            {notice}
          </p>
        )}

        {step === 'recovery-saved' && newRecoveryCode ? (
          <>
            <p className="text-sm text-gray-700 dark:text-gray-300" role="status">
              {recoveryNotice}
            </p>
            <RecoveryCodeSave
              code={newRecoveryCode}
              onConfirmed={() => void enterAfterRecovery()}
              confirmLabel="Ya lo he guardado, entrar en mi evaluación"
            />
          </>
        ) : step === 'contact' || step === 'recovery' ? (
          <form
            noValidate
            onSubmit={(e) => { e.preventDefault(); void (step === 'recovery' ? recoveryLogin() : requestCode()); }}
            className="space-y-5"
          >
            <div>
              <label htmlFor="email" className="block font-medium dark:text-gray-200">Correo electrónico</label>
              <input
                id="email"
                type="email"
                autoComplete="email"
                inputMode="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className={`input mt-1 w-full dark:bg-gray-700 dark:border-gray-600 dark:text-white ${errors.email ? 'border-red-500' : ''}`}
                aria-invalid={errors.email ? 'true' : 'false'}
                aria-describedby={errors.email ? 'email-error' : 'email-help'}
              />
              <p id="email-help" className="text-sm text-gray-600 dark:text-gray-400 mt-1">
                Usa el mismo correo con el que te registraste.
              </p>
              {errors.email && (
                <p id="email-error" className="text-red-600 dark:text-red-400 mt-1 text-sm font-medium">{errors.email}</p>
              )}
            </div>

            {step === 'recovery' && (
              <div>
                <label htmlFor="recovery_code" className="block font-medium dark:text-gray-200">
                  Código de recuperación
                </label>
                <input
                  id="recovery_code"
                  type="text"
                  autoComplete="off"
                  placeholder="EVR-XXXX-XXXX-XXXX"
                  value={recoveryCode}
                  onChange={(e) => setRecoveryCode(e.target.value)}
                  className={`input mt-1 w-full text-center tracking-widest dark:bg-gray-700 dark:border-gray-600 dark:text-white ${errors.recovery_code ? 'border-red-500' : ''}`}
                  aria-invalid={errors.recovery_code ? 'true' : 'false'}
                  aria-describedby={errors.recovery_code ? 'recovery_code-error' : 'recovery_code-help'}
                />
                <p id="recovery_code-help" className="text-sm text-gray-600 dark:text-gray-400 mt-1">
                  Es el código que guardaste al registrarte. Al usarlo, te daremos uno nuevo.
                </p>
                {errors.recovery_code && (
                  <p id="recovery_code-error" className="text-red-600 dark:text-red-400 mt-1 text-sm font-medium">{errors.recovery_code}</p>
                )}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full bg-teamworkz-violet text-white font-semibold py-3 px-4 rounded-lg min-h-[44px] disabled:opacity-60 focus:outline-none focus:ring-4 focus:ring-violet-300"
            >
              {submitting ? 'Comprobando…' : step === 'recovery' ? 'Acceder con mi código de recuperación' : 'Enviarme el código'}
            </button>
            <button
              type="button"
              onClick={() => { setStep(step === 'recovery' ? 'contact' : 'recovery'); setErrors({}); setServerError(''); }}
              className="w-full font-semibold underline py-2 min-h-[44px] dark:text-gray-100 focus:outline-none focus:ring-4 focus:ring-violet-300 rounded"
            >
              {step === 'recovery'
                ? 'Prefiero recibir un código por correo'
                : 'No me llega el correo: usar mi código de recuperación'}
            </button>
          </form>
        ) : (
          <form
            noValidate
            onSubmit={(e) => { e.preventDefault(); void verifyCode(); }}
            className="space-y-5"
          >
            <div>
              <label htmlFor="code" className="block font-medium dark:text-gray-200">Código de 6 dígitos</label>
              <input
                ref={codeRef}
                id="code"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]{6}"
                maxLength={6}
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
                className={`input mt-1 w-full text-center text-2xl tracking-widest dark:bg-gray-700 dark:border-gray-600 dark:text-white ${errors.code ? 'border-red-500' : ''}`}
                aria-invalid={errors.code ? 'true' : 'false'}
                aria-describedby={errors.code ? 'code-error' : 'code-help'}
              />
              <p id="code-help" className="text-sm text-gray-600 dark:text-gray-400 mt-1">
                El código caduca en 10 minutos.
              </p>
              {errors.code && (
                <p id="code-error" className="text-red-600 dark:text-red-400 mt-1 text-sm font-medium">{errors.code}</p>
              )}
            </div>
            <button
              type="submit"
              disabled={submitting}
              className="w-full bg-teamworkz-violet text-white font-semibold py-3 px-4 rounded-lg min-h-[44px] disabled:opacity-60 focus:outline-none focus:ring-4 focus:ring-violet-300"
            >
              {submitting ? 'Comprobando…' : 'Acceder a mi evaluación'}
            </button>
            <button
              type="button"
              disabled={resendIn > 0 || submitting}
              onClick={() => void requestCode()}
              className="w-full font-semibold underline py-2 min-h-[44px] disabled:opacity-50 dark:text-gray-100 focus:outline-none focus:ring-4 focus:ring-violet-300 rounded"
            >
              {resendIn > 0 ? `Reenviar el código en ${resendIn} s` : 'Reenviar el código'}
            </button>
            <button
              type="button"
              onClick={() => { setStep('recovery'); setErrors({}); setNotice(''); }}
              className="w-full font-semibold underline py-2 min-h-[44px] dark:text-gray-100 focus:outline-none focus:ring-4 focus:ring-violet-300 rounded"
            >
              No me llega el correo: usar mi código de recuperación
            </button>
          </form>
        )}

        <div className="text-center space-y-2">
          {step === 'code' && (
            <button
              type="button"
              onClick={() => { setStep('contact'); setCode(''); setErrors({}); setNotice(''); }}
              className="font-semibold underline py-2 min-h-[44px] dark:text-gray-100 focus:outline-none focus:ring-4 focus:ring-violet-300 rounded px-2"
            >
              Usar otro correo
            </button>
          )}
          <p className="text-sm text-gray-600 dark:text-gray-400">
            ¿Aún no tienes cuenta?{' '}
            <Link to="/register/contact" className="font-semibold underline text-teamworkz-violet dark:text-violet-300">
              Empieza tu evaluación gratuita
            </Link>
          </p>
        </div>
      </main>
    </div>
  );
}
