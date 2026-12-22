import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import logo from '../assets/Logo_teamworkz.png';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const E164_PATTERN = /^\+[1-9]\d{7,14}$/;
const CHANNEL_MSG = 'Deja al menos un medio de contacto: correo o WhatsApp.';

type Errors = Partial<Record<'email' | 'whatsapp' | 'code' | 'contact', string>>;

function normalizeWhatsapp(value: string): string {
  return value.trim().replace(/[\s-]/g, '');
}

function validateContact(email: string, whatsapp: string): Errors {
  const errors: Errors = {};
  const e = email.trim();
  const w = normalizeWhatsapp(whatsapp);
  if (!e && !w) {
    errors.email = CHANNEL_MSG;
    errors.whatsapp = CHANNEL_MSG;
    return errors;
  }
  if (e && !EMAIL_PATTERN.test(e)) {
    errors.email = 'Escribe un correo válido, por ejemplo nombre@correo.com.';
  }
  if (w && !E164_PATTERN.test(w)) {
    errors.whatsapp = 'Escribe tu WhatsApp en formato internacional, por ejemplo +34 600 000 000.';
  }
  return errors;
}

export default function LoginPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const { signIn, expired } = useAuth();
  const [step, setStep] = useState<'contact' | 'code'>('contact');
  const [email, setEmail] = useState('');
  const [whatsapp, setWhatsapp] = useState('');
  const [channel, setChannel] = useState<'email' | 'whatsapp'>('email');
  const [code, setCode] = useState('');
  const [errors, setErrors] = useState<Errors>({});
  const [serverError, setServerError] = useState('');
  const [notice, setNotice] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [waLink, setWaLink] = useState('');
  const [resendIn, setResendIn] = useState(0);
  const [checkingWa, setCheckingWa] = useState(false);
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

  const requestCode = async () => {
    const errs = validateContact(email, whatsapp);
    setServerError('');
    setNotice('');
    if (Object.keys(errs).length > 0) {
      setErrors(errs);
      focusSummary();
      return;
    }
    setErrors({});
    setSubmitting(true);
    const ch: 'email' | 'whatsapp' = email.trim() ? 'email' : 'whatsapp';
    setChannel(ch);
    try {
      const resp = await fetch('/api/auth/request-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim(), whatsapp: normalizeWhatsapp(whatsapp) }),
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
      if (ch === 'whatsapp') {
        setWaLink(payload.wa_link ?? '');
        setNotice('Abre WhatsApp con el botón y envía el mensaje con tu código. Te confirmaremos el acceso cuando lo recibamos; suele tardar unos minutos en horario laboral.');
      } else {
        setNotice('Te hemos enviado un código de 6 dígitos a tu correo. Revisa también la carpeta de correo no deseado.');
        window.setTimeout(() => codeRef.current?.focus(), 0);
      }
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
        body: JSON.stringify({
          email: email.trim(),
          whatsapp: normalizeWhatsapp(whatsapp),
          code: code.trim(),
        }),
      });
      const payload = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        if (!applyServerErrors(payload)) {
          setServerError('El código no es válido o ha caducado. Pide uno nuevo e inténtalo otra vez.');
          focusSummary();
        }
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

  const checkWhatsapp = async () => {
    setCheckingWa(true);
    setServerError('');
    try {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const resp = await fetch('/api/auth/whatsapp-status', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ whatsapp: normalizeWhatsapp(whatsapp) }),
        });
        const payload = await resp.json().catch(() => ({}));
        if (resp.ok && payload.verified) {
          await signIn(payload.access_token, payload.account);
          navigate(destination, { replace: true });
          return;
        }
        if (attempt < 2) await new Promise((r) => setTimeout(r, 4000));
      }
      setNotice('Todavía no hemos recibido tu mensaje. Si ya lo enviaste, espera unos minutos y pulsa de nuevo «Ya lo he enviado».');
    } catch {
      setServerError('No hay conexión con el servidor. Revisa tu acceso a internet e inténtalo de nuevo.');
    } finally {
      setCheckingWa(false);
    }
  };

  const errorEntries = Object.entries(errors) as Array<[keyof Errors, string]>;
  const fieldLabels: Record<string, string> = {
    email: 'Correo electrónico',
    whatsapp: 'WhatsApp',
    code: 'Código',
    contact: 'Medio de contacto',
  };

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-900 flex items-center justify-center p-4">
      <main className="max-w-md w-full bg-white dark:bg-gray-800 rounded-lg shadow-lg p-8 space-y-6">
        <div className="flex justify-center">
          <img src={logo} alt="Teamworkz" className="h-16 bg-teamworkz-navy rounded px-3 py-2" />
        </div>
        <h1 className="text-2xl font-bold text-center dark:text-gray-100">Accede a tu evaluación</h1>
        <p className="text-center text-sm text-gray-600 dark:text-gray-400">
          Sin contraseña: te enviamos un código de 6 dígitos a tu correo o por WhatsApp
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
              {errorEntries
                .filter(([, msg], i, arr) => !(msg === CHANNEL_MSG && arr.findIndex(([, m2]) => m2 === CHANNEL_MSG) !== i))
                .map(([field, msg]) => (
                  <li key={field}>
                    <a href={`#${field}`} className="text-red-700 dark:text-red-300 underline">
                      {msg === CHANNEL_MSG ? 'Medio de contacto' : fieldLabels[field]}: {msg}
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

        {step === 'contact' ? (
          <form
            noValidate
            onSubmit={(e) => { e.preventDefault(); void requestCode(); }}
            className="space-y-5"
          >
            <fieldset className="space-y-4">
              <legend className="font-semibold dark:text-gray-100">¿Cómo quieres recibir tu código?</legend>
              <p className="text-sm text-gray-600 dark:text-gray-400">
                Usa el mismo correo o WhatsApp con el que te registraste.
              </p>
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
                  Te enviaremos el código a este correo.
                </p>
                {errors.email && (
                  <p id="email-error" className="text-red-600 dark:text-red-400 mt-1 text-sm font-medium">{errors.email}</p>
                )}
              </div>
              <div>
                <label htmlFor="whatsapp" className="block font-medium dark:text-gray-200">WhatsApp</label>
                <input
                  id="whatsapp"
                  type="tel"
                  autoComplete="tel"
                  inputMode="tel"
                  placeholder="+34 600 000 000"
                  value={whatsapp}
                  onChange={(e) => setWhatsapp(e.target.value)}
                  className={`input mt-1 w-full dark:bg-gray-700 dark:border-gray-600 dark:text-white ${errors.whatsapp ? 'border-red-500' : ''}`}
                  aria-invalid={errors.whatsapp ? 'true' : 'false'}
                  aria-describedby={errors.whatsapp ? 'whatsapp-error' : 'whatsapp-help'}
                />
                <p id="whatsapp-help" className="text-sm text-gray-600 dark:text-gray-400 mt-1">
                  Formato internacional, por ejemplo +34 600 000 000.
                </p>
                {errors.whatsapp && (
                  <p id="whatsapp-error" className="text-red-600 dark:text-red-400 mt-1 text-sm font-medium">{errors.whatsapp}</p>
                )}
              </div>
            </fieldset>
            <button
              type="submit"
              disabled={submitting}
              className="w-full bg-teamworkz-violet text-white font-semibold py-3 px-4 rounded-lg min-h-[44px] disabled:opacity-60 focus:outline-none focus:ring-4 focus:ring-violet-300"
            >
              {submitting ? 'Enviando…' : 'Enviarme el código'}
            </button>
          </form>
        ) : channel === 'email' ? (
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
          </form>
        ) : (
          <div className="space-y-5">
            {waLink && (
              <a
                href={waLink}
                target="_blank"
                rel="noreferrer"
                className="block text-center bg-green-700 text-white font-semibold py-3 px-4 rounded-lg min-h-[44px] focus:outline-none focus:ring-4 focus:ring-green-300"
              >
                Enviar mi código por WhatsApp
              </a>
            )}
            <p className="text-sm text-gray-600 dark:text-gray-400">
              Al pulsar se abrirá WhatsApp con el mensaje ya escrito: solo tienes que enviarlo.
              Te confirmaremos el acceso cuando recibamos tu mensaje; suele tardar unos minutos
              en horario laboral.
            </p>
            <button
              type="button"
              disabled={checkingWa}
              onClick={() => void checkWhatsapp()}
              className="w-full bg-teamworkz-violet text-white font-semibold py-3 px-4 rounded-lg min-h-[44px] disabled:opacity-60 focus:outline-none focus:ring-4 focus:ring-violet-300"
            >
              {checkingWa ? 'Comprobando…' : 'Ya lo he enviado'}
            </button>
            <button
              type="button"
              disabled={resendIn > 0}
              onClick={() => void requestCode()}
              className="w-full font-semibold underline py-2 min-h-[44px] disabled:opacity-50 dark:text-gray-100 focus:outline-none focus:ring-4 focus:ring-violet-300 rounded"
            >
              {resendIn > 0 ? `Pedir otro código en ${resendIn} s` : 'Pedir otro código'}
            </button>
          </div>
        )}

        <div className="text-center space-y-2">
          {step === 'code' && (
            <button
              type="button"
              onClick={() => { setStep('contact'); setCode(''); setErrors({}); setNotice(''); }}
              className="font-semibold underline py-2 min-h-[44px] dark:text-gray-100 focus:outline-none focus:ring-4 focus:ring-violet-300 rounded px-2"
            >
              Usar otro correo o WhatsApp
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
