import { useCallback, useEffect, useRef, useState } from 'react';
import { getStoredToken, getTokenInfo, storeToken } from '../utils/session';

/**
 * Verificación gratuita de WhatsApp sin servicios de pago (EV-02).
 *
 * Flujo: la persona envía un código desde su propio WhatsApp al número de
 * Teamworkz mediante un enlace wa.me. Demuestra que el número es suyo sin
 * OTP saliente (que exigiría WhatsApp Business API de pago).
 *
 * EV-26: el código «EV-XXXXXX» lo emite el servidor para la cuenta con
 * sesión (antes nacía en el navegador y el equipo no podía verificarlo).
 * El equipo lo confirma en /equipo/confirmar o llega por webhook, y este
 * componente comprueba la confirmación real con /api/auth/whatsapp-status.
 * El código caduca en 10 minutos; se puede pedir uno nuevo. El paso sigue
 * siendo opcional y nunca bloquea la evaluación.
 *
 * Configuración: VITE_TEAMWORKZ_WHATSAPP con el número en formato
 * internacional sin '+' (p. ej. 34600000000). Si no está definido, el
 * componente no se muestra.
 */

type Phase = 'loading' | 'ready' | 'checking' | 'pending' | 'confirmed' | 'unavailable';

const CODE_KEY = 'whatsapp-verification-code';
const SENT_KEY = 'whatsapp-verification-sent';

function readStoredCode(normalized: string): string | null {
  try {
    const raw = sessionStorage.getItem(CODE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { code?: string; whatsapp?: string };
    // EV-23: el código pertenece a un número concreto; si el número
    // cambia, no se reutiliza.
    return parsed.code && parsed.whatsapp === normalized ? parsed.code : null;
  } catch {
    return null;
  }
}

function storeCode(code: string, normalized: string): void {
  try {
    sessionStorage.setItem(CODE_KEY, JSON.stringify({ code, whatsapp: normalized }));
  } catch { /* ignore */ }
}

export default function WhatsAppVerification({ whatsapp }: { whatsapp: string }) {
  const teamNumber = (import.meta.env['VITE_TEAMWORKZ_WHATSAPP'] as string | undefined)?.replace(/\D/g, '');
  const normalized = whatsapp.replace(/[\s-]/g, '');
  const [code, setCode] = useState<string | null>(() => readStoredCode(normalized));
  const [phase, setPhase] = useState<Phase>(() => {
    try {
      if (sessionStorage.getItem(SENT_KEY) === normalized) return 'pending';
    } catch { /* ignore */ }
    return readStoredCode(normalized) ? 'ready' : 'loading';
  });
  const [message, setMessage] = useState('');
  const requestedRef = useRef(false);

  const requestCode = useCallback(async () => {
    const token = getStoredToken();
    const info = getTokenInfo(token);
    if (!token || !info?.isAccount || info.expired) {
      setPhase('unavailable');
      return;
    }
    setPhase('loading');
    setMessage('');
    try {
      const resp = await fetch('/api/auth/whatsapp-registration-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({}),
      });
      const payload = await resp.json().catch(() => ({})) as {
        code?: string;
        detail?: { errors?: { contact?: string; whatsapp?: string } };
      };
      if (resp.ok && payload.code) {
        storeCode(payload.code, normalized);
        setCode(payload.code);
        setPhase('ready');
        return;
      }
      if (resp.status === 429) {
        setPhase(code ? 'ready' : 'unavailable');
        setMessage(payload.detail?.errors?.contact ?? 'Espera un minuto antes de pedir otro código.');
        return;
      }
      setPhase('unavailable');
    } catch {
      setPhase('unavailable');
    }
  }, [normalized, code]);

  useEffect(() => {
    if (!whatsapp || !teamNumber || requestedRef.current) return;
    requestedRef.current = true;
    if (!readStoredCode(normalized)) {
      void requestCode();
    }
    // Solo al montar: el código guardado de esta pestaña se reutiliza.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const checkStatus = useCallback(async () => {
    setPhase('checking');
    setMessage('');
    try {
      const resp = await fetch('/api/auth/whatsapp-status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ whatsapp: normalized }),
      });
      const payload = await resp.json().catch(() => ({})) as {
        verified?: boolean;
        access_token?: string;
        account?: { id?: string };
      };
      if (resp.ok && payload.verified) {
        // La confirmación canjea el código y renueva la sesión de la
        // misma cuenta; guardarla mantiene la sesión fresca.
        if (payload.access_token && payload.account?.id) {
          storeToken(payload.access_token, payload.account.id);
        }
        try { sessionStorage.setItem(SENT_KEY, normalized); } catch { /* ignore */ }
        setPhase('confirmed');
        return;
      }
      try { sessionStorage.setItem(SENT_KEY, normalized); } catch { /* ignore */ }
      setPhase('pending');
    } catch {
      setPhase('pending');
      setMessage('No hemos podido comprobarlo ahora. Vuelve a intentarlo en unos segundos.');
    }
  }, [normalized]);

  if (!whatsapp || !teamNumber) return null;

  if (phase === 'confirmed') {
    return (
      <div className="bg-emerald-50 dark:bg-slate-800 border border-emerald-200 dark:border-emerald-700 rounded-lg p-4" role="status">
        <p className="text-sm text-emerald-900 dark:text-emerald-100">
          <strong>WhatsApp confirmado.</strong> Tu número {whatsapp} está verificado. Puedes seguir con tu evaluación.
        </p>
      </div>
    );
  }

  if (phase === 'unavailable') {
    return (
      <div className="bg-blue-50 dark:bg-slate-800 border border-blue-200 dark:border-slate-600 rounded-lg p-4" role="status">
        <h2 className="font-semibold dark:text-gray-100 mb-1">Confirma tu WhatsApp (opcional)</h2>
        <p className="text-sm text-gray-700 dark:text-gray-300">
          La confirmación por WhatsApp no está disponible en este momento. No pasa nada: puedes seguir con tu evaluación y te contactaremos por el canal que dejaste.
        </p>
      </div>
    );
  }

  const text = code
    ? encodeURIComponent(`Hola, soy la persona que se acaba de registrar en EvaluaTE. Mi código de confirmación es ${code}.`)
    : '';
  const href = `https://wa.me/${teamNumber}?text=${text}`;

  return (
    <div className="bg-blue-50 dark:bg-slate-800 border border-blue-200 dark:border-slate-600 rounded-lg p-4">
      <h2 className="font-semibold dark:text-gray-100 mb-1">Confirma tu WhatsApp (opcional)</h2>
      <div aria-live="polite">
        {phase === 'loading' && (
          <p className="text-sm text-gray-700 dark:text-gray-300">Preparando tu código de confirmación…</p>
        )}
        {(phase === 'ready' || phase === 'checking') && code && (
          <p className="text-sm text-gray-700 dark:text-gray-300 mb-3">
            Para asegurarnos de que el número {whatsapp} es tuyo, envíanos este código desde tu WhatsApp: <strong>{code}</strong>. Solo tardas unos segundos y nos ayuda a enviarte tu informe sin errores. El código caduca en 10 minutos.
          </p>
        )}
        {phase === 'pending' && (
          <p className="text-sm text-gray-700 dark:text-gray-300 mb-3">
            <strong>WhatsApp en confirmación.</strong> Todavía no hemos recibido tu código{code ? <> <strong>{code}</strong></> : ''}. En horario laboral suele tardar unos minutos. Puedes seguir con tu evaluación: este paso no bloquea nada.
          </p>
        )}
        {message && (
          <p className="text-sm text-gray-700 dark:text-gray-300 mb-3">{message}</p>
        )}
      </div>
      {code && (
        <div className="flex flex-wrap gap-3">
          {phase !== 'pending' && (
            <a
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className="bg-emerald-600 hover:bg-emerald-700 text-white font-semibold py-2 px-4 rounded focus:outline-none focus:ring-4 focus:ring-emerald-300"
            >
              Enviar código por WhatsApp
            </a>
          )}
          <button
            type="button"
            onClick={() => void checkStatus()}
            disabled={phase === 'checking'}
            className="border border-gray-300 dark:border-gray-500 font-semibold py-2 px-4 rounded focus:outline-none focus:ring-4 focus:ring-blue-300 dark:text-gray-100 disabled:opacity-60"
          >
            {phase === 'checking' ? 'Comprobando…' : phase === 'pending' ? 'Comprobar de nuevo' : 'Ya lo he enviado'}
          </button>
          <button
            type="button"
            onClick={() => void requestCode()}
            className="font-semibold underline py-2 px-2 rounded focus:outline-none focus:ring-4 focus:ring-blue-300 dark:text-gray-100"
          >
            Pedir un código nuevo
          </button>
        </div>
      )}
    </div>
  );
}
