import { useEffect, useRef, useState } from 'react';
import { BreakableText } from './BreakableText';

/**
 * Código de recuperación: permite entrar con el correo cuando el
 * código de 6 cifras no llega. El servidor solo guarda su huella;
 * crear uno nuevo anula el anterior y usarlo lo cambia.
 */
export function RecoveryCodeSave({
  code,
  onConfirmed,
  confirmLabel = 'Ya lo he guardado',
  bare = false,
  keepScroll = false,
}: {
  code: string;
  onConfirmed: () => void;
  confirmLabel?: string;
  /** Sin marco propio, cuando ya va dentro de una tarjeta. */
  bare?: boolean;
  /** El código aparece donde se pidió: no se sube al principio. */
  keepScroll?: boolean;
}) {
  const [saved, setSaved] = useState(false);
  const [status, setStatus] = useState('');
  const titleRef = useRef<HTMLHeadingElement>(null);

  // Aparece tras pulsar un botón que ya no está: el foco va a su título.
  useEffect(() => {
    if (!keepScroll) window.scrollTo(0, 0);
    titleRef.current?.focus({ preventScroll: !keepScroll });
  }, [keepScroll]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setStatus('Código copiado.');
    } catch {
      setStatus('No se ha podido copiar. Selecciona el código y cópialo a mano, o descárgalo.');
    }
  };

  const download = () => {
    const text =
      'Tu código de recuperación de EvalúaTE\n\n' +
      `${code}\n\n` +
      'Guárdalo en un lugar seguro. Sirve para entrar en tu evaluación\n' +
      'con tu correo si no te llega el código por correo.\n' +
      'No lo compartas: quien lo tenga podría entrar en tu cuenta.\n' +
      'Cuando lo uses, EvalúaTE te dará uno nuevo.\n';
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'codigo-recuperacion-evaluate.txt';
    link.click();
    URL.revokeObjectURL(url);
    setStatus('Código descargado.');
  };

  return (
    <section aria-labelledby="codigo-titulo" className={bare ? "space-y-4" : "card space-y-4"}>
      <h2 id="codigo-titulo" ref={titleRef} tabIndex={-1}>Guarda tu código de recuperación</h2>
      <p>
        Normalmente entrarás con un código que te enviamos por correo. Si algún día ese correo no
        llega, podrás entrar con este otro código. Guárdalo donde no lo pierdas y no lo compartas.
      </p>
      <p className="rounded-lg border border-gray-300 bg-gray-50 px-3 py-4 text-center text-xl font-bold tracking-wider text-gray-900">
        <span className="sr-only">Tu código es </span>
        <BreakableText value={code} />
      </p>
      <div className="flex flex-col gap-3 sm:flex-row">
        <button type="button" onClick={() => void copy()} className="btn btn-secondary">Copiar el código</button>
        <button type="button" onClick={download} className="btn btn-secondary">Descargarlo en un archivo</button>
      </div>
      <p role="status" className="min-h-[1.5rem] font-semibold">{status}</p>
      <label htmlFor="recovery-saved" className="flex cursor-pointer items-start gap-3">
        <input
          id="recovery-saved"
          type="checkbox"
          className="mt-0.5"
          checked={saved}
          onChange={(event) => setSaved(event.target.checked)}
          aria-describedby="recovery-saved-help"
        />
        <span>He guardado mi código de recuperación.</span>
      </label>
      <button type="button" disabled={!saved} onClick={onConfirmed} className="btn btn-primary w-full">
        {confirmLabel}
      </button>
      <p id="recovery-saved-help" className="field-help">Marca la casilla para poder seguir.</p>
    </section>
  );
}
