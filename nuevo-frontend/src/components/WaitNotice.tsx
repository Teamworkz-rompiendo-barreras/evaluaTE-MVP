import { useEffect, useRef, useState } from 'react';

function waitText(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  const m = minutes ? `${minutes} ${minutes === 1 ? 'minuto' : 'minutos'}` : '';
  const s = rest ? `${rest} ${rest === 1 ? 'segundo' : 'segundos'}` : '';
  return [m, s].filter(Boolean).join(' y ');
}

/**
 * La cuenta atrás se ve, pero no se lee en voz alta segundo a segundo:
 * el lector de pantalla oye la espera al empezar y el aviso al terminar.
 */
export function WaitNotice({ left, action = 'pedir otro código' }: { left: number; action?: string }) {
  const [announce, setAnnounce] = useState('');
  const waiting = useRef(false);
  const ready = `Ya puedes ${action}.`;

  useEffect(() => {
    if (left > 0 && !waiting.current) {
      waiting.current = true;
      setAnnounce(`Podrás ${action} dentro de ${waitText(left)}.`);
    } else if (left === 0 && waiting.current) {
      waiting.current = false;
      setAnnounce(ready);
    }
  }, [left, action, ready]);

  return (
    <>
      <p role="status" className="sr-only">{announce}</p>
      {left > 0 && (
        <p className="field-help text-center" aria-hidden="true">
          Podrás {action} dentro de <strong>{waitText(left)}</strong>.
        </p>
      )}
      {left === 0 && announce === ready && <p className="field-help text-center" aria-hidden="true">{ready}</p>}
    </>
  );
}
