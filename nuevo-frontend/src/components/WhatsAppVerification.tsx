import { useCallback, useEffect, useRef, useState } from 'react';
import { getStoredToken, getTokenInfo } from '../utils/session';
import {
  markWhatsAppConfirmed,
  markWhatsAppSent,
  readStoredWhatsAppCode,
  resolveInitialWhatsAppPhase,
  serverVerificationMatches,
  storeWhatsAppCode,
  wasWhatsAppConfirmed,
  wasWhatsAppSent,
  whatsappNumbersMatch,
  type WhatsAppPhase,
} from '../utils/whatsappVerificationState';

/**
 * Verificación gratuita de WhatsApp sin servicios de pago (EV-02).
 *
 * Flujo: la persona envía un código desde su propio WhatsApp al número de
 * Teamworkz mediante un enlace wa.me. Demuestra que el número es suyo sin
 * OTP saliente (que exigiría WhatsApp Business API de pago).
 *
 * EV-26: el código «EV-XXXXXX» lo emite el servidor para la cuenta con
 * sesión (antes nacía en el navegador y el equipo no podía verificarlo).
 * El equipo lo confirma en /equipo/confirmar o llega por webhook.
 * El código caduca en 10 minutos; se puede pedir uno nuevo. El paso sigue
 * siendo opcional y nunca bloquea la evaluación.
 *
 * EV-31: la confirmación se consulta en la marca persistente de la
 * cuenta (GET /api/auth/whatsapp-verification), sin renovar la
 * sesión ni consumir códigos. Antes la comprobación canjeaba el
 * código, renovaba el token y la resincronización remontaba este
 * componente en «pendiente», borrando el «confirmado» de pantalla.
 * La marca de confirmado de la pestaña y la consulta al montar
 * hacen que el estado sobreviva a remontajes y recargas, y el
 * estado «no disponible» es reintentable.
 *
 * Configuración: VITE_TEAMWORKZ_WHATSAPP con el número en formato
 * internacional sin '+' (p. ej. 34600000000). Si no está definido, el
 * componente no se muestra.
 */

export default function WhatsAppVerification({ whatsapp }: { whatsapp: string }) {
  const teamNumber = (import.meta.env['VITE_TEAMWORKZ_WHATSAPP'] as string | undefined)?.replace(/\D/g, '');
  const normalized = whatsapp.replace(/[\s-]/g, '');
  // EV-34: las marcas y códigos de la pestaña se ligan a la
  // cuenta de la sesión, y el número confirmado que se muestra
  // es el que devuelve el servidor para esa cuenta.
  const accountId = getTokenInfo(getStoredToken())?.sub;
  const [code, setCode] = useState<string | null>(() => readStoredWhatsAppCode(normalized, undefined, accountId));
  const [phase, setPhase] = useState<WhatsAppPhase>(() => resolveInitialWhatsAppPhase({
    confirmed: wasWhatsAppConfirmed(normalized, undefined, accountId),
    sent: wasWhatsAppSent(normalized, undefined, accountId),
    hasStoredCode: Boolean(readStoredWhatsAppCode(normalized, undefined, accountId)),
  }));
  const [confirmedNumber, setConfirmedNumber] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const requestedForRef = useRef<string | null>(null);

  /**
   * EV-31: consulta la marca persistente de la cuenta. Devuelve
   * true si el WhatsApp ya consta confirmado (y deja la marca de
   * pestaña puesta antes de cualquier otra cosa).
   */
  const checkPersistentVerification = useCallback(async (): Promise<boolean> => {
    const token = getStoredToken();
    const info = getTokenInfo(token);
    if (!token || !info?.isAccount || info.expired) return false;
    try {
      const resp = await fetch('/api/auth/whatsapp-verification', {
        // EV-40: nunca desde la caché del navegador (podía ser
        // la respuesta de la sesión anterior en este dispositivo).
        cache: 'no-store',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!resp.ok) return false;
      const payload = await resp.json().catch(() => ({})) as { verified?: boolean; whatsapp?: string | null };
      // EV-34: solo confirma si el número del servidor es el de
      // esta cuenta; el número mostrado es el del servidor.
      if (serverVerificationMatches(payload, normalized)) {
        markWhatsAppConfirmed(normalized, undefined, info.sub);
        setConfirmedNumber(payload.whatsapp ?? normalized);
        setPhase('confirmed');
        return true;
      }
      if (payload.verified) {
        setPhase('unavailable');
        setMessage('No hemos podido confirmar tu WhatsApp ahora. Puedes seguir con tu evaluación.');
      }
    } catch { /* la comprobación manual sigue disponible */ }
    return false;
  }, [normalized]);

  const requestCode = useCallback(async () => {
    const token = getStoredToken();
    const info = getTokenInfo(token);
    if (!token || !info?.isAccount || info.expired) {
      setPhase('unavailable');
      setMessage('Necesitas una sesión activa para confirmar tu WhatsApp. Puedes seguir con tu evaluación.');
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
        whatsapp?: string | null;
        detail?: { errors?: { contact?: string; whatsapp?: string } };
      };
      // EV-34: el código solo se guarda y se muestra si el
      // servidor lo emitió para el número de esta cuenta.
      if (resp.ok && payload.code && payload.whatsapp && whatsappNumbersMatch(payload.whatsapp, normalized)) {
        storeWhatsAppCode(payload.code, normalized, undefined, info.sub);
        setCode(payload.code);
        setPhase('ready');
        return;
      }
      if (resp.status === 429) {
        // EV-31: el 429 ya no es un callejón: se muestra la espera
        // y el estado no disponible ofrece reintentar.
        setPhase(code ? 'ready' : 'unavailable');
        setMessage(payload.detail?.errors?.contact ?? 'Espera un minuto antes de pedir otro código.');
        return;
      }
      setPhase('unavailable');
      setMessage('No hemos podido preparar tu código ahora. Inténtalo de nuevo en unos segundos.');
    } catch {
      setPhase('unavailable');
      setMessage('No hemos podido preparar tu código ahora. Inténtalo de nuevo en unos segundos.');
    }
  }, [normalized, code]);

  /** EV-31: reintento del estado no disponible (verificación y código). */
  const retry = useCallback(async () => {
    setMessage('');
    if (await checkPersistentVerification()) return;
    await requestCode();
  }, [checkPersistentVerification, requestCode]);

  useEffect(() => {
    if (!whatsapp || !teamNumber) return;
    // EV-34: al cambiar de cuenta o de número se empieza de
    // nuevo con las marcas de esa cuenta; el código guardado de
    // esta pestaña se reutiliza solo para la misma cuenta.
    const requestKey = `${accountId ?? ''}:${normalized}`;
    if (requestedForRef.current === requestKey) return;
    requestedForRef.current = requestKey;
    setCode(readStoredWhatsAppCode(normalized, undefined, accountId));
    setConfirmedNumber(null);
    setPhase(resolveInitialWhatsAppPhase({
      confirmed: wasWhatsAppConfirmed(normalized, undefined, accountId),
      sent: wasWhatsAppSent(normalized, undefined, accountId),
      hasStoredCode: Boolean(readStoredWhatsAppCode(normalized, undefined, accountId)),
    }));
    void (async () => {
      // EV-31: primero la marca persistente de la cuenta; si ya
      // está confirmado no se pide código. Si la pestaña ya marcó
      // «ya lo he enviado», comprobar una vez al montar para
      // reflejar confirmaciones hechas mientras no se miraba.
      if (await checkPersistentVerification()) return;
      if (wasWhatsAppSent(normalized, undefined, accountId)) {
        setPhase('pending');
        return;
      }
      if (!readStoredWhatsAppCode(normalized, undefined, accountId)) {
        await requestCode();
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [normalized, accountId, teamNumber]);

  const checkStatus = useCallback(async () => {
    setPhase('checking');
    setMessage('');
    markWhatsAppSent(normalized, undefined, accountId);
    if (await checkPersistentVerification()) return;
    setPhase('pending');
  }, [checkPersistentVerification, normalized, accountId]);

  if (!whatsapp || !teamNumber) return null;

  if (phase === 'confirmed') {
    return (
      <div className="bg-emerald-50 dark:bg-slate-800 border border-emerald-200 dark:border-emerald-700 rounded-lg p-4" role="status">
        <p className="text-sm text-emerald-900 dark:text-emerald-100">
          <strong>WhatsApp confirmado.</strong> Tu número {confirmedNumber ?? whatsapp} está verificado. Puedes seguir con tu evaluación.
        </p>
      </div>
    );
  }

  if (phase === 'unavailable') {
    return (
      <div className="bg-blue-50 dark:bg-slate-800 border border-blue-200 dark:border-slate-600 rounded-lg p-4" role="status">
        <h2 className="font-semibold dark:text-gray-100 mb-1">Confirma tu WhatsApp (opcional)</h2>
        <p className="text-sm text-gray-700 dark:text-gray-300 mb-3">
          La confirmación por WhatsApp no está disponible en este momento. No pasa nada: puedes seguir con tu evaluación y te contactaremos por el canal que dejaste.
        </p>
        <div aria-live="polite">
          {message && (
            <p className="text-sm text-gray-700 dark:text-gray-300 mb-3">{message}</p>
          )}
        </div>
        <button
          type="button"
          onClick={() => void retry()}
          className="border border-gray-300 dark:border-gray-500 font-semibold py-2 px-4 rounded focus:outline-none focus:ring-4 focus:ring-blue-300 dark:text-gray-100"
        >
          Reintentar
        </button>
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
