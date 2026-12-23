import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { RecoveryCodeSave } from '../components/RecoveryCodePanel';
import { BreakableText } from '../components/BreakableText';
import { WaitNotice } from '../components/WaitNotice';
import { retryAfter, useCountdown } from '../hooks/useCountdown';
import { usePageTitle } from '../hooks/usePageTitle';
import { apiFetch } from '../utils/api';
import { clearFlashNotice, readFlashNotice } from '../utils/flashNotice';
import { EMAIL_PATTERN } from '../utils/validation';

type Field = 'email' | 'code' | 'recovery_code';
type Errors = Partial<Record<Field | 'contact', string>>;
type Step = 'contact' | 'code' | 'recovery' | 'recovery-saved';

const TOO_SOON = 'Has pedido un código hace muy poco.';
const NO_CONNECTION = 'No hemos podido conectar. Revisa tu conexión a internet e inténtalo de nuevo.';
const FIELD_LABELS: Record<Field, string> = {
  email: 'Correo electrónico',
  code: 'Código',
  recovery_code: 'Código de recuperación',
};

const postJson = (path: string, data: unknown) =>
  apiFetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });

/** Entrar sin contraseña: código por correo o código de recuperación. */
export default function LoginPage() {
  usePageTitle('Entrar · EvalúaTE');
  const navigate = useNavigate();
  const location = useLocation();
  const { signIn, expired } = useAuth();
  const [step, setStep] = useState<Step>('contact');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [recoveryCode, setRecoveryCode] = useState('');
  const [newRecoveryCode, setNewRecoveryCode] = useState('');
  const [recoveryNotice, setRecoveryNotice] = useState('');
  const [errors, setErrors] = useState<Errors>({});
  const [serverError, setServerError] = useState('');
  const [notice, setNotice] = useState('');
  const [submitting, setSubmitting] = useState(false);
  // Espera entre códigos y espera por demasiados intentos, con cuenta atrás.
  const resend = useCountdown();
  const blocked = useCountdown();
  const summaryRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const codeRef = useRef<HTMLInputElement>(null);
  const firstRender = useRef(true);

  // Se llega así tras borrar los datos con la sesión ya caducada.
  const [deletedLocalOnly] = useState(() => readFlashNotice() === 'borrado-local');
  useEffect(() => {
    if (deletedLocalOnly) clearFlashNotice();
  }, [deletedLocalOnly]);
  const from = (location.state as { from?: { pathname?: string } } | null)?.from?.pathname;
  const destination = from && from !== '/acceso' ? from : '/games';

  // Terminada la espera, el aviso de «hace muy poco» ya no es verdad.
  useEffect(() => {
    if (resend.left === 0) setServerError((text) => (text === TOO_SOON ? '' : text));
  }, [resend.left]);

  // Al cambiar de paso, el foco va al campo del código o al título:
  // el botón que se acaba de pulsar ya no está en pantalla.
  useEffect(() => {
    if (firstRender.current) { firstRender.current = false; return; }
    if (step === 'code') codeRef.current?.focus();
    else titleRef.current?.focus();
  }, [step]);

  const fail = (fieldErrors: Errors, message = '') => {
    setErrors(fieldErrors);
    setServerError(message);
    window.setTimeout(() => summaryRef.current?.focus(), 0);
  };

  /** Errores por campo que devuelve el servidor, si los hay. */
  const serverFieldErrors = (payload: unknown): Errors | null => {
    const found = (payload as { errors?: Errors } | null)?.errors;
    return found && typeof found === 'object' ? found : null;
  };

  const validEmail = (): boolean => {
    const value = email.trim();
    if (!value) {
      fail({ email: 'Escribe tu correo electrónico.' });
      return false;
    }
    if (!EMAIL_PATTERN.test(value)) {
      fail({ email: 'Escribe un correo válido, por ejemplo nombre@correo.com.' });
      return false;
    }
    return true;
  };

  const goTo = (next: Step) => {
    setErrors({});
    setServerError('');
    setNotice('');
    setStep(next);
  };

  const requestCode = async () => {
    setNotice('');
    if (!validEmail()) return;
    setErrors({});
    setServerError('');
    setSubmitting(true);
    try {
      const resp = await postJson('/api/auth/request-code', { email: email.trim() });
      const payload = await resp.json().catch(() => ({}));
      const wait = retryAfter(resp);
      if (wait) {
        resend.start(wait);
        fail({}, TOO_SOON);
        return;
      }
      if (!resp.ok) {
        fail(
          serverFieldErrors(payload) ?? {},
          typeof payload?.detail === 'string' ? payload.detail : 'No hemos podido enviar el código. Inténtalo de nuevo.',
        );
        return;
      }
      setCode('');
      setStep('code');
      resend.start(60);
      setNotice('Te hemos enviado un código de 6 cifras. Si no lo ves, mira en la carpeta de correo no deseado.');
      codeRef.current?.focus();
    } catch {
      fail({}, NO_CONNECTION);
    } finally {
      setSubmitting(false);
    }
  };

  /** La sesión se guarda en cuanto el servidor la da: si la pestaña se
   *  cierra antes de apuntar el código nuevo, se puede crear otro. */
  const enter = async (payload: { access_token: string; account: Parameters<typeof signIn>[1]; recovery_code?: string }, message: string) => {
    await signIn(payload.access_token, payload.account);
    if (payload.recovery_code) {
      setNewRecoveryCode(payload.recovery_code);
      setRecoveryNotice(message);
      goTo('recovery-saved');
      return;
    }
    navigate(destination, { replace: true });
  };

  const verifyCode = async () => {
    if (!/^\d{6}$/.test(code)) {
      fail({ code: 'Escribe las 6 cifras del código que te hemos enviado.' });
      return;
    }
    setErrors({});
    setServerError('');
    setSubmitting(true);
    try {
      const resp = await postJson('/api/auth/verify-code', { email: email.trim(), code });
      const payload = await resp.json().catch(() => ({}));
      if (retryAfter(resp)) {
        blocked.start(retryAfter(resp));
        fail({}, 'Has hecho demasiados intentos.');
        return;
      }
      if (!resp.ok) {
        fail(serverFieldErrors(payload) ?? { code: typeof payload?.detail === 'string' ? payload.detail : 'El código no es correcto o ha caducado. Pide uno nuevo.' });
        return;
      }
      await enter(payload, 'Correo comprobado. Por seguridad, tu código de recuperación ha cambiado y el anterior ya no sirve. Guarda este nuevo.');
    } catch {
      fail({}, NO_CONNECTION);
    } finally {
      setSubmitting(false);
    }
  };

  const recoveryLogin = async () => {
    setNotice('');
    if (!validEmail()) return;
    if (!recoveryCode.trim()) {
      fail({ recovery_code: 'Escribe tu código de recuperación.' });
      return;
    }
    setErrors({});
    setServerError('');
    setSubmitting(true);
    try {
      const resp = await postJson('/api/auth/recovery-login', { email: email.trim(), recovery_code: recoveryCode.trim() });
      const payload = await resp.json().catch(() => ({}));
      if (retryAfter(resp)) {
        blocked.start(retryAfter(resp));
        fail({}, 'Has hecho demasiados intentos.');
        return;
      }
      if (!resp.ok) {
        fail(serverFieldErrors(payload) ?? { recovery_code: typeof payload?.detail === 'string' ? payload.detail : 'El código de recuperación no es correcto. Revisa que lo has escrito bien.' });
        return;
      }
      await enter(payload, 'Has entrado con tu código de recuperación, que ya no sirve. Guarda este nuevo.');
    } catch {
      fail({}, NO_CONNECTION);
    } finally {
      setSubmitting(false);
    }
  };

  const fieldErrors = (Object.keys(FIELD_LABELS) as Field[]).filter((field) => errors[field]);
  const hasProblem = fieldErrors.length > 0 || Boolean(serverError || errors.contact);
  const describedBy = (field: Field) => (errors[field] ? `${field}-error ${field}-help` : `${field}-help`);

  const emailField = (
    <div>
      <label htmlFor="email" className="field-label">Correo electrónico</label>
      <input
        id="email"
        type="email"
        autoComplete="email"
        inputMode="email"
        autoCapitalize="none"
        spellCheck={false}
        required
        value={email}
        onChange={(event) => setEmail(event.target.value)}
        aria-invalid={Boolean(errors.email)}
        aria-describedby={describedBy('email')}
      />
      {errors.email && <p id="email-error" className="field-error">{errors.email}</p>}
      <p id="email-help" className="field-help">El mismo correo con el que te registraste.</p>
    </div>
  );

  return (
    <div className="mx-auto w-full max-w-xl px-4 py-8">
      <div className="card space-y-6">
        <div>
          <h1 ref={titleRef} tabIndex={-1} className="mb-2">
            {step === 'recovery-saved' ? 'Guarda tu código nuevo' : 'Entra en tu evaluación'}
          </h1>
          {step === 'contact' && <p>No necesitas contraseña. Te enviamos un código de 6 cifras a tu correo y sigues donde lo dejaste.</p>}
          {step === 'code' && <p>Escribe el código que hemos enviado a <strong><BreakableText value={email.trim()} /></strong>.</p>}
          {step === 'recovery' && <p>Si no te llega el correo, entra con el código de recuperación que guardaste.</p>}
          {step === 'recovery-saved' && <p>{recoveryNotice}</p>}
        </div>

        {deletedLocalOnly && step === 'contact' && (
          <p className="alert alert-warn" role="status">
            Hemos borrado tus datos de este dispositivo. Los de tu cuenta siguen guardados, porque tu sesión
            había caducado. Para borrarlos también, entra con tu correo y pulsa otra vez «Borrar todos mis datos».
          </p>
        )}

        {expired && step === 'contact' && (
          <p className="alert alert-warn" role="status">Tu sesión ha caducado. Pide un código para volver a tu evaluación.</p>
        )}

        {hasProblem && (
          <div ref={summaryRef} tabIndex={-1} role="alert" className="alert alert-error">
            <h2 className="mb-1 text-lg">Revisa esto</h2>
            {serverError && <p>{serverError}</p>}
            {errors.contact && <p>{errors.contact}</p>}
            {fieldErrors.length > 0 && (
              <ul className="list-disc space-y-1 pl-5">
                {fieldErrors.map((field) => (
                  <li key={field}>
                    <a href={`#${field}`}>{FIELD_LABELS[field]}: {errors[field]}</a>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {/* Siempre montado: así el lector de pantalla anuncia el aviso al llegar. */}
        <div role="status">{notice && <p className="alert alert-ok">{notice}</p>}</div>

        <WaitNotice left={blocked.left} action="volver a probar" />
        {step !== 'code' && step !== 'recovery-saved' && <WaitNotice left={resend.left} />}

        {step === 'recovery-saved' && (
          <RecoveryCodeSave
            code={newRecoveryCode}
            bare
            onConfirmed={() => navigate(destination, { replace: true })}
            confirmLabel="Ya lo he guardado, seguir"
          />
        )}

        {step === 'contact' && (
          <form noValidate className="space-y-5" onSubmit={(event) => { event.preventDefault(); void requestCode(); }}>
            {emailField}
            <button type="submit" className="btn btn-primary w-full" disabled={submitting} aria-busy={submitting}>
              {submitting ? 'Enviando…' : 'Enviarme el código'}
            </button>
            <button type="button" className="btn-link w-full" onClick={() => goTo('recovery')}>
              No me llega el correo. Usar mi código de recuperación
            </button>
          </form>
        )}

        {step === 'recovery' && (
          <form noValidate className="space-y-5" onSubmit={(event) => { event.preventDefault(); void recoveryLogin(); }}>
            {emailField}
            <div>
              <label htmlFor="recovery_code" className="field-label">Código de recuperación</label>
              <input
                id="recovery_code"
                type="text"
                autoCapitalize="characters"
                spellCheck={false}
                required
                value={recoveryCode}
                onChange={(event) => setRecoveryCode(event.target.value)}
                className="font-bold tracking-wider"
                aria-invalid={Boolean(errors.recovery_code)}
                aria-describedby={describedBy('recovery_code')}
              />
              {errors.recovery_code && <p id="recovery_code-error" className="field-error">{errors.recovery_code}</p>}
              <p id="recovery_code-help" className="field-help">
                Tiene esta forma: EVR-XXXX-XXXX-XXXX. Puedes pegarlo. Al usarlo te daremos uno nuevo.
              </p>
            </div>
            <button type="submit" className="btn btn-primary w-full" disabled={submitting} aria-busy={submitting}>
              {submitting ? 'Comprobando…' : 'Entrar'}
            </button>
            <button type="button" className="btn-link w-full" onClick={() => goTo('contact')}>
              Prefiero recibir un código por correo
            </button>
          </form>
        )}

        {step === 'code' && (
          <form noValidate className="space-y-5" onSubmit={(event) => { event.preventDefault(); void verifyCode(); }}>
            <div>
              <label htmlFor="code" className="field-label">Código de 6 cifras</label>
              <input
                ref={codeRef}
                id="code"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                required
                value={code}
                onChange={(event) => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
                className="text-center text-2xl font-bold tracking-[0.4em]"
                aria-invalid={Boolean(errors.code)}
                aria-describedby={describedBy('code')}
              />
              {errors.code && <p id="code-error" className="field-error">{errors.code}</p>}
              <p id="code-help" className="field-help">Puedes pegarlo. Caduca a los 10 minutos.</p>
            </div>
            <button type="submit" className="btn btn-primary w-full" disabled={submitting} aria-busy={submitting}>
              {submitting ? 'Comprobando…' : 'Entrar'}
            </button>
            <div className="flex flex-col items-center gap-1">
              <button type="button" className="btn-link" disabled={resend.left > 0 || submitting} onClick={() => void requestCode()}>
                Enviarme otro código
              </button>
              <WaitNotice left={resend.left} />
              <button type="button" className="btn-link" onClick={() => goTo('contact')}>Usar otro correo</button>
              <button type="button" className="btn-link" onClick={() => goTo('recovery')}>
                No me llega el correo. Usar mi código de recuperación
              </button>
            </div>
          </form>
        )}

        {step !== 'recovery-saved' && (
          <p className="border-t border-gray-200 pt-4 text-center">
            ¿Todavía no tienes cuenta? <Link to="/register/contact" className="font-semibold">Empieza tu evaluación</Link>
          </p>
        )}
      </div>
    </div>
  );
}
