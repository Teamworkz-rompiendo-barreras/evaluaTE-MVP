import { useMemo, useState } from 'react';

/**
 * Verificación gratuita de WhatsApp sin servicios de pago (EV-02).
 *
 * Flujo: la persona envía un código desde su propio WhatsApp al número de
 * Teamworkz mediante un enlace wa.me. Demuestra que el número es suyo sin
 * OTP saliente (que exigiría WhatsApp Business API de pago).
 *
 * Límite actual: sin webhook de WhatsApp Business no hay confirmación
 * automática; el equipo confirma manualmente la recepción del código.
 * Por eso el paso es opcional y nunca bloquea la evaluación.
 *
 * Configuración: VITE_TEAMWORKZ_WHATSAPP con el número en formato
 * internacional sin '+' (p. ej. 34600000000). Si no está definido, el
 * componente no se muestra.
 */
export default function WhatsAppVerification({ whatsapp }: { whatsapp: string }) {
  const teamNumber = (import.meta.env['VITE_TEAMWORKZ_WHATSAPP'] as string | undefined)?.replace(/\D/g, '');
  const normalized = whatsapp.replace(/[\s-]/g, '');
  // EV-23: el código y el «ya enviado» pertenecen a un número
  // concreto; si el número cambia, se genera un código nuevo y el
  // estado de envío vuelve a cero.
  const [sent, setSent] = useState<boolean>(() => {
    try { return sessionStorage.getItem('whatsapp-verification-sent') === normalized; } catch { return false; }
  });

  const code = useMemo(() => {
    try {
      const raw = sessionStorage.getItem('whatsapp-verification-code');
      if (raw) {
        const parsed = JSON.parse(raw) as { code?: string; whatsapp?: string };
        if (parsed.code && parsed.whatsapp === normalized) return parsed.code;
      }
      const generated = `EV-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
      sessionStorage.setItem('whatsapp-verification-code', JSON.stringify({ code: generated, whatsapp: normalized }));
      return generated;
    } catch {
      return 'EV-000000';
    }
  }, [normalized]);

  if (!whatsapp || !teamNumber) return null;

  const text = encodeURIComponent(`Hola, soy la persona que se acaba de registrar en EvaluaTE. Mi código de confirmación es ${code}.`);
  const href = `https://wa.me/${teamNumber}?text=${text}`;

  if (sent) {
    return (
      <div className="bg-emerald-50 dark:bg-slate-800 border border-emerald-200 dark:border-emerald-700 rounded-lg p-4" role="status">
        <p className="text-sm text-emerald-900 dark:text-emerald-100">
          <strong>WhatsApp en confirmación.</strong> Hemos registrado tu código <strong>{code}</strong>. Cuando recibamos tu mensaje, confirmaremos tu número. Puedes seguir con tu evaluación: este paso no bloquea nada.
        </p>
      </div>
    );
  }

  return (
    <div className="bg-blue-50 dark:bg-slate-800 border border-blue-200 dark:border-slate-600 rounded-lg p-4">
      <h2 className="font-semibold dark:text-gray-100 mb-1">Confirma tu WhatsApp (opcional)</h2>
      <p className="text-sm text-gray-700 dark:text-gray-300 mb-3">
        Para asegurarnos de que el número {whatsapp} es tuyo, envíanos este código desde tu WhatsApp: <strong>{code}</strong>. Solo tardas unos segundos y nos ayuda a enviarte tu informe sin errores.
      </p>
      <div className="flex flex-wrap gap-3">
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          className="bg-emerald-600 hover:bg-emerald-700 text-white font-semibold py-2 px-4 rounded focus:outline-none focus:ring-4 focus:ring-emerald-300"
        >
          Enviar código por WhatsApp
        </a>
        <button
          type="button"
          onClick={() => {
            try { sessionStorage.setItem('whatsapp-verification-sent', normalized); } catch { /* ignore */ }
            setSent(true);
          }}
          className="border border-gray-300 dark:border-gray-500 font-semibold py-2 px-4 rounded focus:outline-none focus:ring-4 focus:ring-blue-300 dark:text-gray-100"
        >
          Ya lo he enviado
        </button>
      </div>
    </div>
  );
}
